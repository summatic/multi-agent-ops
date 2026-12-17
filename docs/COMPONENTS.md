# 구성 요소

### rules/ — 지휘·규칙
- `rules/COMMON.md` — 공통 규칙 원본. CLI별 지침 파일은 여기서 생성된다.
- `rules/MISSION_WORKFLOW.md` — 미션 그래프(DAG) 실행 규칙.
- 실행 이력 `mission-state.json`(실행한 안건·논의 기록 ID)은 운용 중 생성되며 레포에 넣지 않는다.
- 초안·중간 산출물은 로컬 `~/workspace/agents/shared/`, 최종본은 Drive `Agents-Share`.

### setup/ — VM 구성 재현
- `setup/install-clis.sh` — CLI 설치와 버전 확인. 로그인은 수동 단계로 안내한다.
- `setup/mcp-configs/` — Codex·agy MCP 설정 템플릿과 Claude 등록 스크립트.
- `setup/instructions/generate-instructions.sh` — 지침 파일 생성·복사.
- `setup/cron/agent-mission-intake.md` — 5분 주기 자동 감지·실행 예약 작업 명세와 본문 전문.
- `setup/CONNECTORS.md` — Slack 봇, Drive 서비스 계정, GitHub PAT 준비 절차와 제약.

### mcp/ — 로컬 MCP 서버
공식 원격 MCP(Slack·Drive·GitHub)는 동적 클라이언트 등록을 거부해 Codex·agy에서 쓸 수 없어서 만든 로컬 서버다. Python 표준 라이브러리만 쓴다.

- `mcp/slack_mcp.py` — 도구: slack_list_channels, slack_history, slack_post_message, slack_auth_test. `AGENT_NAME` 환경변수로 표시 이름 구분. 토큰은 `SLACK_BOT_TOKEN` 환경변수 또는 Muse Secure Vault surrogate.
- `mcp/drive_mcp.py` — 도구: drive_search, drive_list_recent, drive_list_folder, drive_get_metadata, drive_download_text, drive_upload_text, drive_create_folder. 읽기는 서비스 계정(만료 없음, 공유된 폴더만), 업로드는 OAuth 토큰(Testing 앱은 refresh token 7일 만료). 키 파일은 `mcp/private/`에 둔다.
- `mcp/ops_mcp.py` — 운용 DB 도구: ops_status, ops_active_decisions(작업 전 활성 결정 조회, 제외 결정 부활 금지), ops_mission_graph, ops_open_feedback, ops_add_feedback, ops_propose_decision(제안만 가능, 확정은 사람만). `AGENT_NAME`으로 작성자 구분.
- `mcp/github_mcp.py` — 도구: github_whoami, github_list_repos, github_list_issues, github_create_issue, github_get_file, github_list_prs. 토큰은 `GITHUB_TOKEN` 환경변수 또는 Secure Vault surrogate.

### CLI와 연결
| CLI | 실행 파일 | Slack | Drive | GitHub |
|---|---|---|---|---|
| Claude | `~/workspace/tools/npm-global/bin/claude` | claude.ai MCP | claude.ai MCP | 로컬 MCP |
| Codex | `~/workspace/tools/npm-global/bin/codex` | 로컬 MCP | 로컬 MCP | 로컬 MCP |
| agy | `~/.local/bin/agy` | 로컬 MCP | 로컬 MCP | 로컬 MCP |

호출 시 주의: Codex는 `--skip-git-repo-check --sandbox workspace-write -c sandbox_workspace_write.network_access=true`, stdin은 `< /dev/null`. agy는 `--dangerously-skip-permissions`. Claude는 `-p`와 필요 시 `--allowedTools`.
시스템 `codex`(alpha)는 도구 실행 버그가 있어 npm 버전을 쓴다. Gemini CLI는 쓰지 않는다(agy 사용).

### VM 수명주기
홈 디렉터리 파일·CLI 로그인·설정은 VM 교체 후에도 유지된다. 실행 중 프로세스는 재시작·배포 때 내려갈 수 있어, 상시 데몬 대신 5분 주기 예약 작업으로 깨우는 구조다.

## 데이터 흐름
안건/논의 기록 입력 → 5분 주기 감지 → 그래프 분해 → 노드 병렬 실행(CLI) → 상태 기록(공간 그래프 자동 갱신) → 합본 리포트 → Drive 업로드·Slack 요약 → 사람 결정 기록.

### db/ — 운용 DB
안건·노드 상태·결정·피드백의 정본(SQLite). `db/schema.sql`이 스키마 원본이고
`db/opsdb.py`가 미션·노드 upsert와 공간 동기화 payload 생성을 담당한다.
공간 UI는 그래프·상태만 DB를 정본으로 하고 결정·피드백 본문은 표시하지 않는다.
Slack은 외부 에이전트 호출·알림·지시 입구로 유지한다.
