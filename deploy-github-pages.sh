#!/usr/bin/env bash
# =============================================================================
# deploy-github-pages.sh —— 一键把站点发布到 GitHub Pages
# -----------------------------------------------------------------------------
# 前置条件：需要一个对目标仓库有 **Contents: Read and write** 权限的
#           fine-grained PAT（或 classic PAT，勾选 repo + workflow）。
#
#   export GH_TOKEN=github_pat_xxxxxxxx
#   bash site/deploy-github-pages.sh
#
# 可选环境变量：
#   REPO_OWNER   默认 ravenculbertsonzqgqq-ux
#   REPO_NAME    默认 sessionharvest
#   BRANCH       默认 main
#   PAGES_PATH   默认 /            （仓库根目录即站点根）
#   SOURCES      默认 github-pages 分支（不依赖 Actions 权限）
# =============================================================================
set -euo pipefail

REPO_OWNER="${REPO_OWNER:-ravenculbertsonzqgqq-ux}"
REPO_NAME="${REPO_NAME:-sessionharvest}"
BRANCH="${BRANCH:-main}"
PAGES_PATH="${PAGES_PATH:-/}"
SOURCES="${SOURCES:-github-pages}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PUBLISH_DIR="${PUBLISH_DIR:-/tmp/sessionharvest-pages-publish}"

if [[ -z "${GH_TOKEN:-}" ]]; then
  echo "✗ 请先设置 GH_TOKEN 环境变量（PAT 需含 Contents: Read and write）"
  exit 1
fi

API="https://api.github.com"
AUTH=(-H "Authorization: Bearer ${GH_TOKEN}" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")

echo "▶ 检查 token 与仓库权限"
curl -sf "${AUTH[@]}" "${API}/user" | python3 -c "import sys,json;d=json.load(sys.stdin);print('  账号:',d.get('login'))"

# 仓库不存在则创建
if ! curl -sf "${AUTH[@]}" "${API}/repos/${REPO_OWNER}/${REPO_NAME}" >/dev/null; then
  echo "  仓库不存在，创建 ${REPO_OWNER}/${REPO_NAME}"
  curl -sf "${AUTH[@]}" -X POST "${API}/user/repos" \
    -d "{\"name\":\"${REPO_NAME}\",\"private\":false,\"auto_init\":false,\"has_pages\":true}" >/dev/null
fi

# 校验写权限（这一步会明确告诉我们 PAT 是否缺 Contents: Write）
# ⚠️ 探针必须放在【一次性分支】上：写 main 会产生无意义的 "probe" 提交污染历史。
echo "▶ 校验仓库写权限"
PROBE_BRANCH="_perm_probe_$$"
PROBE=".perm-probe"
BASE_SHA=$(curl -sf "${AUTH[@]}" "${API}/repos/${REPO_OWNER}/${REPO_NAME}/git/ref/heads/${BRANCH}" \
  | python3 -c "import sys,json;d=json.load(sys.stdin);print(d.get('object',{}).get('sha',''))" 2>/dev/null || true)
if [[ -z "$BASE_SHA" ]]; then
  echo "  (无法读取 ${BRANCH} 分支，跳过探针)"
else
  curl -sf "${AUTH[@]}" -X POST "${API}/repos/${REPO_OWNER}/${REPO_NAME}/git/refs" \
    -d "{\"ref\":\"refs/heads/${PROBE_BRANCH}\",\"sha\":\"${BASE_SHA}\"}" >/dev/null || true
  WRITE_OK=$(curl -s -o /dev/null -w '%{http_code}' "${AUTH[@]}" \
    -X PUT "${API}/repos/${REPO_OWNER}/${REPO_NAME}/contents/${PROBE}" \
    -d "{\"message\":\"probe\",\"content\":\"cHJvYmUK\",\"branch\":\"${PROBE_BRANCH}\"}")
  # 清理探针分支（连同其中的探针文件一起消失，主分支历史不受影响）
  curl -sf "${AUTH[@]}" -X DELETE "${API}/repos/${REPO_OWNER}/${REPO_NAME}/git/refs/heads/${PROBE_BRANCH}" >/dev/null || true
  if [[ "$WRITE_OK" != "201" && "$WRITE_OK" != "200" ]]; then
    echo "✗ 仓库写权限不足（HTTP $WRITE_OK）。"
    echo "  请在 GitHub → Settings → Developer settings → Fine-grained tokens 里，"
    echo "  给该 PAT 加上：Repository permissions → Contents: Read and write。"
    exit 1
  fi
  echo "  写权限正常"
fi

echo "▶ 组装发布目录"
PUBLISH_DIR="$(bash "$SCRIPT_DIR/build-publish.sh" "$PUBLISH_DIR" | sed -n 's/^PUBLISH_DIR=//p' | tail -n 1)"
echo "  发布目录: ${PUBLISH_DIR}"

# Pages 源分支决定文件要提交到哪个分支
if [[ "$SOURCES" == "github-pages" ]]; then
  PAGES_BRANCH="gh-pages"
else
  PAGES_BRANCH="${BRANCH}"
fi

echo "▶ 用 GitHub API 提交站点文件 → ${PAGES_BRANCH}"
python3 "$SCRIPT_DIR/push-via-api.py" \
  --repo "${REPO_OWNER}/${REPO_NAME}" --branch "${PAGES_BRANCH}" --dir "${PUBLISH_DIR}" --token-env GH_TOKEN

echo "▶ 配置 GitHub Pages（源: ${PAGES_BRANCH}${PAGES_PATH}）"
PAGES_BODY="{\"source\":{\"branch\":\"${PAGES_BRANCH}\",\"path\":\"${PAGES_PATH}\"}}"
curl -sf "${AUTH[@]}" -X POST "${API}/repos/${REPO_OWNER}/${REPO_NAME}/pages" -d "$PAGES_BODY" >/dev/null || \
curl -sf "${AUTH[@]}" -X PUT "${API}/repos/${REPO_OWNER}/${REPO_NAME}/pages" -d "$PAGES_BODY" >/dev/null

URL="https://${REPO_OWNER}.github.io/${REPO_NAME}/"
echo ""
echo "✅ 已配置 GitHub Pages"
echo "   站点地址: ${URL}"
echo "   （首次构建需要 1–2 分钟，稍后刷新即可）"
echo ""
echo "※ 验收：node test/live.test.mjs ${URL}"
