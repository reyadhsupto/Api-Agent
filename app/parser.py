"""
Parses a raw cURL command into structured request components.

Accepts:
    curl_string (str): Raw cURL command text.

Returns:
    dict: method, url, headers, body.
"""

import json
import re
import shlex
import uuid
from urllib.parse import parse_qsl, urlsplit, urlunsplit


def parse_curl(curl_string: str) -> dict:
    """
    Parse a cURL command into structured components.

    Args:
        curl_string (str): Raw cURL command.

    Returns:
        dict: Parsed request with method, url, headers, body.
    """
    # Postman snippets may be copied through Markdown/HTML surfaces that escape
    # URL colons, option prefixes, or indentation. Normalize those display
    # artifacts before shell tokenization without interpreting the request body.
    normalized = curl_string.replace("\r\n", "\n").replace("\r", "\n")
    normalized = re.sub(r"(?i)(https?)\\+://", r"\1://", normalized)
    normalized = re.sub(r"(?m)^([ \t]*)&#x20;", r"\1 ", normalized)
    # Browser/devtools and nested shell quoting can duplicate the continuation
    # backslash. Remove the whole run before each physical newline so flags
    # remain separate tokens instead of being swallowed by shlex.
    normalized = re.sub(r"\\+[ \t]*\n", " ", normalized)
    normalized = re.sub(r"\\+(?=--(?:header|data(?:-raw|-binary|-urlencode)?|url|request)\b)", "", normalized, flags=re.IGNORECASE)
    tokens = shlex.split(normalized.strip(), posix=True)
    if tokens and tokens[0].lower() in {"curl", "curl.exe"}:
        tokens.pop(0)

    method = "GET"
    url = ""
    headers: dict = {}
    body = None
    query_params: dict = {}
    data_parts: list[str] = []
    urlencoded_parts: list[str] = []
    form_fields: list[dict] = []
    get_with_data = False
    basic_auth = None

    def option_value(index: int, token: str, *names: str):
        """Read one cURL option value in separated or `--option=value` form."""
        for name in names:
            if token == name:
                if index + 1 >= len(tokens):
                    raise ValueError(f"{token} requires a value")
                return tokens[index + 1], 2
            if name.startswith("--") and token.startswith(name + "="):
                return token[len(name) + 1:], 1
            if (
                name.startswith("-") and not name.startswith("--")
                and token.startswith(name) and len(token) > len(name)
            ):
                return token[len(name):], 1
        return None, 0

    i = 0
    while i < len(tokens):
        token = tokens[i]
        value, consumed = option_value(i, token, "-X", "--request")
        if consumed:
            method = value.upper()
            i += consumed
        elif token in ("-G", "--get"):
            get_with_data = True
            method = "GET"
            i += 1
        elif token in ("-H", "--header") or token.startswith(("-H", "--header=")):
            header, consumed = option_value(i, token, "-H", "--header")
            if ":" in header:
                key, value = header.split(":", 1)
                headers[key.strip()] = value.strip()
            i += consumed
        elif (
            token in ("-d", "--data", "--data-raw", "--data-binary", "--data-urlencode")
            or token.startswith(("-d", "--data=", "--data-raw=", "--data-binary=", "--data-urlencode="))
        ):
            data_value, consumed = option_value(
                i, token, "-d", "--data", "--data-raw", "--data-binary", "--data-urlencode",
            )
            if token == "--data-urlencode" or token.startswith("--data-urlencode="):
                urlencoded_parts.append(data_value)
            else:
                data_parts.append(data_value)
            i += consumed
        elif token in ("-F", "--form", "--form-string") or token.startswith(("-F", "--form=", "--form-string=")):
            form_value, consumed = option_value(i, token, "-F", "--form", "--form-string")
            if "=" not in form_value:
                raise ValueError("cURL form fields must use name=value syntax.")
            field_name, field_value = form_value.split("=", 1)
            is_file = token != "--form-string" and not token.startswith("--form-string=") and field_value.startswith("@")
            form_fields.append({
                "id": str(uuid.uuid4()), "key": field_name, "value": "" if is_file else field_value,
                "enabled": True, "kind": "file" if is_file else "text",
                **({"filename": field_value[1:].split(";", 1)[0]} if is_file else {}),
            })
            i += consumed
        elif token in ("-u", "--user") or token.startswith("--user="):
            basic_auth, consumed = option_value(i, token, "-u", "--user")
            i += consumed
        elif token in ("--url", "-A", "--user-agent", "-e", "--referer", "-b", "--cookie") or token.startswith("--url="):
            if token == "--url" or token.startswith("--url="):
                option, consumed = option_value(i, token, "--url")
                url = option
            elif token in ("-A", "--user-agent"):
                option, consumed = option_value(i, token, "-A", "--user-agent")
                headers["User-Agent"] = option
            elif token in ("-e", "--referer"):
                option, consumed = option_value(i, token, "-e", "--referer")
                headers["Referer"] = option
            else:
                option, consumed = option_value(i, token, "-b", "--cookie")
                headers["Cookie"] = option
            i += consumed
        elif token.startswith(("http://", "https://")):
            url = token
            i += 1
        elif token in ("--compressed", "-k", "--insecure", "-i", "--include", "-L", "--location", "-s", "--silent", "-S", "--show-error"):
            i += 1
        else:
            i += 1

    if basic_auth:
        import base64
        headers["Authorization"] = "Basic " + base64.b64encode(basic_auth.encode()).decode()
    if data_parts:
        if get_with_data:
            query_params.update(parse_qsl("&".join(data_parts), keep_blank_values=True))
        else:
            body = "&".join(data_parts)
            method = "POST" if method == "GET" else method
    if urlencoded_parts and get_with_data:
        query_params.update(parse_qsl("&".join(urlencoded_parts), keep_blank_values=True))
    elif urlencoded_parts:
        body = "&".join(urlencoded_parts)
        method = "POST" if method == "GET" else method
    if isinstance(body, str) and body.lstrip().startswith(("{", "[")) and "\\" in body:
        unescaped_body = re.sub(r'\\+"', '"', body)
        try:
            json.loads(unescaped_body)
        except (TypeError, ValueError):
            pass
        else:
            body = unescaped_body
    if url:
        parts = urlsplit(url)
        if parts.scheme not in {"http", "https"} or not parts.netloc:
            raise ValueError("The cURL command must contain a valid HTTP or HTTPS URL.")
        existing_query = dict(parse_qsl(parts.query, keep_blank_values=True))
        query_params = {**existing_query, **query_params}
        url = urlunsplit((parts.scheme, parts.netloc, parts.path, "", parts.fragment))
    else:
        raise ValueError("No HTTP or HTTPS URL was found in the cURL command.")

    content_type = next((str(value).lower() for key, value in headers.items() if key.lower() == "content-type"), "")
    body_type = "multipart" if form_fields or "multipart/form-data" in content_type else (
        "urlencoded" if urlencoded_parts or "application/x-www-form-urlencoded" in content_type else "json"
    )
    body_fields = form_fields
    if body_type == "urlencoded" and not body_fields and body is not None:
        body_fields = [
            {"id": str(uuid.uuid4()), "key": key, "value": value, "enabled": True, "kind": "text"}
            for key, value in parse_qsl(body or "", keep_blank_values=True)
        ]
        body = None
    if body_type == "multipart" and not body_fields:
        body_fields = []
    return {
        "method": method,
        "url": url,
        "headers": headers,
        "body": body,
        "body_type": body_type,
        "body_fields": body_fields,
        "query_params": query_params,
    }
