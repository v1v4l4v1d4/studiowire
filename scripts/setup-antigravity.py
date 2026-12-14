"""Install the StudioWire sidecar and MCP server for Antigravity."""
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
    side = root / "sidecars/studiowire"
    agy = shutil.which("agy")
    if not (agy and os.access(binary, os.X_OK)
            and (home / ".gemini/antigravity/bin/agentapi").is_file()):
        raise SystemExit("请先安装 StudioWire、Antigravity 和 agy，并运行一次桌面端。")

    original = settings.read_bytes() if settings.exists() else b"{}"
    config = json.loads(original)
    sidecars = config.setdefault("sidecars", {})
    mcp_raw = servers.read_bytes() if servers.exists() else b"{}"
    server = json.loads(mcp_raw).get("mcpServers", {}).get("studiowire")
    if server is not None and (server.get("command") != str(binary) or server.get("args") != ["mcp"]):
        raise SystemExit("已存在不同的 studiowire MCP 配置，未覆盖。")
    manifest = side / "sidecar.json"
    worker = side / "inbox.sh"
    spec = {
        "command": "/bin/sh",
        "args": [worker.name],
        "restart_policy": "on-failure",
        "display_name": "StudioWire",
        "description": "Forward StudioWire messages to Antigravity",
    }
    if manifest.exists() and json.loads(manifest.read_bytes()) != spec:
        raise SystemExit("已存在不同的 studiowire Sidecar 配置，未覆盖。")
    source = Path(__file__).with_name(worker.name).read_bytes()
    side.mkdir(parents=True, exist_ok=True)
    if not worker.exists() or worker.read_bytes() != source:
        if worker.exists():
            backup(worker, worker.read_bytes())
        write(worker, source)
    if not manifest.exists():
        write(manifest, encode(spec))
    entry = sidecars.setdefault("studiowire", {})
    if not entry.get("enabled"):
        entry["enabled"] = True
        if settings.exists():
            backup(settings, original)
        write(settings, encode(config))

    if server is None or server.get("disabled"):
        if servers.exists():
            backup(servers, mcp_raw)
        args = ["add", "studiowire", str(binary), "mcp"] if server is None else ["enable", "studiowire"]
        subprocess.run([agy, "mcp", *args], check=True)
    print("StudioWire Sidecar 和 MCP 服务已配置。首次安装后重新打开 Antigravity。")


if __name__ == "__main__":
    install()
