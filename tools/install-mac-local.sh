#!/bin/zsh
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
if ! command -v npm >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then
  NODE_REAL_BIN="$(dirname "$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$(command -v node)")")"
  export PATH="${NODE_REAL_BIN}:$PATH"
fi

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="直播切片工作台.app"
TARGET_APP="/Applications/${APP_NAME}"
SKIP_BUILD=0
FROM_EXISTING=0

for arg in "$@"; do
  case "$arg" in
    --skip-build) SKIP_BUILD=1 ;;
    --from-existing) FROM_EXISTING=1; SKIP_BUILD=1 ;;
    *)
      echo "未知参数：$arg"
      echo "用法：zsh tools/install-mac-local.sh [--skip-build | --from-existing]"
      exit 1
      ;;
  esac
done

case "$(uname -m)" in
  arm64)
    ELECTRON_ARCH="arm64"
    UNPACKED_DIR="$PROJECT_DIR/release/mac-arm64"
    ;;
  x86_64)
    ELECTRON_ARCH="x64"
    UNPACKED_DIR="$PROJECT_DIR/release/mac"
    ;;
  *)
    echo "不支持的 Mac 架构：$(uname -m)"
    exit 1
    ;;
esac

SOURCE_APP="${UNPACKED_DIR}/${APP_NAME}"

cd "$PROJECT_DIR"

if [[ "$FROM_EXISTING" -eq 0 ]]; then
  if [[ "$SKIP_BUILD" -eq 0 ]]; then
    echo "1/4 正在编译前端与 Electron 主进程..."
    npm run build
  fi
  echo "2/4 正在构建 Mac ${ELECTRON_ARCH} 本地应用包..."
  if [[ -x "$PROJECT_DIR/node_modules/.bin/electron-builder" ]]; then
    "$PROJECT_DIR/node_modules/.bin/electron-builder" --mac --"$ELECTRON_ARCH" --dir --publish never
  else
    npx electron-builder --mac --"$ELECTRON_ARCH" --dir --publish never
  fi
fi

if [[ ! -d "$SOURCE_APP" ]]; then
  echo "未找到已构建的应用包：$SOURCE_APP"
  exit 1
fi

echo "3/4 正在覆盖安装到 $TARGET_APP ..."
if pgrep -f "${TARGET_APP}/Contents/MacOS/" >/dev/null 2>&1; then
  osascript -e 'tell application "直播切片工作台" to quit' >/dev/null 2>&1 || true
  for _ in {1..20}; do
    if ! pgrep -f "${TARGET_APP}/Contents/MacOS/" >/dev/null 2>&1; then
      break
    fi
    sleep 0.25
  done
fi

rm -rf "$TARGET_APP"
ditto "$SOURCE_APP" "$TARGET_APP"
xattr -cr "$TARGET_APP" >/dev/null 2>&1 || true
codesign --force --deep --sign - "$TARGET_APP" >/dev/null 2>&1 || true

echo "4/4 正在清理项目构建目录中的多余 .app 副本并刷新系统索引..."
rm -rf "$PROJECT_DIR/release/mac" "$PROJECT_DIR/release/mac-arm64"

LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [[ -x "$LSREGISTER" ]]; then
  "$LSREGISTER" -f "$TARGET_APP" >/dev/null 2>&1 || true
fi

APP_VERSION="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$TARGET_APP/Contents/Info.plist" 2>/dev/null || echo "未知")"
echo "完成！已覆盖安装最新版「直播切片工作台」v${APP_VERSION} 至 $TARGET_APP"
