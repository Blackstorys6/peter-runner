#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="/root/dino-face-runner"
EXPECTED_REMOTE="https://github.com/Blackstorys6/peter-runner.git"
EXPECTED_BRANCH="main"
SCRIPT_PATH="scripts/safe-publish.sh"

fail() {
  echo "[错误] $1"
  exit 1
}

confirm() {
  local answer
  read -r -p "$1 [y/N]: " answer
  [[ "$answer" == "y" || "$answer" == "Y" ]]
}

is_backup() {
  case "$(basename "$1")" in
    *.bak|*.bak-*|*.backup|*.backup-*|*.before-*|*.bak.*|*.backup.*)
      return 0 ;;
    *)
      return 1 ;;
  esac
}

cd "$PROJECT_DIR"

echo "===== 皮特快跑 GitHub 安全发布 ====="

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "当前目录不是 Git 仓库"

BRANCH="$(git branch --show-current)"
REMOTE="$(git remote get-url origin 2>/dev/null || true)"

[[ "$BRANCH" == "$EXPECTED_BRANCH" ]] || fail "当前分支是 $BRANCH，不是 $EXPECTED_BRANCH"
[[ "$REMOTE" == "$EXPECTED_REMOTE" ]] || fail "origin 地址不匹配：$REMOTE"

echo "[通过] Git 仓库、分支和远程地址检查"

echo "===== 获取远程状态 ====="
git fetch origin || fail "无法获取远程仓库状态"

echo "===== 自动暂存文件 ====="
git add -u

while IFS= read -r -d '' file; do
  if ! is_backup "$file"; then
    git add -- "$file"
  fi
done < <(git ls-files --others --exclude-standard -z)

echo "===== 排除备份文件 ====="
while IFS= read -r -d '' file; do
  if is_backup "$file"; then
    git restore --staged -- "$file"
    echo "[排除] $file"
  fi
done < <(git diff --cached --name-only -z)

STAGED_COUNT="$(git diff --cached --name-only | wc -l)"
[[ "$STAGED_COUNT" -gt 0 ]] || echo "[提示] 没有新的文件变更"

echo "===== 敏感文件检查 ====="
while IFS= read -r -d '' file; do
  base="$(basename "$file")"

  case "$base" in
    .env.example)
      continue ;;
    .env|.env.*|*.pem|*.key|*.p12|*.pfx|*.crt|*.cer|id_rsa*|id_ed25519*|*credentials*)
      fail "发现可能包含敏感信息的文件：$file" ;;
  esac
done < <(git diff --cached --name-only -z)

echo "[通过] 文件名检查"

echo "===== Git 空白检查 ====="
git diff --cached --check || fail "发现空白或格式错误"

echo "===== 密钥内容检查 ====="
if git diff --cached --unified=0 -- . ":(exclude)$SCRIPT_PATH" |
  grep -Eiq 'gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----|(password|passwd|secret|api[_-]?key)[[:space:]]*[:=][[:space:]]*[A-Za-z0-9_./+=-]{12,}'; then
  fail "新增内容疑似包含密钥或明文密码，请检查后再发布"
fi

echo "[通过] 未发现匹配的常见密钥特征"

if [[ "$STAGED_COUNT" -gt 0 ]]; then
  echo
  echo "===== 本次提交文件 ====="
  git diff --cached --name-status
  echo
  git diff --cached --stat

  confirm "确认提交以上文件吗？" || fail "已取消提交"

  read -r -p "请输入提交说明（直接回车使用默认说明）: " MESSAGE
  MESSAGE="${MESSAGE:-Update Peter Runner}"

  git commit -m "$MESSAGE" || fail "提交失败"
else
  echo "[提示] 没有需要创建的新提交"
fi

echo
echo "===== 检查远程分支 ====="

if git show-ref --verify --quiet refs/remotes/origin/main; then
  COUNTS="$(git rev-list --left-right --count origin/main...HEAD)"
  BEHIND="$(echo "$COUNTS" | awk '{print $1}')"
  AHEAD="$(echo "$COUNTS" | awk '{print $2}')"

  [[ "$BEHIND" -eq 0 ]] || fail "远程分支有 $BEHIND 个本地尚未同步的提交，已停止推送"
else
  AHEAD="$(git rev-list --count HEAD)"
fi

if [[ "$AHEAD" -eq 0 ]]; then
  echo "[完成] 本地与远程没有待推送的提交"
  exit 0
fi

echo "[提示] 有 $AHEAD 个提交等待推送"
confirm "确认推送到 GitHub 吗？" || fail "已取消推送"

git push -u origin main || fail "推送失败，请检查 GitHub 登录和网络"

echo
echo "[成功] 皮特快跑源码已推送到 GitHub"
echo "仓库：https://github.com/Blackstorys6/peter-runner"
