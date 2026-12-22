"""Guarded outbound HTTP for user-authored API requests.

The request sender, the assertion playground and the test executor all send
requests to URLs that users type. Those URLs must not reach the host's own
cloud metadata service or any network an operator has fenced off. Every hop of
a redirect chain is checked, because a public URL can redirect to a private one.

Configuration (all optional):
    OUTBOUND_BLOCK_PRIVATE: "true" also blocks loopback and private ranges
        (127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, ::1, fc00::/7).
        Off by default because testing a local API is a normal use of this tool.
    OUTBOUND_BLOCKED_NETWORKS: comma-separated CIDR ranges to block as well,
        for example "10.20.0.0/16,192.168.5.0/24".
    OUTBOUND_MAX_REDIRECTS: redirect hops to follow (default 5).
    MAX_RESPONSE_BODY_BYTES: response body bytes kept per request (default 2 MB).

Known limit: the host is resolved here and again by requests when it connects,
so a hostile DNS server that answers differently each time (DNS rebinding) can
still slip past the check. Blocking at the network layer closes that gap.
"""

import ipaddress
import os
import socket
from urllib.parse import urljoin, urlsplit

import requests


class OutboundBlocked(ValueError):
    """Raised when a URL may not be requested from this server."""


_METADATA_HOSTS = frozenset({
    "metadata.google.internal",
    "metadata.goog",
    "metadata.azure.com",
    "instance-data",
    "instance-data.ec2.internal",
})

_ALWAYS_BLOCKED_NETWORKS = tuple(ipaddress.ip_network(cidr) for cidr in (
    "169.254.0.0/16",       # IPv4 link-local, includes AWS/GCP/Azure metadata
    "fe80::/10",            # IPv6 link-local
    "fd00:ec2::254/128",    # AWS IPv6 metadata
    "100.100.100.200/32",   # Alibaba Cloud metadata
    "0.0.0.0/8",            # "this host"; some stacks route it to loopback
))

_PRIVATE_NETWORKS = tuple(ipaddress.ip_network(cidr) for cidr in (
    "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
    "100.64.0.0/10", "::1/128", "fc00::/7",
))

_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
_BODY_KWARGS = ("json", "data", "files")
_CREDENTIAL_HEADERS = frozenset({"authorization", "cookie", "proxy-authorization"})


def _env_flag(name: str) -> bool:
    """Return True when an environment variable holds a truthy word.

    Args:
        name (str): Environment variable name.

    Returns:
        bool: Whether the value is 1, true, yes or on.
    """
    return os.getenv(name, "").strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    """Read a positive integer from the environment.

    Args:
        name (str): Environment variable name.
        default (int): Value used when the variable is unset or invalid.

    Returns:
        int: The configured value, or the default.
    """
    try:
        value = int(os.getenv(name, "").strip())
    except ValueError:
        return default
    return value if value > 0 else default


def _configured_networks() -> list:
    """Parse OUTBOUND_BLOCKED_NETWORKS into network objects.

    Invalid entries are ignored so one typo cannot disable the whole list.

    Returns:
        list: ipaddress network objects to block in addition to the defaults.
    """
    networks = []
    for item in os.getenv("OUTBOUND_BLOCKED_NETWORKS", "").split(","):
        item = item.strip()
        if not item:
            continue
        try:
            networks.append(ipaddress.ip_network(item, strict=False))
        except ValueError:
            continue
    return networks


def max_response_body_bytes() -> int:
    """Return the per-request response body size kept in memory and storage.

    Returns:
        int: Byte limit from MAX_RESPONSE_BODY_BYTES, default 2 MB.
    """
    return _env_int("MAX_RESPONSE_BODY_BYTES", 2 * 1024 * 1024)


def _blocked_reason(address) -> str | None:
    """Explain why one resolved address may not be contacted.

    Args:
        address: An ipaddress.IPv4Address or IPv6Address.

    Returns:
        str | None: A user-facing reason, or None when the address is allowed.
    """
    mapped = getattr(address, "ipv4_mapped", None)
    if mapped is not None:
        address = mapped
    if any(address in network for network in _ALWAYS_BLOCKED_NETWORKS if network.version == address.version):
        return "Requests to link-local and cloud metadata addresses are blocked."
    if _env_flag("OUTBOUND_BLOCK_PRIVATE") and (
        address.is_loopback or address.is_unspecified
        or any(address in network for network in _PRIVATE_NETWORKS if network.version == address.version)
    ):
        return "Requests to private and loopback addresses are blocked on this server."
    if any(address in network for network in _configured_networks() if network.version == address.version):
        return "Requests to this network are blocked on this server."
    return None


