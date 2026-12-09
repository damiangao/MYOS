#!/usr/bin/env bash
# TUI 冒烟：真实终端不好自动化，这里用 script(1) 开一个 pty，喂几步输入，检查输出。
# 为什么需要它：TUI「能启动」和「能用」差得远——之前只验到前者，
# 结果一发消息就因 Loader 构造参数错误崩掉，回答也不显示。
#
# 用法：bash scripts/tui-smoke.sh [工作目录]
set -uo pipefail
DIR="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
OUT=$(mktemp)
fails=0

feed() { sleep "$1"; printf '%s' "$2"; [ -n "${3:-}" ] && printf '\r'; }

( feed 4 '记住口令 PINEAPPLE-31，只回复好' enter
  sleep 18
  printf '/new\r'; sleep 3
  feed 2 '口令是什么？不知道就只回答不知道' enter
  sleep 18
  printf '/exit\r'; sleep 2
) | timeout 90 script -q /dev/null bash -c "cd '$DIR' && myos" > "$OUT" 2>&1

clean() { LC_ALL=C tr '\r' '\n' < "$OUT" | sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g;s/\x1b\][^\x07]*\x07//g'; }

check() { if clean | grep -aq "$1"; then echo "  PASS $2"; else echo "  FAIL $2"; fails=$((fails+1)); fi; }

echo "TUI 冒烟：$DIR"
check 'MYOS ·' '界面上有标题'
check '会话已就绪' '启动就绪'
check '你 ▸ ' '输入被接管并回显'
check "ok" "一轮问答跑完"
check '新会话' '/new 生效'
check '不知道' '/new 之后不记得旧会话'
if clean | grep -aq 'TypeError\|not a function'; then echo "  FAIL 无运行时异常"; fails=$((fails+1)); else echo "  PASS 无运行时异常"; fi

rm -f "$OUT"
[ "$fails" -eq 0 ] && echo "全部通过" || echo "失败 $fails 项"
exit $((fails > 0))
