#!/bin/sh
set -eu
umask 077
dir="$HOME/.local/share/studiowire"
mkdir -p "$dir"
label="com.studiowire.local"
bin="$HOME/.local/bin/studiowire"
test -x "$bin"
codex_dir="$(dirname "$(command -v codex)")"
if launchctl list "$label" >/dev/null 2>&1; then
  old_pid=$(launchctl list | awk -v job="$label" '$3==job && $1 ~ /^[0-9]+$/ {print $1}')
  launchctl remove "$label"
  # launchctl removes the job asynchronously while Hertz closes its connections.
  for i in 1 2 3 4 5 6 7 8; do
    if ! launchctl list "$label" >/dev/null 2>&1 && { [ -z "$old_pid" ] || ! kill -0 "$old_pid" 2>/dev/null; }; then break; fi
    sleep 1
  done
  if launchctl list "$label" >/dev/null 2>&1 || { [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; }; then
    echo '原进程仍在退出，请查看服务日志' >&2
    exit 1
  fi
fi
launchctl submit -l "$label" -o "$dir/service.log" -e "$dir/service.err" -- /usr/bin/env \
  "HOME=$HOME" "PATH=$codex_dir:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" "$bin" serve
for i in 1 2 3 4 5; do
  sleep 1
  if launchctl list "$label" >/dev/null 2>&1 && test -S "$dir/agent.sock" && curl -fs --max-time 2 -H 'X-StudioWire: 1' http://127.0.0.1:12307/api/rooms >/dev/null; then
    echo 'http://localhost:12307/'
    exit 0
  fi
done
echo "启动失败，请检查 $dir/service.err" >&2
exit 1