def validate_outbound_url(url: str) -> str:
    """Check that a user-supplied URL may be requested from this server.

    The scheme must be http or https. The host is resolved and every address
    it resolves to is checked. When the host cannot be resolved the check
    passes, because the request itself will then fail to connect.

    Args:
        url (str): Absolute URL about to be requested.

    Returns:
        str: The URL, unchanged.

    Raises:
        OutboundBlocked: If the scheme or any resolved address is not allowed.
    """
    parts = urlsplit(str(url or "").strip())
    if parts.scheme.lower() not in {"http", "https"}:
        raise OutboundBlocked("Only http:// and https:// URLs are allowed.")
    host = (parts.hostname or "").lower().rstrip(".")
    if not host:
        raise OutboundBlocked("The URL has no host name.")
    if host in _METADATA_HOSTS:
        raise OutboundBlocked("Requests to cloud metadata endpoints are blocked.")
    try:
        addresses = {ipaddress.ip_address(host)}
    except ValueError:
        try:
            port = parts.port or (443 if parts.scheme.lower() == "https" else 80)
        except ValueError as exc:
            raise OutboundBlocked("The URL has an invalid port.") from exc
        try:
            addresses = {
                ipaddress.ip_address(info[4][0].split("%", 1)[0])
                for info in socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
            }
        except (OSError, UnicodeError, ValueError):
            return url
    for address in addresses:
        reason = _blocked_reason(address)
        if reason:
            raise OutboundBlocked(reason)
    return url


def _rewind_files(kwargs: dict) -> None:
    """Move multipart file streams back to the start before a resend.

    Args:
        kwargs (dict): Keyword arguments for requests.request.
    """
    for part in kwargs.get("files") or []:
        value = part[1] if isinstance(part, tuple) and len(part) > 1 else None
        stream = value[1] if isinstance(value, tuple) and len(value) > 1 else None
        if hasattr(stream, "seek"):
            stream.seek(0)


def guarded_request(method: str, url: str, **kwargs):
    """Send a request, following redirects only to allowed hosts.

    Redirects are followed by hand so each new location is validated before it
    is contacted. A 303, or a 301/302 after a POST, switches to GET and drops the
    body, as browsers do. Credentials are dropped when a redirect changes host.

    Args:
        method (str): HTTP method.
        url (str): Absolute URL.
        **kwargs: Further requests.request keyword arguments (headers, params,
            json, data, files, timeout).

    Returns:
        requests.Response: The final, non-redirect response, opened with
        stream=True so the caller can read the body under a size limit.

    Raises:
        OutboundBlocked: If the URL or any redirect target is not allowed, or
            there are too many redirects.
        requests.RequestException: If the request fails.
    """
    max_hops = _env_int("OUTBOUND_MAX_REDIRECTS", 5)
    current_method = str(method or "GET").upper()
    current_url = url
    request_kwargs = dict(kwargs)
    for hop in range(max_hops + 1):
        validate_outbound_url(current_url)
        if hop:
            _rewind_files(request_kwargs)
        response = requests.request(
            method=current_method, url=current_url, allow_redirects=False, stream=True, **request_kwargs,
        )
        status = getattr(response, "status_code", None)
        location = (getattr(response, "headers", None) or {}).get("Location") or (
            getattr(response, "headers", None) or {}).get("location")
        if status not in _REDIRECT_STATUSES or not location:
            return response
        close = getattr(response, "close", None)
        if callable(close):
            close()
        next_url = urljoin(current_url, location)
        if status == 303 or (status in {301, 302} and current_method == "POST"):
            if current_method != "HEAD":
                current_method = "GET"
            for key in _BODY_KWARGS:
                request_kwargs.pop(key, None)
        if urlsplit(next_url).netloc.lower() != urlsplit(current_url).netloc.lower():
            headers = request_kwargs.get("headers") or {}
            request_kwargs["headers"] = {
                key: value for key, value in headers.items() if str(key).lower() not in _CREDENTIAL_HEADERS
            }
        # Query parameters belonged to the first URL; a redirect location is already complete.
        request_kwargs.pop("params", None)
        current_url = next_url
    raise OutboundBlocked(f"The request was redirected more than {max_hops} times.")


def read_body(response, limit: int | None = None) -> tuple[str, bool]:
    """Read a response body as text, keeping at most ``limit`` bytes.

    Args:
        response: A requests.Response (or a test double with ``text``).
        limit (int | None): Byte limit; defaults to max_response_body_bytes().

    Returns:
        tuple[str, bool]: The body text and whether it was cut short.
    """
    limit = limit or max_response_body_bytes()
    iter_content = getattr(response, "iter_content", None)
    if not callable(iter_content):
        text = str(getattr(response, "text", "") or "")
        encoded = text.encode("utf-8")
        if len(encoded) <= limit:
            return text, False
        return encoded[:limit].decode("utf-8", errors="ignore"), True
    chunks = []
    size = 0
    truncated = False
    try:
        for chunk in iter_content(65536):
            if not chunk:
                continue
            if size + len(chunk) > limit:
                chunks.append(chunk[: limit - size])
                truncated = True
                break
            chunks.append(chunk)
            size += len(chunk)
    finally:
        close = getattr(response, "close", None)
        if callable(close):
            close()
    raw = b"".join(chunks)
    encoding = getattr(response, "encoding", None) or "utf-8"
    try:
        return raw.decode(encoding, errors="replace"), truncated
    except LookupError:
        return raw.decode("utf-8", errors="replace"), truncated
