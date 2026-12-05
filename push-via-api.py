#!/usr/bin/env python3
"""push-via-api.py —— 用 GitHub REST API 把一个目录提交到仓库分支。

不依赖 git 凭据助手，也不需要本地 SSH key；只需要一个对仓库有
Contents: Read and write 权限的 PAT。

用法：
  python3 push-via-api.py --repo owner/name --branch main --dir ./site --token-env GH_TOKEN
"""
import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = "https://api.github.com"


def api(method, path, token, data=None):
    url = path if path.startswith("http") else API + path
    body = json.dumps(data).encode() if data is not None else None
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "sessionharvest-deploy",
    }
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read().decode()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"message": raw[:300]}


def get_sha(token, repo, path, ref):
    st, d = api("GET", f"/repos/{repo}/contents/{path}?ref={ref}", token)
    if st == 200 and isinstance(d, dict):
        return d.get("sha")
    return None


def collect_files(base):
    out = []
    for root, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if d not in {".git", "node_modules", "__pycache__"}]
        for f in files:
            if f.startswith("."):
                continue
            full = os.path.join(root, f)
            rel = os.path.relpath(full, base).replace(os.sep, "/")
            out.append((rel, full))
    return sorted(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--branch", required=True)
    ap.add_argument("--dir", required=True)
    ap.add_argument("--token-env", default="GH_TOKEN")
    ap.add_argument("--message", default="deploy: update site")
    args = ap.parse_args()

    token = os.environ.get(args.token_env, "").strip()
    if not token:
        print(f"✗ 环境变量 {args.token_env} 为空", file=sys.stderr)
        return 1

    files = collect_files(args.dir)
    if not files:
        print("✗ 目录为空", file=sys.stderr)
        return 1
    print(f"  待提交 {len(files)} 个文件 → {args.repo}@{args.branch}")

    ok = fail = 0
    for rel, full in files:
        with open(full, "rb") as fh:
            raw = fh.read()
        content = base64.b64encode(raw).decode()
        sha = get_sha(token, args.repo, rel, args.branch)
        payload = {"message": f"{args.message}: {rel}", "content": content, "branch": args.branch}
        if sha:
            payload["sha"] = sha
        st, d = api("PUT", f"/repos/{args.repo}/contents/{rel}", token, payload)
        if st in (200, 201):
            ok += 1
            print(f"    ✓ {rel}")
        else:
            fail += 1
            print(f"    ✗ {rel} → HTTP {st} {d.get('message', '')}")
        time.sleep(0.12)

    print(f"  成功 {ok} / 失败 {fail}")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
