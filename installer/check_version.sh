#!/bin/bash
# 检查所有写死版本号的文件是否与目标版本一致
# 用法: ./installer/check_version.sh 1.1.4
#
# CI 只能通过参数覆盖 .iss 和 pkg 的版本号，JSX 里的 VERSION 和欢迎页文字
# 会随安装包原样发给用户。版本号忘改时让构建直接失败，而不是发出一个
# 安装包标着 v1.1.4、PS 对话框里却显示 v1.1.3 的版本。
set -euo pipefail

VERSION="${1:?用法: $0 <版本号，如 1.1.4>}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
V="${VERSION//./\\.}"

# 每行：文件路径|必须匹配的正则（扩展正则）
CHECKS=(
    "src/慧眼去星.jsx|^var VERSION = \"$V\";"
    "src/慧眼去星.jsx|^ \* 版本：$V\$"
    "src/StarOff.jsx|^var VERSION = \"$V\";"
    "src/StarOff.jsx|^ \* 版本：$V\$"
    "installer/installer_welcome.txt|v$V\$"
    "installer/SuperStarOff.iss|#define MyAppVersion \"$V\""
    "installer/build_mac.sh|^VERSION=\"$V\""
    "installer/build_windows.bat|set \"VERSION=$V\""
)

FAILED=0
for item in "${CHECKS[@]}"; do
    file="${item%%|*}"
    pattern="${item#*|}"
    # 去掉 \r：Windows runner 上 checkout 默认转为 CRLF，否则 $ 锚点匹配不上
    # 用进程替换而非管道：pipefail 下 grep -q 提前退出会让 tr 收到 SIGPIPE 而误判失败
    if grep -qE "$pattern" < <(tr -d '\r' < "$ROOT/$file"); then
        echo "[OK]   $file"
    else
        echo "[FAIL] $file 中的版本号不是 $VERSION"
        FAILED=1
    fi
done

if [ "$FAILED" -ne 0 ]; then
    echo ""
    echo "版本号不一致，请先把以上文件统一改为 $VERSION 再构建。"
    exit 1
fi
echo "版本号一致: $VERSION"
