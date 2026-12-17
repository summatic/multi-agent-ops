#!/usr/bin/env python3
"""GitHub MCP server (stdio).

Token source, in order:
1. GITHUB_TOKEN env var (plain environments without Muse).
2. Muse Secure Vault surrogate (provider custom.github-pat) when the
   dynamic_credentials helper is present on the VM.
"""
import json, os, sys, urllib.request, urllib.error, urllib.parse, base64

PROVIDER = "custom.github-pat"
AGENT = os.environ.get("AGENT_NAME", "agent")

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
try:
    from dynamic_credentials import add_surrogate_to_request, read_json_response
except ImportError:
    add_surrogate_to_request = None
    def read_json_response(r):
        return json.loads(r.read().decode() or "{}")

def api(method, path, body=None):
    url = "https://api.github.com" + path
    data = json.dumps(body).encode() if body else None
    headers = {"Accept": "application/vnd.github+json", "User-Agent": AGENT}
    if data: headers["Content-Type"] = "application/json"
    token = os.environ.get("GITHUB_TOKEN")
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    if not token:
        if add_surrogate_to_request is None:
            return {"error": "GITHUB_TOKEN env var not set and Secure Vault helper unavailable"}
        add_surrogate_to_request(req, PROVIDER, allowed_hosts=["api.github.com"])
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return read_json_response(r)
    except urllib.error.HTTPError as e:
        return {"error": e.code, "body": e.read().decode()[:500]}

TOOLS = [
 {"name":"github_whoami","description":"Authenticated GitHub user","inputSchema":{"type":"object","properties":{}}},
 {"name":"github_list_repos","description":"List my repositories","inputSchema":{"type":"object","properties":{"per_page":{"type":"integer"}}}},
 {"name":"github_list_issues","description":"List issues of repo owner/name","inputSchema":{"type":"object","properties":{"repo":{"type":"string"}},"required":["repo"]}},
 {"name":"github_create_issue","description":"Create issue in repo owner/name","inputSchema":{"type":"object","properties":{"repo":{"type":"string"},"title":{"type":"string"},"body":{"type":"string"}},"required":["repo","title"]}},
 {"name":"github_get_file","description":"Get file content from repo","inputSchema":{"type":"object","properties":{"repo":{"type":"string"},"path":{"type":"string"}},"required":["repo","path"]}},
 {"name":"github_list_prs","description":"List open PRs of repo","inputSchema":{"type":"object","properties":{"repo":{"type":"string"}},"required":["repo"]}},
]

def call(name, a):
    if name=="github_whoami": return api("GET","/user")
    if name=="github_list_repos":
        r=api("GET",f"/user/repos?per_page={a.get('per_page',30)}&sort=updated")
        return [{"full_name":x["full_name"],"private":x["private"],"updated_at":x["updated_at"]} for x in r] if isinstance(r,list) else r
    if name=="github_list_issues": return api("GET",f"/repos/{a['repo']}/issues?per_page=20")
    if name=="github_create_issue": return api("POST",f"/repos/{a['repo']}/issues",{"title":a["title"],"body":a.get("body","")})
    if name=="github_list_prs": return api("GET",f"/repos/{a['repo']}/pulls?per_page=20")
    if name=="github_get_file":
        r=api("GET",f"/repos/{a['repo']}/contents/{urllib.parse.quote(a['path'])}")
        if isinstance(r,dict) and r.get("content"):
            return {"path":r["path"],"content":base64.b64decode(r["content"]).decode(errors="replace")[:20000]}
        return r
    return {"error":"unknown tool"}

def main():
    for line in sys.stdin:
        line=line.strip()
        if not line: continue
        msg=json.loads(line); mid=msg.get("id"); method=msg.get("method")
        if method=="initialize":
            res={"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"github","version":"1.0"}}
        elif method=="tools/list": res={"tools":TOOLS}
        elif method=="tools/call":
            p=msg["params"]; out=call(p["name"],p.get("arguments",{}))
            res={"content":[{"type":"text","text":json.dumps(out,ensure_ascii=False)[:30000]}]}
        elif method=="ping": res={}
        else:
            if mid is None: continue
            res={}
        if mid is not None:
            print(json.dumps({"jsonrpc":"2.0","id":mid,"result":res}),flush=True)

if __name__=="__main__":
    if len(sys.argv)>1 and sys.argv[1]=="test":
        print(json.dumps(call("github_whoami",{}),ensure_ascii=False)[:300])
    else: main()
