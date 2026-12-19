# 에이전트 운용 인덱스

## 규칙
- `COMMON.md` — 공통 규칙 정본 (목적 태그, 결정 로그, 보안, 기억 관리, 지시서)
- `CLAUDE.md` / `AGENTS.md` / `GEMINI.md` — CLI별 지침 (COMMON 기반 생성)
- `MISSION_WORKFLOW.md` — 미션 그래프 실행 워크플로우
- `PROBLEM_SET_WORKFLOW.md` — 문제지 제작 분업 (비공개)
- `design-system.md` — 브랜드 디자인 시스템 정본

## 데이터
- `db/ops.db` — 운용 DB (미션·노드·결정·피드백 정본)
- `db/opsdb.py` — DB 기록·payload 생성
- `db/ops_mcp.py` — ops-db MCP 서버
- `shared/` — 초안·중간 산출물
- `workflows/private/` — 비공개 템플릿 (레포에 포함되지 않음, 기본값)
- `workflows/public/` — 공개 지정 템플릿만 (`workflows/public/README.md` 참고)
- `workflows/instantiate.py` — 템플릿을 private/public 양쪽에서 찾아 미션 그래프로 인스턴스화
- `.env` — 실값 ID (커밋·공유 금지)

## 도구
- `scan-incoming.py` — 외부 레포·스킬 수신 보안 검사
- `sync-public.py` — 공개 사본 정제 동기화 (로컬 전용)
- `publish-public.py` — 정제→검사→업로드→한 커밋 정리
- `codebase/` — 공개 레포 사본

## 외부
- Slack `#${SLACK_CHANNEL_NAME}` — 논의·알림·외부 에이전트 호출
- Drive `${DRIVE_FOLDER_NAME}` — 중요 파일·최종본
- GitHub `multi-agent-ops` — 공개 재현 코드베이스
- 공간 '에이전트 연결' — 안건·노드 그래프·결정 대기 표시
