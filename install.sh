#!/usr/bin/env bash
# social-reader 一鍵安裝 / one-line installer (macOS & Linux)
#
#   curl -fsSL https://raw.githubusercontent.com/Hushaofong/yilanpov/HEAD/install.sh | bash
#
# What it does:
#   1. Checks that Node.js 18+ is installed (opens nodejs.org if not)
#   2. Downloads the skill into ~/.claude/skills/social-reader (where Claude Code finds it)
#   3. Downloads the browser engine it needs (~/.social-reader/runtime + Playwright's browser cache)
# Re-running it updates to the latest version. Nothing here needs sudo.
set -euo pipefail

REPO="${SOCIAL_READER_REPO:-Hushaofong/yilanpov}"
REF="${SOCIAL_READER_REF:-HEAD}"   # HEAD = the repo's default branch
DEST="${SOCIAL_READER_DEST:-$HOME/.claude/skills/social-reader}"

say()  { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# 1. Node.js
if ! command -v node >/dev/null 2>&1; then
  echo
  echo "還沒有安裝 Node.js（這個工具需要它才能執行）。"
  echo "Node.js is required. Install the LTS version from https://nodejs.org , reopen Terminal, then run this command again."
  if [ "$(uname)" = "Darwin" ]; then open "https://nodejs.org/" || true; fi
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "${NODE_MAJOR}" -ge 18 ] || fail "Node.js 18 以上才能使用（你的是 $(node -v)）。請到 https://nodejs.org 更新。"
command -v npm >/dev/null 2>&1 || fail "找不到 npm，請重新安裝 Node.js：https://nodejs.org"

# 2. Download skill
say "下載 social-reader（${REPO}@${REF}）..."
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
curl -fsSL "https://codeload.github.com/${REPO}/tar.gz/${REF}" -o "${TMP}/src.tgz" \
  || fail "下載失敗。請確認網路，以及 https://github.com/${REPO} 是公開的 repo。"
tar -xzf "${TMP}/src.tgz" -C "${TMP}"
SRC="$(find "${TMP}" -type d -path '*/plugins/social-reader/skills/social-reader' | head -n 1)"
[ -n "${SRC}" ] && [ -f "${SRC}/SKILL.md" ] || fail "下載的檔案裡找不到 social-reader skill。"

mkdir -p "$(dirname "${DEST}")"
rm -rf "${DEST}"
cp -R "${SRC}" "${DEST}"
say "已安裝到 ${DEST}"

# 3. Browser engine
say "安裝瀏覽器引擎（第一次約 1–5 分鐘）..."
node "${DEST}/scripts/social.mjs" setup >/dev/null || fail "瀏覽器引擎安裝失敗，請把上面的錯誤訊息截圖給開發者。"

echo
say "完成！✅"
echo "  • 在 Claude Code 裡直接說：「幫我看這篇 Threads 在講什麼 <連結>」"
echo "  • 或在終端機試試：node ~/.claude/skills/social-reader/scripts/social.mjs feed threads:zuck --limit 3 --format md"
