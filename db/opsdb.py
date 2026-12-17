#!/usr/bin/env python3
"""에이전트 운용 DB(ops.db) 헬퍼.

정본은 이 DB다. 공간(에이전트 연결) 그래프 화면은 표시 전용 뷰이며,
sync payload를 setmissiongraph 액션으로 밀어 넣어 갱신한다.

사용법:
  python3 opsdb.py payload <agendaId>  # 공간 setmissiongraph용 JSON 출력
  python3 opsdb.py status            # 미션·노드 현황 요약
"""
import json
import os
import sqlite3
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(HERE, "ops.db")
SCHEMA = os.path.join(HERE, "schema.sql")

STATUS_TO_SPACE = {
    "pending": "waiting", "ready": "waiting", "running": "running",
    "verifying": "reviewing", "waiting_input": "waiting",
    "succeeded": "done", "failed": "failed",
    "skipped": "skipped", "upstream_failed": "skipped",
}
STATUS_FROM_SPACE = {
    "waiting": "pending", "running": "running", "reviewing": "verifying",
    "done": "succeeded", "failed": "failed", "skipped": "skipped",
}


def connect():
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript(open(SCHEMA).read())
    # 기존 DB 마이그레이션: 나중에 추가된 컬럼 보강
    cols = {r[1] for r in db.execute("PRAGMA table_info(step_runs)")}
    for col, ddl in [
        ("title", "TEXT"), ("criteria_passed", "INTEGER NOT NULL DEFAULT 0"),
        ("criteria_total", "INTEGER NOT NULL DEFAULT 0"),
        ("result_path", "TEXT"), ("note", "TEXT"),
        ("sort_order", "INTEGER NOT NULL DEFAULT 0"),
    ]:
        if col not in cols:
            db.execute(f"ALTER TABLE step_runs ADD COLUMN {col} {ddl}")
    mcols = {r[1] for r in db.execute("PRAGMA table_info(missions)")}
    if "space_agenda_id" not in mcols:
        db.execute("ALTER TABLE missions ADD COLUMN space_agenda_id INTEGER")
    db.commit()
    return db


def now_ms():
    return int(time.time() * 1000)


def upsert_mission(db, mission_id, title, status, space_agenda_id=None, source="space"):
    db.execute(
        """INSERT INTO missions (id, title, status, source, space_agenda_id, created_at)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET title=excluded.title, status=excluded.status,
             space_agenda_id=COALESCE(excluded.space_agenda_id, missions.space_agenda_id)""",
        (mission_id, title, status, source, space_agenda_id, now_ms()),
    )


def upsert_node(db, mission_id, key, title, agent, kind, status, depends_on,
                criteria_passed=0, criteria_total=0, result_path=None,
                note=None, sort_order=0, started_at=None, finished_at=None,
                conclusion=None):
    # conclusion은 노드 결론의 정본 필드다. note와 같은 칸에 저장한다.
    if conclusion is not None:
        note = conclusion
    depth = 0
    if depends_on:
        rows = db.execute(
            f"SELECT MAX(depth) FROM step_runs WHERE mission_id=? AND step_id IN ({','.join('?' * len(depends_on))})",
            (mission_id, *depends_on)).fetchone()
        depth = (rows[0] or 0) + 1
    db.execute(
        """INSERT INTO step_runs (mission_id, step_id, kind, depends_on, depth, agent, status,
             title, criteria_passed, criteria_total, result_path, note, sort_order,
             started_at, finished_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(mission_id, step_id) DO UPDATE SET
             kind=excluded.kind, depends_on=excluded.depends_on, depth=excluded.depth,
             agent=excluded.agent, status=excluded.status, title=excluded.title,
             criteria_passed=excluded.criteria_passed, criteria_total=excluded.criteria_total,
             result_path=COALESCE(excluded.result_path, step_runs.result_path),
             note=COALESCE(excluded.note, step_runs.note),
             sort_order=excluded.sort_order,
             started_at=COALESCE(excluded.started_at, step_runs.started_at),
             finished_at=COALESCE(excluded.finished_at, step_runs.finished_at)""",
        (mission_id, key, kind, json.dumps(depends_on), depth, agent, status, title,
         criteria_passed, criteria_total, result_path, note, sort_order,
         started_at, finished_at),
    )


def graph_payload(db, space_agenda_id):
    m = db.execute("SELECT * FROM missions WHERE space_agenda_id=?",
                   (space_agenda_id,)).fetchone()
    if not m:
        return None
    nodes = []
    for r in db.execute(
            "SELECT * FROM step_runs WHERE mission_id=? ORDER BY sort_order, step_id",
            (m["id"],)):
        node = {
            "key": r["step_id"], "title": r["title"] or r["step_id"],
            "agentName": r["agent"] or "Muse", "kind": r["kind"],
            "status": STATUS_TO_SPACE.get(r["status"], "waiting"),
            "dependsOnKeys": json.loads(r["depends_on"] or "[]"),
            "criteriaPassed": r["criteria_passed"],
            "criteriaTotal": r["criteria_total"],
        }
        if r["result_path"]:
            node["resultPath"] = r["result_path"]
        conclusion = r["note"] or r["output_summary"]
        if conclusion:
            node["conclusion"] = conclusion
        nodes.append(node)
    return {"agendaId": space_agenda_id, "nodes": nodes}


def main():
    db = connect()
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "payload":
        payload = graph_payload(db, int(sys.argv[2]))
        print(json.dumps(payload, ensure_ascii=False))
    elif cmd == "status":
        for m in db.execute("SELECT * FROM missions ORDER BY space_agenda_id"):
            counts = dict(db.execute(
                "SELECT status, COUNT(*) FROM step_runs WHERE mission_id=? GROUP BY status",
                (m["id"],)).fetchall())
            print(m["id"], m["title"], m["status"], counts)
    else:
        print(__doc__)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
