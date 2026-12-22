"""JWT, password-hashing, and rotating refresh-token helpers for RBAC auth."""

import base64
import hashlib
import hmac
import json
import os
import secrets
import time


ACCESS_TTL_SECONDS = 6 * 60 * 60
REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60


def _encode(value: bytes) -> str:
    """Base64url-encode bytes without padding, as JWT segments are."""
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    """Decode an unpadded base64url JWT segment."""
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


# Placeholder values shipped in .env.example. Anyone can read them, so a
# deployment that still uses one is refused rather than silently insecure.
EXAMPLE_SECRETS = frozenset({
    "replace_with_a_random_secret_at_least_32_characters",
    "change_this_local_password",
})


def configured_credentials() -> tuple[str, str, bytes]:
    """Read the bootstrap super-admin credentials and signing secret or fail closed.

    Raises:
        RuntimeError: When a value is missing, the secret is shorter than 32
        characters, or the secret or password is still the published example.
    """
    username = os.getenv("AUTH_USERNAME", "").strip()
    password = os.getenv("AUTH_PASSWORD", "")
    secret = os.getenv("AUTH_JWT_SECRET", "")
    if not username or not password or len(secret) < 32:
        raise RuntimeError(
            "Configure AUTH_USERNAME, AUTH_PASSWORD, and an AUTH_JWT_SECRET of at least 32 characters."
        )
    if secret in EXAMPLE_SECRETS or password in EXAMPLE_SECRETS:
        raise RuntimeError(
            "AUTH_JWT_SECRET and AUTH_PASSWORD must not use the .env.example values. "
            "Generate a secret with: openssl rand -hex 32"
        )
    return username, password, secret.encode("utf-8")


def hash_password(password: str) -> str:
    """Hash a password using scrypt with a random 16-byte salt."""
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1)
    return f"scrypt${_encode(salt)}${_encode(derived)}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a stored scrypt hash in constant time."""
    try:
        scheme, salt_b64, hash_b64 = stored_hash.split("$")
        if scheme != "scrypt":
            return False
        salt = _decode(salt_b64)
        expected = _decode(hash_b64)
        derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1)
        return hmac.compare_digest(derived, expected)
    except (ValueError, TypeError):
        return False


def verify_credentials(username: str, password: str) -> bool:
    """Compare submitted credentials to the locally configured bootstrap account."""
    expected_user, expected_password, _ = configured_credentials()
    return hmac.compare_digest(username.encode(), expected_user.encode()) and hmac.compare_digest(
        password.encode(), expected_password.encode()
    )


def create_access_token(
    username: str,
    user_id: str = "",
    role: str = "super_admin",
) -> tuple[str, int]:
    """Create a signed HS256 JWT with user identity and role claims."""
    _, _, secret = configured_credentials()
    now = int(time.time())
    header = _encode(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload_obj = {
        "sub": username,
        "uid": user_id,
        "role": role,
        "iat": now,
        "exp": now + ACCESS_TTL_SECONDS,
    }
    payload = _encode(json.dumps(payload_obj, separators=(",", ":")).encode())
    signing_input = f"{header}.{payload}".encode()
    signature = _encode(hmac.new(secret, signing_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{signature}", now + ACCESS_TTL_SECONDS


def validate_access_token_claims(token: str) -> dict | None:
    """Verify signature and expiry, returning decoded claims dict when valid."""
    try:
        _, _, secret = configured_credentials()
        header, payload, signature = token.split(".")
        header_data = json.loads(_decode(header))
        if not isinstance(header_data, dict) or header_data.get("alg") != "HS256":
            return None
        expected = _encode(hmac.new(secret, f"{header}.{payload}".encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(signature, expected):
            return None
        decoded = json.loads(_decode(payload))
        if not isinstance(decoded, dict):
            return None
        now = int(time.time())
        sub = str(decoded.get("sub") or "").strip()
        if (
            int(decoded.get("exp", 0)) <= now
            or int(decoded.get("iat", now + 1)) > now
            or not sub
        ):
            return None
        return {
            "username": sub,
            "user_id": str(decoded.get("uid") or ""),
            "role": str(decoded.get("role") or ""),
        }
    except (RuntimeError, ValueError, TypeError, AttributeError, json.JSONDecodeError):
        return None


def validate_access_token(token: str) -> str | None:
    """Verify signature and expiry, returning the account name when valid."""
    claims = validate_access_token_claims(token)
    return claims["username"] if claims else None


def new_refresh_token() -> str:
    """Create an opaque, high-entropy refresh token."""
    return secrets.token_urlsafe(48)


def refresh_token_hash(token: str) -> str:
    """Hash a refresh token for storage so raw credentials are never persisted."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def refresh_expiry() -> int:
    """Return the refresh-token expiry as a Unix timestamp."""
    return int(time.time()) + REFRESH_TTL_SECONDS
