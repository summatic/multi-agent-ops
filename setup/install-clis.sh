#!/usr/bin/env bash
# 멀티 에이전트 팀 CLI 설치 스크립트 (재실행 안전)
#
# 설치 대상:
#   - Claude Code 2.1.346  : npm @anthropic-ai/claude-code
#   - Codex 0.177.4         : npm @openai/codex
#       ※ 시스템에 깔린 codex(alpha)는 도구 실행 버그가 있어 쓰지 않는다.
#         항상 아래 npm 설치본의 전체 경로로 호출한다.
#   - agy (Antigravity CLI) 1.5.30 : https://antigravity.google/cli/install.sh
#       ※ Gemini CLI는 쓰지 않는다. 세 번째 팀원은 agy다.
#
# 로그인은 브라우저 인증이 필요해 자동화할 수 없다. 설치 후 스크립트가
# 안내하는 수동 단계를 직접 수행해야 한다.
set -euo pipefail

NPM_PREFIX="${NPM_PREFIX:-$HOME/workspace/tools/npm-global}"
CLAUDE_VERSION="${CLAUDE_VERSION:-2.1.346}"
CODEX_VERSION="${CODEX_VERSION:-0.177.4}"

echo "== 사전 확인 =="
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "오류: node/npm이 필요합니다. Node.js LTS를 먼저 설치하세요." >&2
  exit 1
fi
echo "node: $(node --version) / npm: $(npm --version)"
mkdir -p "$NPM_PREFIX"

echo
echo "== Claude Code + Codex 설치 (prefix: $NPM_PREFIX) =="
# 이미 설치돼 있어도 같은 명령으로 덮어쓰므로 재실행해도 안전하다.
npm install -g --prefix "$NPM_PREFIX" \
  "@anthropic-ai/claude-code@$CLAUDE_VERSION" \
  "@openai/codex@$CODEX_VERSION"

echo
echo "== agy (Antigravity CLI) 설치 =="
if [ -x "$HOME/.local/bin/agy" ]; then
  echo "이미 설치됨: $HOME/.local/bin/agy (건너뜀)"
else
  curl -fsSL https://antigravity.google/cli/install.sh | bash
fi

echo
echo "== 버전 확인 =="
check_version() {
  local name="$1" bin="$2"
  if [ -x "$bin" ]; then
    printf '%-8s %s  (%s)\n' "$name" "$("$bin" --version 2>/dev/null | head -n 1)" "$bin"
  else
    printf '%-8s 설치 확인 실패: %s 없음\n' "$name" "$bin" >&2
  fi
}
check_version "Claude" "$NPM_PREFIX/bin/claude"
check_version "Codex"  "$NPM_PREFIX/bin/codex"
check_version "agy"    "$HOME/.local/bin/agy"

cat <<EOF

== 수동 단계: 로그인 (자동화 불가) ==
각 CLI를 한 번씩 직접 실행해 브라우저 인증으로 로그인하세요.
로그인 상태는 홈 디렉터리에 저장되며 VM 교체 후에도 유지됩니다.

  1) Claude : $NPM_PREFIX/bin/claude
              실행 후 /login 으로 로그인. Slack·Drive는 claude.ai 커넥터로
              연결합니다 (setup/mcp-configs/claude-mcp-add.sh 주석 참고).
  2) Codex  : $NPM_PREFIX/bin/codex login
  3) agy    : $HOME/.local/bin/agy
              첫 실행 시 안내에 따라 로그인.

== 다음 단계 ==
  - 커넥터(Slack 봇 / Drive 서비스 계정 / GitHub PAT): setup/CONNECTORS.md
  - MCP 설정 복사: setup/mcp-configs/ (파일 안 \$HOME 자리표시자를 실제 경로로 교체)
  - 지침 파일 생성: setup/instructions/generate-instructions.sh
  - 자동 감지 예약 작업: setup/cron/agent-mission-intake.md

== 호출 시 주의 (지휘 에이전트용) ==
  - Claude: -p 로 헤드리스 실행, MCP 도구 허용 시 --allowedTools 지정.
  - Codex : --skip-git-repo-check --sandbox workspace-write \\
            -c 'sandbox_workspace_write.network_access=true', stdin은 < /dev/null.
  - agy   : 헤드리스에서 MCP를 쓰려면 --dangerously-skip-permissions 필요.
EOF
