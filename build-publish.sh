#!/usr/bin/env bash
# =============================================================================
# build-publish.sh —— 组装「站点发布目录」
# -----------------------------------------------------------------------------
# 产出目录结构（可直接作为静态站点根目录）：
#   index.html  assets/  bookmarklets/  userscript/
#   extension/  cdp/  vendor/
#   downloads/sessionharvest-extension.zip
#   downloads/sessionharvest-toolkit.zip
#
# 用法：bash site/build-publish.sh [输出目录]
#   默认输出到 /tmp/sessionharvest-publish
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT="${1:-/tmp/sessionharvest-publish}"

echo "▶ 重建用户脚本（由共享内核生成）"
node "$SCRIPT_DIR/build-userscript.mjs"

echo "▶ 重建便签（多候选收集台）"
node "$SCRIPT_DIR/build-bookmarklets.mjs" \
  --urls "https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/,https://sessionharvest.surge.sh/" \
  --out "$ROOT/site/bookmarklets"

echo "▶ 组装发布目录 → ${OUT}"
rm -rf "$OUT"
mkdir -p "$OUT"
cp -r "$ROOT/site/." "$OUT/"
rm -f "$OUT/README.md"          # 用项目根 README 覆盖
cp "$ROOT/README.md" "$OUT/README.md"

mkdir -p "$OUT/extension" "$OUT/cdp" "$OUT/vendor" "$OUT/downloads"
cp -r "$ROOT/extension/." "$OUT/extension/"
cp -r "$ROOT/cdp/."       "$OUT/cdp/"
cp -r "$ROOT/vendor/."    "$OUT/vendor/"

echo "▶ 打包下载物"
( cd "$ROOT" && zip -qr "$OUT/downloads/sessionharvest-extension.zip" extension )
( cd "$ROOT" && zip -qr "$OUT/downloads/sessionharvest-toolkit.zip" extension cdp vendor )

echo ""
echo "✅ 发布目录已就绪: ${OUT}"
find "$OUT" -maxdepth 2 -type d | sed "s|${OUT}|.|" | sort
ls -la "$OUT/downloads"

# 供调用方解析（只输出一行纯路径）
echo "PUBLISH_DIR=${OUT}"
