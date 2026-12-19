#!/usr/bin/env python3
"""워크플로우 템플릿(YAML)을 운용 DB 미션 그래프로 인스턴스화한다.

사용법:
  python3 instantiate.py <template> --agenda-id 4 --set topic=example --set date=YYYY-MM-DD
  python3 instantiate.py <template> --agenda-id 4 --set topic=example --set date=YYYY-MM-DD --dry-run

검증: 중복 step id, 없는 의존 단계, DAG 순환, 필수 입력 누락을 거부한다.
기록: ops.db missions/step_runs upsert 후 공간 setmissiongraph용 payload JSON을 출력한다.
"""
import argparse
import json
import os
import sys

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "db"))
import opsdb  # noqa: E402


def load_template(name):
    if name.endswith((".yaml", ".yml")):
        path = name
    else:
        candidates = [
            os.path.join(HERE, "private", name + ".yaml"),
            os.path.join(HERE, "public", name + ".yaml"),
            os.path.join(HERE, name + ".yaml"),
        ]
        path = next((p for p in candidates if os.path.exists(p)), candidates[0])
    with open(path) as f:
        return yaml.safe_load(f)


def validate(tpl, values):
    errors = []
    for key, spec in (tpl.get("inputs") or {}).items():
        if spec.get("required") and key not in values:
            errors.append(f"필수 입력 누락: {key}")
        if key not in values and "default" in spec:
            values[key] = spec["default"]
    steps = tpl.get("steps") or []
    ids = [s["id"] for s in steps]
    if len(ids) != len(set(ids)):
        errors.append("중복 step id")
    idset = set(ids)
    for s in steps:
        for dep in s.get("depends_on") or []:
            if dep not in idset:
                errors.append(f"{s['id']}: 없는 의존 단계 {dep}")
    # 순환 검사 (DFS)
    graph = {s["id"]: list(s.get("depends_on") or []) for s in steps}
    state = {}

    def visit(node, stack):
        state[node] = 1
        for dep in graph.get(node, []):
            if state.get(dep) == 1:
                errors.append("DAG 순환: " + " → ".join(stack + [node, dep]))
            elif state.get(dep, 0) == 0:
                visit(dep, stack + [node])
        state[node] = 2

    for node in graph:
        if state.get(node, 0) == 0:
            visit(node, [])
    return errors


def substitute(text, values):
    if not isinstance(text, str):
        return text
    for k, v in values.items():
        text = text.replace("{{inputs.%s}}" % k, str(v))
    return text


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("template")
    ap.add_argument("--agenda-id", type=int, required=True, help="공간 안건 ID")
    ap.add_argument("--title", help="미션 제목 (기본: 템플릿 설명)")
    ap.add_argument("--set", action="append", default=[], dest="sets", metavar="KEY=VALUE")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    tpl = load_template(args.template)
    values = {}
    for item in args.sets:
        k, _, v = item.partition("=")
        values[k] = v
    errors = validate(tpl, values)
    if errors:
        print("템플릿 검증 실패:", "; ".join(errors), file=sys.stderr)
        return 1

    mission_id = f"agenda-{args.agenda_id}"
    title = args.title or substitute(tpl.get("description", tpl["id"]), values)
    if args.dry_run:
        print(f"[dry-run] mission={mission_id} title={title}")
        for i, s in enumerate(tpl["steps"]):
            print(f"  {i}. {s['id']} ({s.get('agent')}, {s.get('kind', 'worker')}) "
                  f"deps={s.get('depends_on') or []} criteria={len(s.get('criteria') or [])}")
        return 0

    db = opsdb.connect()
    opsdb.upsert_mission(db, mission_id, title, "running",
                         space_agenda_id=args.agenda_id, source="workflow")
    for i, s in enumerate(tpl["steps"]):
        criteria = s.get("criteria") or []
        opsdb.upsert_node(
            db, mission_id, s["id"], substitute(s.get("title", s["id"]), values),
            s.get("agent", "Muse"), s.get("kind", "worker"), "pending",
            list(s.get("depends_on") or []),
            criteria_total=len(criteria),
            result_path=substitute(s.get("output"), values),
            note=substitute(s.get("prompt", "").strip(), values)[:500],
            sort_order=i)
    db.execute("INSERT INTO events (at, mission_id, type, source, data_json) VALUES (?,?,?,?,?)",
               (opsdb.now_ms(), mission_id, "workflow.instantiated", "workflow",
                json.dumps({"template": tpl["id"], "version": tpl.get("version"),
                            "inputs": values}, ensure_ascii=False)))
    db.commit()
    print(json.dumps(opsdb.graph_payload(db, args.agenda_id), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
