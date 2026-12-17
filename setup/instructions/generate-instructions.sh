#!/usr/bin/env bash
# CLI별 지침 파일 생성 스크립트 (재실행 안전)
#
# 원본: rules/COMMON.md (공통 규칙 한 벌만 유지한다)
# 생성: 첫 줄 "# <이름> 지침" + 빈 줄 + COMMON.md 본문
#   - Claude -> CLAUDE.md  (agy는 GEMINI.md를 읽으므로 이름이 다르다)
#   - Codex  -> AGENTS.md
#   - agy    -> GEMINI.md
# 배치: 공용 작업 폴더(~/workspace/agents/)와 각 CLI 전역 위치 양쪽에 복사한다.
#       전역 위치에 있어야 어느 디렉터리에서 호출해도 지침이 적용된다.
#
# 주의: COMMON.md 안의 채널 ID·폴더 ID 같은 배포 환경 값은 실제 운용
#       환경에 맞게 채워져 있어야 한다. 코드베이스 사본에는 자리표시자를 둔다.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CODEBASE_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMMON_MD="${COMMON_MD:-$CODEBASE_DIR/rules/COMMON.md}"
SHARED_DIR="${SHARED_DIR:-$HOME/workspace/agents}"

if [ ! -f "$COMMON_MD" ]; then
  echo "오류: 공통 지침 원본이 없습니다: $COMMON_MD" >&2
  exit 1
fi
mkdir -p "$SHARED_DIR"

# generate <표시 이름> <파일명> <전역 디렉터리>
generate() {
  local name="$1" file="$2" global_dir="$3"
  local tmp
  tmp="$(mktemp)"
  {
    printf '# %s 지침\n\n' "$name"
    cat "$COMMON_MD"
  } > "$tmp"
  mkdir -p "$global_dir"
  cp "$tmp" "$SHARED_DIR/$file"
  cp "$tmp" "$global_dir/$file"
  rm -f "$tmp"
  echo "$file -> $SHARED_DIR/$file, $global_dir/$file"
}

generate "Claude" "CLAUDE.md" "$HOME/.claude"
generate "Codex"  "AGENTS.md" "$HOME/.codex"
generate "agy"    "GEMINI.md" "$HOME/.gemini"

echo "완료: 원본 $COMMON_MD 기준으로 3종 생성·복사했습니다."
