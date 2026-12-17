#!/usr/bin/env bash
# Claude Code MCP 등록 스크립트 (재실행 안전)
#
# Claude의 연결 방식은 Codex·agy와 다르다:
#   - Slack·Drive : claude.ai MCP 커넥터로 연결한다. 이 스크립트가 아니라
#                   claude.ai 설정(커넥터)에서 Slack·Google Drive를 연결하면
#                   Claude Code에 자동으로 나타난다. (Claude Code 안에서
#                   /mcp 명령으로 연결 상태를 확인할 수 있다.)
#   - GitHub      : 로컬 MCP 서버(mcp/github_mcp.py)를 아래 명령으로 등록한다.
#
# 참고: 공식 원격 MCP는 동적 클라이언트 등록을 거부해 Codex·agy에서는
# 쓸 수 없지만, Claude는 claude.ai 경유로 Slack·Drive를 쓸 수 있다.
set -euo pipefail

CLAUDE_BIN="${CLAUDE_BIN:-$HOME/workspace/tools/npm-global/bin/claude}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CODEBASE_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
GITHUB_MCP="$CODEBASE_DIR/mcp/github_mcp.py"
OPS_MCP="$CODEBASE_DIR/mcp/ops_mcp.py"

if [ ! -x "$CLAUDE_BIN" ]; then
  echo "오류: Claude 실행 파일이 없습니다: $CLAUDE_BIN" >&2
  echo "먼저 setup/install-clis.sh 를 실행하세요." >&2
  exit 1
fi
if [ ! -f "$GITHUB_MCP" ]; then
  echo "오류: GitHub MCP 서버 파일이 없습니다: $GITHUB_MCP" >&2
  exit 1
fi

# 재실행 시 중복 등록 오류를 피하려고 기존 등록을 먼저 지운다(없으면 무시).
"$CLAUDE_BIN" mcp remove github -s user >/dev/null 2>&1 || true
"$CLAUDE_BIN" mcp remove ops-db -s user >/dev/null 2>&1 || true

# AGENT_NAME은 Slack 표시 이름 구분용. GitHub MCP에서는 User-Agent로 쓰인다.
# 토큰은 코드에 넣지 않는다: Muse 환경에서는 Secure Vault(custom.github-pat)
# surrogate로 주입되고, Muse 없는 환경에서는 GITHUB_TOKEN 환경변수를 쓴다.
"$CLAUDE_BIN" mcp add -s user -e AGENT_NAME=Claude github -- python3 "$GITHUB_MCP"

# 운용 DB(ops.db) 로컬 MCP. 헤드리스 호출 시 --allowedTools "mcp__ops-db__*" 필요.
"$CLAUDE_BIN" mcp add -s user -e AGENT_NAME=Claude ops-db -- python3 "$OPS_MCP"

echo
echo "== 등록 상태 확인 =="
"$CLAUDE_BIN" mcp list || true

cat <<'EOF'

수동 확인:
  - 위 목록에 claude.ai Slack / claude.ai Google Drive 가 "Connected"로
    보이는지 확인하세요. 없으면 claude.ai 설정 > 커넥터에서
    Slack과 Google Drive를 연결한 뒤 다시 확인하세요.
  - github 항목이 "Connected"인지 확인하세요. 안 되면
    setup/CONNECTORS.md 의 GitHub PAT 절차를 확인하세요.
EOF
