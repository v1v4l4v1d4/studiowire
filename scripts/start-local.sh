#!/bin/sh
set -eu
umask 077
dir="$HOME/.local/share/studiowire"
agents="$HOME/Library/LaunchAgents"
mkdir -p "$dir" "$agents"
label="com.studiowire.local"
domain="gui/$(id -u)"
job="$domain/$label"
plist="$agents/$label.plist"
bin="$HOME/.local/bin/studiowire"
test -x "$bin"
STUDIOWIRE_BIN_DIR="$HOME/.local/bin" "$bin" install >/dev/null
if codex_bin="$(command -v codex 2>/dev/null)" && [ -n "$codex_bin" ]; then
  codex_prefix="$(dirname "$codex_bin"):"
else
  codex_prefix=""
fi

# A submitted one-shot job can be unloaded when the calling app is force-quit.
tmp=$(mktemp "$agents/.$label.XXXXXX")
trap 'rm -f "$tmp"' EXIT
plutil -create xml1 "$tmp"
plutil -insert Label -string "$label" "$tmp"
plutil -insert ProgramArguments -array "$tmp"
plutil -insert ProgramArguments.0 -string "$bin" "$tmp"
plutil -insert ProgramArguments.1 -string serve "$tmp"
plutil -insert EnvironmentVariables -dictionary "$tmp"
plutil -insert EnvironmentVariables.HOME -string "$HOME" "$tmp"
plutil -insert EnvironmentVariables.PATH -string "${codex_prefix}$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" "$tmp"
plutil -insert StandardOutPath -string "$dir/service.log" "$tmp"
plutil -insert StandardErrorPath -string "$dir/service.err" "$tmp"
plutil -insert Umask -integer 63 "$tmp"
plutil -insert RunAtLoad -bool true "$tmp"
plutil -insert KeepAlive -bool true "$tmp"
plutil -lint -s "$tmp"
mv "$tmp" "$plist"
trap - EXIT

loaded() { launchctl print "$job" >/dev/null 2>&1; }
if loaded; then
  old_pid=$(launchctl print "$job" | awk '$1=="pid" && $2=="=" {print $3; exit}')
  launchctl bootout "$job"
  # Wait for Hertz to release the port and the database lock.
  for i in 1 2 3 4 5 6 7 8; do
    if ! loaded && { [ -z "$old_pid" ] || ! kill -0 "$old_pid" 2>/dev/null; }; then break; fi
    sleep 1
  done
  if loaded || { [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; }; then
    echo '原进程仍在退出，请查看服务日志' >&2
    exit 1
  fi
fi
launchctl bootstrap "$domain" "$plist"
for i in 1 2 3 4 5; do
  sleep 1
  if loaded && test -S "$dir/agent.sock" && curl -fs --max-time 2 -H 'X-StudioWire: 1' http://127.0.0.1:12307/api/rooms >/dev/null; then
    echo 'http://localhost:12307/'
    exit 0
  fi
done
echo "启动失败，请检查 $dir/service.err" >&2
exit 1
