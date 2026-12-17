#!/usr/bin/env python3
"""에이전트 운용 DB(ops.db) 로컬 MCP 서버 (stdio).

설계 원칙:
- 정본은 ops.db, Slack은 호출·알림 입구. 에이전트는 작업 전 활성 결정을 조회한다.
- 사람 결정만 active가 될 수 있다. 에이전트 도구는 결정 '제안'(proposed)까지만 만든다.
- 피드백은 목적 태그(share/review/apply)를 기록만 한다. 실행 여부는 Muse/사람이 정한다.

AGENT_NAME 환경변수로 작성자를 구분한다(Claude/Codex/agy).
OPS_DB_PATH로 DB 경로를 바꿀 수 있다(테스트용).
"""
import json
import os
import sqlite3
import sys
import time
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("OPS_DB_PATH", os.path.join(HERE, "ops.db"))
AGENT = os.environ.get("AGENT_NAME", "unknown")


def connect():
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA foreign_keys=ON")
    return db


def now_ms():
    return int(time.time() * 1000)


def rows(cur):
    return [dict(r) for r in cur.fetchall()]


def tool(name, a):
    db = connect()
    try:
        if name == "ops_status":
            out = []
            for m in db.execute("SELECT id,title,status,space_agenda_id FROM missions ORDER BY space_agenda_id"):
                counts = dict(db.execute(
                    "SELECT status,COUNT(*) FROM step_runs WHERE mission_id=? GROUP BY status",
                    (m["id"],)).fetchall())
                out.append({**dict(m), "nodes": counts})
            return {"missions": out,
                    "active_decisions": db.execute(
                        "SELECT COUNT(*) FROM decisions WHERE status='active'").fetchone()[0],
                    "open_feedback": db.execute(
                        "SELECT COUNT(*) FROM feedback WHERE status='open'").fetchone()[0]}
        if name == "ops_active_decisions":
            # 전역 결정(mission_id NULL) + 해당 미션 결정을 함께 반환: 부활 방지 조회
            mid = a.get("mission_id")
            return rows(db.execute(
                """SELECT id,mission_id,kind,statement,rationale,decided_by,decided_at
                   FROM decisions WHERE status='active'
                     AND (mission_id IS NULL OR mission_id=?)
                   ORDER BY created_at""", (mid,)))
        if name == "ops_mission_graph":
            mid = a["mission_id"]
            return rows(db.execute(
                """SELECT step_id,title,agent,kind,status,depends_on,
                          criteria_passed,criteria_total,result_path
                   FROM step_runs WHERE mission_id=? ORDER BY sort_order,step_id""", (mid,)))
        if name == "ops_open_feedback":
            return rows(db.execute(
                """SELECT id,target_type,target_id,author,purpose,category,body,created_at
                   FROM feedback WHERE status='open'
                     AND (? IS NULL OR target_id=?)
                   ORDER BY created_at""", (a.get("target_id"), a.get("target_id"))))
        if name == "ops_add_feedback":
            fid = "fb-" + uuid.uuid4().hex[:12]
            db.execute(
                """INSERT INTO feedback (id,target_type,target_id,author,purpose,category,body,source,created_at)
                   VALUES (?,?,?,?,?,?,?,?,?)""",
                (fid, a["target_type"], a["target_id"], AGENT,
                 a.get("purpose", "share"), a.get("category"), a["body"],
                 a.get("source", "mcp"), now_ms()))
            db.execute(
                "INSERT INTO events (at,type,source,data_json) VALUES (?,?,?,?)",
                (now_ms(), "feedback.added", AGENT, json.dumps({"id": fid})))
            db.commit()
            return {"id": fid, "status": "open", "author": AGENT}
        if name == "ops_propose_decision":
            did = "dec-" + uuid.uuid4().hex[:12]
            db.execute(
                """INSERT INTO decisions (id,mission_id,kind,statement,rationale,decided_by,
                     decided_by_type,status,source,created_at)
                   VALUES (?,?,?,?,?,?, 'agent','proposed',?,?)""",
                (did, a.get("mission_id"), a["kind"], a["statement"], a.get("rationale"),
                 AGENT, a.get("source", "mcp"), now_ms()))
            db.execute(
                "INSERT INTO events (at,mission_id,type,source,data_json) VALUES (?,?,?,?,?)",
                (now_ms(), a.get("mission_id"), "decision.proposed", AGENT,
                 json.dumps({"id": did})))
            db.commit()
            return {"id": did, "status": "proposed",
                    "note": "사람 확정 전까지 active가 아님"}
        raise ValueError(f"unknown tool {name}")
    finally:
        db.close()


S = {"type": "string"}
TOOLS = [
    ("ops_status", "미션·노드 현황과 활성 결정/열린 피드백 수", {}, []),
    ("ops_active_decisions", "작업 전 반드시 조회: 전역+미션 활성 결정(제외 결정 부활 금지)",
     {"mission_id": S}, []),
    ("ops_mission_graph", "미션 노드 그래프와 상태", {"mission_id": S}, ["mission_id"]),
    ("ops_open_feedback", "열린 피드백 목록", {"target_id": S}, []),
    ("ops_add_feedback", "피드백 기록(목적 태그 share/review/apply, 실행은 별도 판단)",
     {"target_type": S, "target_id": S, "body": S, "purpose": S, "category": S},
     ["target_type", "target_id", "body"]),
    ("ops_propose_decision", "결정 제안만 가능(proposed). 확정은 사람만 한다",
     {"mission_id": S, "kind": S, "statement": S, "rationale": S},
     ["kind", "statement"]),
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
                          "capabilities": {"tools": {}},
                          "serverInfo": {"name": "ops-db", "version": "1.0.0"}}
            elif method == "tools/list":
                result = {"tools": [{"name": n, "description": d,
                                     "inputSchema": {"type": "object", "properties": p,
                                                     "required": r}}
                                    for n, d, p, r in TOOLS]}
            elif method == "tools/call":
                out = tool(msg["params"]["name"], msg["params"].get("arguments") or {})
                result = {"content": [{"type": "text",
                                       "text": json.dumps(out, ensure_ascii=False)}]}
            elif method == "ping":
                result = {}
            else:
                raise ValueError(f"unsupported method {method}")
            resp = {"jsonrpc": "2.0", "id": mid, "result": result}
        except Exception as e:
            resp = {"jsonrpc": "2.0", "id": mid,
                    "error": {"code": -32000, "message": str(e)}}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    serve()
