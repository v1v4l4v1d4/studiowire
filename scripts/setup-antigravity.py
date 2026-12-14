"""Reuse Local Inbox or install it, and register the user-level MCP server."""
import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path


def write(path: Path, data: bytes):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
        output.write(data)
    os.replace(output.name, path)


def backup(path: Path, original: bytes):
    if path.read_bytes() != original:
        raise SystemExit(f"{path.name} 已被其他程序修改，请重新运行。")
    write(path.with_name(f"{path.name}.studiowire-{time.time_ns()}.bak"), original)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def install():
    os.umask(0o077)
    home = Path.home()
    binary = home / ".local/bin/studiowire"
    root = home / ".gemini/config"
    settings = root / "config.json"
    servers = root / "mcp_config.json"
    side = root / "sidecars/local-inbox"
    agy = shutil.which("agy")
    if not (agy and os.access(binary, os.X_OK) and settings.exists()
            and (home / ".gemini/antigravity/bin/agentapi").is_file()):
        raise SystemExit("请先安装 StudioWire、Antigravity 和 agy，并运行一次桌面端。")

    original = settings.read_bytes()
    config = json.loads(original)
    sidecars = config.setdefault("sidecars", {})
    mcp_raw = servers.read_bytes() if servers.exists() else b"{}"
    server = json.loads(mcp_raw).get("mcpServers", {}).get("studiowire")
    if server is not None and (server.get("command") != str(binary) or server.get("args") != ["mcp"]):
        raise SystemExit("已存在不同的 studiowire MCP 配置，未覆盖。")
    if not side.exists() and "local-inbox" not in sidecars:
        side.mkdir(parents=True)
        write(side / "inbox.sh", Path(__file__).with_name("inbox.sh").read_bytes())
        write(side / "sidecar.json", encode({
            "command": "/bin/sh",
            "args": ["inbox.sh"],
            "restart_policy": "on-failure",
            "display_name": "Local Inbox",
            "description": "Forward StudioWire messages to Antigravity",
        }))
    elif not (side / "sidecar.json").exists() or not (side / "inbox.sh").exists():
        raise SystemExit("已有 Local Inbox 安装不完整，未覆盖。")
    entry = sidecars.setdefault("local-inbox", {})
    if not entry.get("enabled"):
        entry["enabled"] = True
        backup(settings, original)
        write(settings, encode(config))

    if not server or server.get("disabled"):
        if servers.exists():
            backup(servers, mcp_raw)
        subprocess.run([agy, "mcp", "add", "studiowire", str(binary), "mcp"], check=True)
    print("Local Inbox 与 studiowire 已配置。首次安装后重新打开 Antigravity。")


if __name__ == "__main__":
    install()
