#!/usr/bin/env bash
# =============================================================================
# deploy-surge.sh —— 把 site/ 发布到 Surge.sh 静态托管
# -----------------------------------------------------------------------------
# 需要一个已验证邮箱的 Surge 账号：
#   1) 先注册：  npx surge login
#   2) 收验证邮件并点链接（否则域名只在上线那一次可访问）
#   3) 取 token：npx surge token
#
#   export SURGE_LOGIN=you@example.com
#   export SURGE_TOKEN=xxxxxxxx
#   bash site/deploy-surge.sh [域名]
#
# 默认域名：sessionharvest.surge.sh
# =============================================================================
set -euo pipefail

DOMAIN="${1:-sessionharvest.surge.sh}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PUBLISH_DIR="$(mktemp -d)"
trap 'rm -rf "$PUBLISH_DIR"' EXIT

if [[ -z "${SURGE_LOGIN:-}" || -z "${SURGE_TOKEN:-}" ]]; then
  echo "✗ 请先设置 SURGE_LOGIN 与 SURGE_TOKEN 环境变量"
  echo "  npx surge login      # 注册/登录"
  echo "  npx surge token      # 取 token"
  exit 1
fi

echo "▶ 准备发布目录"
cp -r "$ROOT/site/." "$PUBLISH_DIR/"
mkdir -p "$PUBLISH_DIR/extension" "$PUBLISH_DIR/cdp" "$PUBLISH_DIR/vendor" "$PUBLISH_DIR/downloads"
cp "$ROOT"/extension/* "$PUBLISH_DIR/extension/"
cp "$ROOT"/cdp/*       "$PUBLISH_DIR/cdp/"
cp "$ROOT"/vendor/*     "$PUBLISH_DIR/vendor/"

echo "▶ 打包配套工具"
( cd "$ROOT" && zip -qr "$PUBLISH_DIR/downloads/sessionharvest-extension.zip" extension )
( cd "$ROOT" && zip -qr "$PUBLISH_DIR/downloads/sessionharvest-toolkit.zip" extension cdp vendor )

echo "▶ 用便签构建脚本生成指向正式域名的产物"
node "$ROOT/site/build-bookmarklets.mjs" \
  --urls "https://${DOMAIN}/,https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/" \
  --out "$PUBLISH_DIR/bookmarklets"

echo "▶ 发布到 ${DOMAIN}"
( cd "$PUBLISH_DIR" && npx --yes surge ./ "${DOMAIN}" --token "$SURGE_TOKEN" )

echo ""
echo "✅ 已发布: https://${DOMAIN}/"
