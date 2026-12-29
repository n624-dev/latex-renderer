"""Runner-side HTTPS only. No ambient cookies, proxies, redirect following or retries."""
import base64
from datetime import datetime
import hashlib
import http.client
import json
import re
import secrets
import socket
import ssl
import subprocess
import time
from urllib.parse import parse_qs, urlencode, urlsplit

BEFORE = "https://before.renderer.test:8443"
AFTER = "https://after.renderer.test:8443"
ISSUER = "https://issuer.renderer.test:9443"
ME = "/admin/api/v1/me"
VERSION = "2025-11-25"


def require(ok):
    if not ok:
        raise ValueError("Missing hostname acceptance evidence")


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Connection(http.client.HTTPSConnection):
    def connect(self):
        # Keep SNI, SAN validation and Host bound to the public name. Only
        # the inspected private address is dialled, even during the callback.
        with socket.create_connection((self.address, self.port), timeout=self.timeout) as raw:
            require(raw.getsockname()[0] == self.client and raw.getpeername()[0] == self.address)
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
            require(digest(self.sock.getpeercert(binary_form=True)) == self.leaf)


class Client:
    def __init__(self, origin, bridge, certificate, leaf, dual=False):
        require(origin in (BEFORE, AFTER, ISSUER))
        self.origin = origin
        self.dual = dual
        self.address, self.client = bridge.split()
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        self.context.load_verify_locations(cadata=certificate)
        self.leaf = leaf
        self.cookie = None
        self.tokens = []

    def request(self, path, status=200, *, data=None, form=None, headers=None):
        require(path.startswith("/") and not path.startswith("//"))
        url = urlsplit(self.origin)
        conn = Connection(url.hostname, url.port, context=self.context, timeout=25)
        conn.address, conn.client, conn.leaf = self.address, self.client, self.leaf
        fields = {"Cache-Control": "no-store", **(headers or {})}
        body = None
        if data is not None:
            fields["Content-Type"] = "application/json"
            body = json.dumps(data).encode()
        if form is not None:
            fields["Content-Type"] = "application/x-www-form-urlencoded"
            body = urlencode(form).encode()
        try:
            conn.request("GET" if body is None else "POST", path, body, fields)
            response = conn.getresponse()
            require(response.status == status and (status in (302, 303) or not response.getheader("Location")))
            raw = response.read(2_097_153)
            require(len(raw) <= 2_097_152)
            return response.headers, raw
        finally:
            conn.close()

    def json(self, *args, **kwargs):
        headers, raw = self.request(*args, **kwargs)
        require(headers.get_content_type() == "application/json")
        return json.loads(raw)

    def check_origin(self):
        config = self.json("/auth/config")
        methods = [{"id": "password"}]
        if self.dual:
            methods.append({"id": "oidc", "displayName": "OIDC"})
        require(config["publicOrigin"] == self.origin and config["backend"] == "native" and
                config["methods"] == methods and config["loginPath"] == "/login/")

    def sign_in(self, owner, password):
        self.check_origin()
        self.request("/login/")
        headers, raw = self.request("/auth/password/login", data={
            "loginName": "release-e2e", "password": password,
        }, headers={"Origin": self.origin})
        result = json.loads(raw)
        require(result["authenticated"] is True and result["authMode"] == "password" and
                result["user"]["role"] == "owner" and result["user"]["id"] == owner and
                result["user"]["status"] == "active")
        self.cookie = session_cookie(headers, result["csrfToken"])
        self.read_owner(owner)

    def read_owner(self, owner):
        me = self.json(ME, headers={"Cookie": self.cookie})
        require(me["role"] == "owner" and me["userId"] == owner)

    def sign_in_oidc(self, issuer, ticket, owner):
        require(self.dual and self.cookie is None and issuer.origin == ISSUER)
        self.check_origin()
        headers, _ = self.request("/auth/oidc/start", 302)
        location, = headers.get_all("Location")
        authorization = urlsplit(location)
        query = parse_qs(authorization.query, strict_parsing=True)
        redirect = self.origin + "/auth/oidc/callback"
        require(authorization._replace(query="").geturl() == ISSUER + "/authorize" and
                query["redirect_uri"] == [redirect] and query["client_id"] == ["hostname-review"] and
                query["code_challenge_method"] == ["S256"])
        state, = query["state"]
        require(re.fullmatch(r"[\w-]{43}", state, re.ASCII))
        cookie = "__Host-latex_renderer_oidc_state_" + state + "=" + state
        require(headers.get_all("Set-Cookie", []).count(cookie + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300") == 1)
        headers, _ = issuer.request("/authorize?" + authorization.query, 303,
                                    headers={"Authorization": "Bearer " + ticket})
        location, = headers.get_all("Location")
        callback(location, redirect, state)
        headers, _ = self.request("/auth/oidc/callback?" + urlsplit(location).query, 303, headers={"Cookie": cookie})
        require(headers.get_all("Location") == ["/app/"])
        self.cookie = session_cookie(headers)
        self.read_owner(owner)

    def grant(self, scope):
        redirect = "http://127.0.0.1:49152/callback"
        registration = self.json("/oauth/register", 201, data={
            "client_name": "Disposable hostname review", "redirect_uris": [redirect],
            "token_endpoint_auth_method": "none",
        })
        client = registration["client_id"]
        require(re.fullmatch("mcp_client_[0-9a-f]{32}", client) and
                registration["redirect_uris"] == [redirect] and registration["token_endpoint_auth_method"] == "none")
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        state = secrets.token_urlsafe(32)
        resource = self.origin + "/mcp"
        query = dict(response_type="code", client_id=client, redirect_uri=redirect, scope=scope,
                     resource=resource, code_challenge=challenge, code_challenge_method="S256", state=state)
        headers, page = self.request("/oauth/authorize?" + urlencode(query), headers={"Cookie": self.cookie})
        csrf, = [m[1] for cookie in headers.get_all("Set-Cookie", [])
                 if (m := re.match(r"oauth_csrf_([A-Za-z0-9_-]{32})=\1;", cookie))]
        require(headers.get_content_type() == "text/html" and csrf.encode() in page and
                b'method="post" action="/oauth/authorize"' in page)
        headers, _ = self.request("/oauth/authorize", 303, form=dict(query, csrf=csrf, decision="approve"),
                                  headers={"Cookie": self.cookie + f"; oauth_csrf_{csrf}={csrf}",
                                           "Origin": self.origin})
        location, = headers.get_all("Location")
        code = callback(location, redirect, state)
        grant = self.json("/oauth/token", form=dict(grant_type="authorization_code", client_id=client,
                                                     code=code, code_verifier=verifier,
                                                     resource=resource, redirect_uri=redirect))
        token = grant["access_token"]
        require(grant["token_type"] == "Bearer" and grant["scope"] == scope and grant["expires_in"] == 600 and
                re.fullmatch("mcp_at_[a-zA-Z0-9_-]{43}", token) and token not in self.tokens and
                re.fullmatch("mcp_rt_[a-zA-Z0-9_-]{43}", grant["refresh_token"]))
        self.tokens.append(token)
        return token

    def verify_revoked(self):
        require(len(self.tokens) == 2 and self.cookie)
        for token in self.tokens:
            refused = self.json("/mcp", 401, data={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                                headers={"Authorization": "Bearer " + token})
            require(refused["error"] == "invalid_token")
        self.verify_session_revoked(self)

    def verify_session_revoked(self, active):
        require(self.cookie and active.json(ME, 401, headers={"Cookie": self.cookie})["error"]["code"] == "LOGIN_REQUIRED")


def session_cookie(headers, csrf=None):
    cookies = {}
    for value in headers.get_all("Set-Cookie", []):
        pair, *attrs = [part.strip() for part in value.split(";")]
        key, token = pair.split("=", 1)
        if key not in ("__Host-latex_renderer_session", "__Host-latex_renderer_csrf"):
            continue
        flags = {attr.lower() for attr in attrs}
        require(key not in cookies and re.fullmatch(r"[\w-]{43}", token, re.ASCII) and
                {"secure", "path=/", "samesite=lax" if key.endswith("_session") else "samesite=strict"} <= flags and
                not any(attr.startswith("domain=") for attr in flags))
        if key.endswith("_session"):
            require("httponly" in flags)
        cookies[key] = token
    require(len(cookies) == 2 and (csrf is None or cookies["__Host-latex_renderer_csrf"] == csrf))
    return "; ".join(k + "=" + v for k, v in cookies.items())


def callback(location, redirect, state):
    url = urlsplit(location)
    query = parse_qs(url.query, keep_blank_values=True, strict_parsing=True)
    require(url._replace(query="").geturl() == redirect and set(query) == {"state", "code"} and
            query["state"] == [state] and len(query["code"]) == 1 and query["code"][0])
    return query["code"][0]


class MCP:
    def __init__(self, client, scope, version):
        self.client = client
        self.headers = {"Authorization": "Bearer " + client.grant(scope),
                        "Accept": "application/json, text/event-stream"}
        hello = self.rpc("initialize", {"protocolVersion": VERSION, "capabilities": {},
                                        "clientInfo": {"name": "hostname-review", "version": "1"}})
        require(hello["protocolVersion"] == VERSION and hello["serverInfo"]["version"] == version and
                hello["serverInfo"]["name"] == "latex-renderer-remote")
        self.headers["MCP-Protocol-Version"] = VERSION
        _, body = client.request("/mcp", 202, headers=self.headers,
                                 data={"jsonrpc": "2.0", "method": "notifications/initialized"})
        require(not body)

    def rpc(self, method, params):
        rid = secrets.token_hex(12)
        headers, raw = self.client.request("/mcp", headers=self.headers,
                                           data=dict(jsonrpc="2.0", id=rid, method=method, params=params))
        return response_result(headers.get_content_type(), raw, rid)

    def call(self, name, arguments, denied=False):
        result = self.rpc("tools/call", {"name": name, "arguments": arguments})
        output = result["structuredContent"]
        require(output["operation"] == name)
        if denied:
            require(result.get("isError") is True and output["success"] is False and "result" not in output and
                    output["error"]["code"] == "INSUFFICIENT_SCOPE" and output["error"]["status"] == 403)
            return
        require(result.get("isError", False) is False and output["success"] is True and "error" not in output)
        return output["result"]["job"]


def response_result(media, raw, rid):
    if media == "text/event-stream":
        raw, = [line[5:].strip() for line in raw.splitlines() if line.startswith(b"data:") and line[5:].strip()]
    else:
        require(media == "application/json")
    reply = json.loads(raw)
    require(reply["jsonrpc"] == "2.0" and reply["id"] == rid and "error" not in reply and
            isinstance(reply["result"], dict))
    return reply["result"]


def check_pdf(job, content, marker):
    artifact, = [a for a in job["artifacts"] if a["type"] == "pdf"]
    uri = "latex-renderer://jobs/" + job["id"] + "/output.pdf"
    require(artifact["relativePath"] == "result.pdf" and artifact["resourceUri"] == content["uri"] == uri and
            content["mimeType"] == artifact["mimeType"] == "application/pdf")
    pdf = base64.b64decode(content["blob"], validate=True)
    require(pdf.startswith(b"%PDF-") and 0 < len(pdf) == artifact["size"] and digest(pdf) == artifact["sha256"])
    text = subprocess.run(["/usr/bin/pdftotext", "-enc", "UTF-8", "-", "-"], input=pdf, capture_output=True,
                          env={"LANG": "C.UTF-8"}, timeout=10, check=True).stdout
    require(text.strip() == marker.encode())
    return digest(pdf)


def render(client, version):
    client.check_origin()
    limited = MCP(client, "mcp:read", version)
    allowed = MCP(client, "mcp:read mcp:render", version)
    marker = secrets.token_hex(16).upper()
    source = (r"\documentclass{article}\pagestyle{empty}\begin{document}\noindent\texttt{" +
              marker + r"}\end{document}")
    arguments = {"inlineSource": source, "idempotencyKey": secrets.token_hex(24)}
    limited.call("create_render", arguments, denied=True)
    started = time.time_ns() // 1_000_000
    deadline = time.monotonic() + 240
    job = allowed.call("create_render", arguments)
    job_id = job["id"]
    created = job["createdAt"]
    require(re.fullmatch("job_[a-f0-9]{32}", job_id) and
            started <= round(datetime.fromisoformat(created).timestamp() * 1000) <= time.time_ns() // 1_000_000)
    while True:
        require(time.monotonic() < deadline and job["id"] == job_id and job["createdAt"] == created and
                job["retryOf"] is None and job["webResultUrl"] == client.origin + "/app/jobs/" + job_id + "/")
        if job["status"] == "succeeded":
            break
        require(job["status"] in ("queued", "validating", "running"))
        job = allowed.call("get_render_status", {"jobId": job_id, "waitSeconds": 10})
    uri = "latex-renderer://jobs/" + job_id + "/output.pdf"
    content, = limited.rpc("resources/read", {"uri": uri})["contents"]
    return dict(job=job_id, source=digest(source.encode()), output=check_pdf(job, content, marker))
