#!/usr/bin/env python3
"""Minimal Google Drive MCP server (stdio, stdlib only).

Auth: OAuth desktop client in private/credentials.json,
refresh token in private/token.json (chmod 600).
Run `drive_mcp.py auth-url` / `drive_mcp.py auth-exchange <code>` once.
"""
import json, os, sys, urllib.parse, urllib.request, urllib.error, base64, secrets

BASE = os.path.dirname(os.path.abspath(__file__))
PRIV = os.path.join(BASE, "private")
CRED = os.path.join(PRIV, "credentials.json")
TOKEN = os.path.join(PRIV, "token.json")
REDIRECT = "http://127.0.0.1:8765/"
SCOPE = "https://www.googleapis.com/auth/drive"

def client():
    d = json.load(open(CRED))
    return d.get("installed") or d.get("web")

def save_token(t):
    os.makedirs(PRIV, exist_ok=True)
    with open(TOKEN, "w") as f:
        json.dump(t, f)
    os.chmod(TOKEN, 0o600)

def post_form(url, data):
    req = urllib.request.Request(url, data=urllib.parse.urlencode(data).encode(),
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

SA = os.path.join(PRIV, "service-account.json")
_sa_cache = {}

def _b64(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()

def sa_access_token():
    import time, subprocess, tempfile
    if _sa_cache.get("exp", 0) > time.time() + 60:
        return _sa_cache["token"]
    sa = json.load(open(SA))
    now = int(time.time())
    header = _b64(json.dumps({"alg": "RS256", "typ": "JWT"}).encode())
    claims = _b64(json.dumps({"iss": sa["client_email"], "scope": SCOPE,
                              "aud": sa["token_uri"], "iat": now, "exp": now + 3600}).encode())
    signing = f"{header}.{claims}".encode()
    with tempfile.NamedTemporaryFile("w", delete=False) as f:
        f.write(sa["private_key"]); key_path = f.name
    os.chmod(key_path, 0o600)
    try:
        sig = subprocess.run(["openssl", "dgst", "-sha256", "-sign", key_path],
                             input=signing, capture_output=True, check=True).stdout
    finally:
        os.unlink(key_path)
    jwt = signing.decode() + "." + _b64(sig)
    r = post_form(sa["token_uri"], {"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                                    "assertion": jwt})
    _sa_cache["token"] = r["access_token"]
    _sa_cache["exp"] = time.time() + r.get("expires_in", 3600)
    return r["access_token"]

def oauth_access_token():
    c, t = client(), json.load(open(TOKEN))
    if t.get("access_token") and t.get("_exp", 0) > __import__("time").time() + 60:
        return t["access_token"]
    r = post_form(c["token_uri"], {"client_id": c["client_id"], "client_secret": c["client_secret"],
                                   "refresh_token": t["refresh_token"], "grant_type": "refresh_token"})
    t["access_token"] = r["access_token"]
    t["_exp"] = __import__("time").time() + r.get("expires_in", 3600)
    save_token(t)
    return t["access_token"]

def access_token(auth="sa"):
    if auth == "oauth":
        return oauth_access_token()
    if os.path.exists(SA):
        return sa_access_token()
    return oauth_access_token()

def api(method, path, params=None, body=None, raw=None, ctype=None, auth="sa"):
    url = "https://www.googleapis.com" + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    data, headers = raw, {"Authorization": "Bearer " + access_token(auth)}
    if body is not None:
        data = json.dumps(body).encode(); headers["Content-Type"] = "application/json"
    if ctype:
        headers["Content-Type"] = ctype
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            b = r.read()
            return json.loads(b) if b and b[:1] in b"{[" else b
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Drive API {e.code}: {e.read().decode(errors='replace')[:500]}")

FIELDS = "files(id,name,mimeType,modifiedTime,size,parents,webViewLink),nextPageToken"

def tool(name, a):
    if name == "drive_search":
        q = a["query"].replace("'", "\\'")
        return api("GET", "/drive/v3/files", {"q": f"fullText contains '{q}' or name contains '{q}'",
                   "pageSize": a.get("page_size", 20), "fields": FIELDS, "orderBy": "modifiedTime desc"})
    if name == "drive_list_recent":
        return api("GET", "/drive/v3/files", {"pageSize": a.get("page_size", 20),
                   "fields": FIELDS, "orderBy": "modifiedTime desc", "q": "trashed=false"})
    if name == "drive_list_folder":
        return api("GET", "/drive/v3/files", {"q": f"'{a['folder_id']}' in parents and trashed=false",
                   "pageSize": a.get("page_size", 50), "fields": FIELDS})
    if name == "drive_get_metadata":
        return api("GET", f"/drive/v3/files/{a['file_id']}",
                   {"fields": "id,name,mimeType,modifiedTime,size,parents,webViewLink,description"})
    if name == "drive_download_text":
        meta = tool("drive_get_metadata", a)
        if meta["mimeType"].startswith("application/vnd.google-apps"):
            b = api("GET", f"/drive/v3/files/{a['file_id']}/export", {"mimeType": "text/plain"})
        else:
            b = api("GET", f"/drive/v3/files/{a['file_id']}", {"alt": "media"})
        return {"name": meta["name"], "text": b.decode(errors="replace")[:200000]}
    if name == "drive_upload_text":
        boundary = "muse" + secrets.token_hex(8)
        meta = {"name": a["name"]}
        if a.get("parent_id"):
            meta["parents"] = [a["parent_id"]]
        raw = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{json.dumps(meta)}\r\n"
               f"--{boundary}\r\nContent-Type: {a.get('mime_type','text/plain')}\r\n\r\n{a['content']}\r\n--{boundary}--").encode()
        return api("POST", "/upload/drive/v3/files", {"uploadType": "multipart"}, raw=raw,
                   ctype=f"multipart/related; boundary={boundary}", auth="oauth")
    if name == "drive_create_folder":
        body = {"name": a["name"], "mimeType": "application/vnd.google-apps.folder"}
        if a.get("parent_id"):
            body["parents"] = [a["parent_id"]]
        return api("POST", "/drive/v3/files", body=body, auth="oauth")
    raise ValueError(f"unknown tool {name}")

TOOLS = [
    ("drive_search", "Search Drive files by name/full text", {"query": {"type": "string"}, "page_size": {"type": "integer"}}, ["query"]),
    ("drive_list_recent", "List recently modified Drive files", {"page_size": {"type": "integer"}}, []),
    ("drive_list_folder", "List files in a folder by folder_id ('root' for top level)", {"folder_id": {"type": "string"}, "page_size": {"type": "integer"}}, ["folder_id"]),
    ("drive_get_metadata", "Get file metadata", {"file_id": {"type": "string"}}, ["file_id"]),
    ("drive_download_text", "Download a file as text (Google Docs exported as plain text)", {"file_id": {"type": "string"}}, ["file_id"]),
    ("drive_upload_text", "Upload a text file to Drive", {"name": {"type": "string"}, "content": {"type": "string"}, "parent_id": {"type": "string"}, "mime_type": {"type": "string"}}, ["name", "content"]),
    ("drive_create_folder", "Create a folder", {"name": {"type": "string"}, "parent_id": {"type": "string"}}, ["name"]),
]

def serve():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        method, mid = msg.get("method"), msg.get("id")
        if mid is None:
            continue
        try:
            if method == "initialize":
                result = {"protocolVersion": msg["params"].get("protocolVersion", "2024-11-05"),
                          "capabilities": {"tools": {}}, "serverInfo": {"name": "google-drive-local", "version": "1.0.0"}}
            elif method == "tools/list":
                result = {"tools": [{"name": n, "description": d,
                                     "inputSchema": {"type": "object", "properties": p, "required": r}}
                                    for n, d, p, r in TOOLS]}
            elif method == "tools/call":
                out = tool(msg["params"]["name"], msg["params"].get("arguments") or {})
                result = {"content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False)}]}
            elif method == "ping":
                result = {}
            else:
                raise ValueError(f"unsupported method {method}")
            resp = {"jsonrpc": "2.0", "id": mid, "result": result}
        except Exception as e:
            resp = {"jsonrpc": "2.0", "id": mid, "error": {"code": -32000, "message": str(e)}}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n"); sys.stdout.flush()

if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "serve"
    if cmd == "auth-url":
        c = client()
        print(c["auth_uri"] + "?" + urllib.parse.urlencode({
            "client_id": c["client_id"], "redirect_uri": REDIRECT, "response_type": "code",
            "scope": SCOPE, "access_type": "offline", "prompt": "consent"}))
    elif cmd == "auth-exchange":
        c = client(); code = sys.argv[2]
        if "code=" in code:
            code = urllib.parse.parse_qs(urllib.parse.urlparse(code).query)["code"][0]
        t = post_form(c["token_uri"], {"client_id": c["client_id"], "client_secret": c["client_secret"],
                      "code": code, "grant_type": "authorization_code", "redirect_uri": REDIRECT})
        if "refresh_token" not in t:
            print("NO_REFRESH_TOKEN"); sys.exit(1)
        t["_exp"] = __import__("time").time() + t.get("expires_in", 3600)
        save_token(t); print("OK")
    elif cmd == "test":
        print(json.dumps(tool("drive_list_recent", {"page_size": 3}), ensure_ascii=False))
    else:
        serve()
