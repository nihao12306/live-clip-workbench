#!/bin/zsh
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
if ! command -v npm >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then
  NODE_REAL_BIN="$(dirname "$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$(command -v node)")")"
  export PATH="${NODE_REAL_BIN}:$PATH"
fi

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$PROJECT_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js，请先安装 Node.js 20 或更高版本。"
  exit 1
fi

case "$(uname -m)" in
  arm64) ELECTRON_ARCH="arm64" ;;
  x86_64) ELECTRON_ARCH="x64" ;;
  *) echo "不支持的 Mac 架构：$(uname -m)"; exit 1 ;;
esac

echo "正在安装依赖并构建 Mac ${ELECTRON_ARCH} 版本……"
npm ci
npm run build
npx electron-builder --mac dmg zip --"$ELECTRON_ARCH" --publish never
zsh "$PROJECT_DIR/tools/install-mac-local.sh" --from-existing

echo "构建与本机覆盖安装已完成，安装包位于：$PROJECT_DIR/release"
