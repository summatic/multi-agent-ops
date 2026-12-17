# 멀티 에이전트 운용 코드베이스

Muse이 지휘하고 Claude·Codex·agy 세 CLI가 직접 연결돼 일하는 구조를,
새 VM에서 이 레포만으로 재현할 수 있게 정리한 코드베이스다. 공간 UI의 독립 구현(`space/`)을 포함한다.
비밀값(토큰·키)은 포함하지 않는다. 토큰은 Secure Vault 또는 환경변수, 키 파일은 `mcp/private/`(git 제외)에만 둔다.

## 재현 순서

1. **레포 배치**: 이 폴더를 `~/workspace/agents/codebase/`에 둔다. 작업 폴더 `~/workspace/agents/shared/`를 만든다.
2. **CLI 설치**: `bash setup/install-clis.sh` — Claude Code·Codex를 `~/workspace/tools/npm-global`에, agy를 `~/.local/bin`에 설치한다.
3. **CLI 로그인 (수동)**: Claude(`claude` 실행 후 claude.ai 로그인), Codex(`codex login`), agy(첫 실행 시 Google OAuth). 자동화할 수 없는 단계다.
4. **커넥터 준비**: `setup/CONNECTORS.md`를 따라 Slack 봇 앱 생성·채널 초대, Drive 서비스 계정·공유 폴더, GitHub PAT 발급을 한다. 토큰은 Secure Vault에 저장하거나 `SLACK_BOT_TOKEN`·`GITHUB_TOKEN` 환경변수로 둔다. Drive 키 파일은 `mcp/private/`에 둔다.
5. **MCP 등록**: `setup/mcp-configs/`의 템플릿을 각 CLI 설정 위치에 넣는다. Codex는 `~/.codex/config.toml`, agy는 `~/.gemini/config/mcp_config.json`, Claude는 `bash setup/mcp-configs/claude-mcp-add.sh`. 템플릿의 `$HOME` 자리표시자를 실제 홈 경로로 바꾼다. Slack·Drive는 Claude에서 claude.ai 커넥터로 연결한다.
6. **지침 파일 생성**: `bash setup/instructions/generate-instructions.sh` — `rules/COMMON.md`에서 CLI별 지침을 만들어 `~/workspace/agents/`와 전역 위치에 복사한다. `<SLACK_CHANNEL_ID>`·`<DRIVE_FOLDER_ID>` 자리표시자를 실제 값으로 바꾼 뒤 다시 생성한다.
7. **공간 실행**: `node space/server.js` → http://localhost:8790 (npm install 불필요, Node 내장 모듈만 사용). 데이터는 `space/data.json`에 저장된다. 그래프·노드 상태·결정·피드백의 정본은 운용 DB(`db/ops.db`, SQLite)이며, 공간 화면은 표시 전용 뷰로 헤더에 활성 결정·열린 피드백 건수만 보여준다(`getopsstatus` 액션, 환경변수 `OPS_DB_FILE`).
8. **자동 감지 등록**: `setup/cron/agent-mission-intake.md` 명세대로 5분 주기 예약 작업을 만든다. Muse 환경에서는 예약 작업으로, 그 외 환경에서는 시스템 cron으로 대체한다.
9. **드리밍 등록**: `setup/cron/agent-dreaming.md` 명세대로 매일 새벽 메모리 정리 예약 작업을 만든다.
10. **검증**: 각 CLI에서 MCP 도구로 실제 호출해 확인한다(Slack 채널 목록, Drive 폴더 목록, GitHub whoami). 공간에 테스트 안건을 올려 그래프가 그려지고 상태가 바뀌는지 본다.

자세한 구조와 배경은 `docs/ARCHITECTURE.md`를 본다.

## 문서
- `docs/ARCHITECTURE.md` — 전체 구성도와 데이터 흐름
- `docs/SPACE.md` — 공간 UI 독립 구현과 사용량 탭
- `docs/COMPONENTS.md` — rules·setup·mcp·db 구성 요소
- `setup/CONNECTORS.md` — Slack·Drive·GitHub 준비 절차
- `setup/cron/agent-mission-intake.md` — 5분 주기 자동 감지 명세
- `setup/cron/agent-dreaming.md` — 매일 새벽 메모리 정리(드리밍) 명세
- `INDEX.md` — 파일 색인
