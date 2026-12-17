#!/usr/bin/env python3
"""Slack MCP server (stdio).

Token source, in order:
1. SLACK_BOT_TOKEN env var (plain environments without Muse).
2. Muse Secure Vault surrogate (provider custom.slack-bot) when the
   dynamic_credentials helper is present on the VM.
AGENT_NAME env sets the display name override per CLI (Codex / agy).
"""
import json, os, sys, urllib.parse, urllib.request, urllib.error
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
try:
    from dynamic_credentials import add_surrogate_to_request, read_json_response
except ImportError:
    add_surrogate_to_request = None
    def read_json_response(r):
        return json.loads(r.read().decode() or "{}")

AGENT = os.environ.get("AGENT_NAME", "muse-agents")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")

def api(method, params=None):
    url = "https://slack.com/api/" + method
    data = None
    headers = {}
    if params is not None:
        data = json.dumps(params).encode()
        headers["Content-Type"] = "application/json; charset=utf-8"
    token = os.environ.get("SLACK_BOT_TOKEN")
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=data, headers=headers,
                                 method="POST" if data else "GET")
    if not token:
        if add_surrogate_to_request is None:
            raise RuntimeError("SLACK_BOT_TOKEN env var not set and Secure Vault helper unavailable")
        add_surrogate_to_request(req, "custom.slack-bot", allowed_hosts=["slack.com"])
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=30) as r:
        out = read_json_response(r)
    if not out.get("ok"):
        raise RuntimeError(f"Slack {method}: {out.get('error')}")
    return out

def tool(name, a):
    if name == "slack_list_channels":
        r = api("conversations.list", {"types": "public_channel,private_channel", "limit": 200})
        return [{"id": c["id"], "name": c["name"], "is_member": c.get("is_member")} for c in r["channels"]]
    if name == "slack_history":
        r = api("conversations.history", {"channel": a["channel_id"], "limit": a.get("limit", 20)})
        return [{"user": m.get("user"), "username": m.get("username"), "text": m.get("text"), "ts": m.get("ts")}
                for m in r["messages"]]
    if name == "slack_post_message":
        params = {"channel": a["channel_id"], "text": a["text"], "username": AGENT}
        if a.get("thread_ts"):
            params["thread_ts"] = a["thread_ts"]
        r = api("chat.postMessage", params)
        return {"channel": r["channel"], "ts": r["ts"], "posted_as": AGENT}
    if name == "slack_auth_test":
        r = api("auth.test", {})
        return {"team": r.get("team"), "user": r.get("user"), "agent_name": AGENT}
    raise ValueError(f"unknown tool {name}")

TOOLS = [
    ("slack_list_channels", "List Slack channels the bot can see", {}, []),
    ("slack_history", "Read recent messages in a channel", {"channel_id": {"type": "string"}, "limit": {"type": "integer"}}, ["channel_id"]),
    ("slack_post_message", f"Post a message to a channel as {AGENT}", {"channel_id": {"type": "string"}, "text": {"type": "string"}, "thread_ts": {"type": "string"}}, ["channel_id", "text"]),
    ("slack_auth_test", "Check bot identity", {}, []),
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
                          "capabilities": {"tools": {}}, "serverInfo": {"name": "slack-local", "version": "1.0.0"}}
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
    if len(sys.argv) > 1 and sys.argv[1] == "test":
        print(json.dumps(tool("slack_auth_test", {}), ensure_ascii=False))
        print(json.dumps(tool("slack_list_channels", {}), ensure_ascii=False))
    else:
        serve()
