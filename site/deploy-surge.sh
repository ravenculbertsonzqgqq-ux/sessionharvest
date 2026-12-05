#!/usr/bin/env bash
# =============================================================================
# deploy-surge.sh —— 把站点发布到 Surge.sh 静态托管（备用站）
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
PUBLISH_DIR="${PUBLISH_DIR:-/tmp/sessionharvest-surge-publish}"

if [[ -z "${SURGE_LOGIN:-}" || -z "${SURGE_TOKEN:-}" ]]; then
  echo "✗ 请先设置 SURGE_LOGIN 与 SURGE_TOKEN 环境变量"
  echo "  npx surge login      # 注册/登录"
  echo "  npx surge token      # 取 token"
  exit 1
fi

echo "▶ 组装发布目录（便签候选：Surge 优先 + GitHub 兜底）"
PUBLISH_DIR="$(bash "$SCRIPT_DIR/build-publish.sh" "$PUBLISH_DIR" | sed -n 's/^PUBLISH_DIR=//p' | tail -n 1)"

echo "▶ 用便签构建脚本生成以 ${DOMAIN} 为首选收集台的产物"
node "$SCRIPT_DIR/build-bookmarklets.mjs" \
  --urls "https://${DOMAIN}/,https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/" \
  --out "$PUBLISH_DIR/bookmarklets"

echo "▶ 发布到 ${DOMAIN}"
( cd "$PUBLISH_DIR" && npx --yes surge ./ "${DOMAIN}" --token "$SURGE_TOKEN" )

echo ""
echo "✅ 已发布: https://${DOMAIN}/"
echo "※ 验收：node test/live.test.mjs https://${DOMAIN}/"
