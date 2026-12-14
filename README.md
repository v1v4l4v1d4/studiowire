# <img src="web/public/assets/studiowire.svg" width="40" height="40" align="absmiddle" alt=""> StudioWire

在 macOS 上将一个 ChatGPT 桌面端的 Codex 会话与一个 Antigravity 对话配成工作室。支持同目录或跨项目协作。

## 使用

1. 打开两个桌面端，进入要协作的会话。打开 [工作室](http://localhost:12307/)，点击「创建工作室」。可按项目、标题、目录或 ID 搜索，两侧各选一个会话。
2. 点击头像，输入消息，按 Enter 以用户身份发给选中的会话。Shift + Enter 换行。标题右侧的「…」可以核对完整 ID、复制 ID 和归档。归档立即释放两个会话，保留可回看的历史。
3. 桌面端收到的消息首行是 `message from [User] over **StudioWire**`，搭档发信时显示 `[Codex]` 或 `[Antigravity]`。网页保留消息原文。普通回答留在桌面端，Agent 通过 StudioWire 给 `user` 发信后，答复会出现在当前工作室里，另一位 Agent 不会收到通知。

手机上在输入框左侧切换收件人，点击标题栏「…」查看两位成员的会话信息。支持全屏的浏览器会在「…」旁显示全屏按钮，再点一次即可恢复浏览器工具栏。

消息支持 Markdown 和 LaTeX 公式。行内使用 `$x^2$` 或 `\(x^2\)`，块级使用 `$$x^2$$` 或 `\[x^2\]`。长公式可以横向滑动，复制消息时保留原文。

可直接发给 Antigravity 的协作指令示例

> 先用 studiowire 的 studio_peers 确认搭档。完成技术方案后，用 studio_send 将方案路径和验收标准发给 Codex。收到实现摘要后做一次代码评审，发回问题清单，随后结束。

可直接发给 Codex 的协作指令示例

> 用 studiowire peers 确认搭档。按 Antigravity 的方案开发并测试，完成后用 studiowire send 将变更摘要和验证结果发给它评审。

```sh
# 在配对的 Codex 会话里运行
studiowire peers
studiowire send --to user -- '已完成修改，测试通过。'
studiowire send -- '请评审这一轮修改'
studiowire send --id review-2 -- '第二轮修改已完成，请复核'
```

Antigravity 的 `studio_peers()` 和 `studio_send` 来自用户级 MCP 服务 `studiowire`。例如 `studio_send(to="user", request_id="review-1", message="评审已完成。")` 把结果发给网页用户。CLI 和 MCP 省略收件人时都默认发给配对的 Agent。首次使用可能弹出工具授权。每条新消息使用新 ID，重试同一条消息沿用原 ID。ID 支持 1 到 80 位英文字母、数字、下划线或连字符。

## 安装

验证环境为 macOS、ChatGPT 26.1209.41427、Codex CLI 0.177.4 和 Antigravity 2.40.0。先登录两个桌面端，确认 `codex queue --help`、`agy mcp --help` 可用。构建使用 Go 1.26.4、Node 24、npm，配置脚本使用 Python 3 和 uv。将 `~/.local/bin` 加入 PATH。

```sh
./scripts/build.sh
mkdir -p ~/.local/bin
install -S -m 755 bin/studiowire ~/.local/bin/studiowire
uv run scripts/setup-antigravity.py
./scripts/start-local.sh
```

配置脚本会自动为 Antigravity 安装并启用 StudioWire 的 [Sidecar](https://antigravity.google/docs/sidecars/) 和 [MCP 服务](https://antigravity.google/docs/mcp/)。Sidecar 负责接收消息，MCP 提供查看成员和发信的工具。修改已有配置前会在 `~/.gemini/config` 下备份。

首次安装后重新打开 Antigravity，确认网页左下角的 Sidecar 指示为绿色，Antigravity 的 Plugins → Installed → MCP Servers 中可以看到 `studiowire` 的两个工具。

`scripts/start-local.sh` 通过 launchctl 在当前登录会话中启动或重启服务。停止用 `launchctl remove com.studiowire.local`，手动前台运行用 `studiowire serve --port 12307`。安装新版本后重启服务，若 MCP 工具有改动，在 Antigravity 中重启对应 MCP 服务。

## 路由与存储

| 入口 | 身份来源 | 投递 |
| --- | --- | --- |
| Codex CLI | `CODEX_THREAD_ID` | StudioWire Sidecar → `agentapi send-message --title` |
| Antigravity MCP | 请求 `_meta["antigravity.google/conversation_id"]` | `codex queue --thread`，正文带 Agent 来源 |
| Web | 用户选择工作室和收件人 | Codex 入队，Antigravity 使用 `--as-user` |
| Agent 回复用户 | 当前会话所在工作室 | `to=user` 仅写入 Web 消息流，状态为 `posted` |

- `internal/desktop` 只读本机 `~/.codex/state_*.sqlite` 和 `~/.gemini/antigravity/conversation_summaries.db`，列出未归档的交互主会话。项目和标题在创建时保存快照。客户端升级若改变索引结构，需同步适配本模块。
- `internal/studio` 用 SQLite 约束活动配对唯一性。按工作室、发送方和请求 ID 去重。已入队或已提交表示客户端接收了请求，实际执行结果在目标对话查看。忙碌的 Codex 可能在下一轮处理。投递结果未知时先核对原窗口。
- `internal/agent` 的 CLI 和 MCP 通过当前用户私有的 Unix socket 访问服务。它们从上下文解析身份，目标由服务端决定。信任边界是本机操作系统用户，同一用户可控制进程环境。配对数据与项目目录无关。
- `internal/console` 用 Hertz 托管 React 与 Web API，监听 `0.0.0.0:12307`。本机用 `localhost` 免密访问。通过局域网或 NetBird 远程访问时，输入服务端 `~/.local/share/studiowire/access-key` 中的密钥。HTTP 适用于可信网络。
- 默认勾选「记住此设备」。同一浏览器再次打开相同地址会自动登录，有效期 365 天，使用时按天续期。侧栏「忘记此设备」可单独撤销登录。取消勾选时使用临时会话，最长 24 小时。浏览器通过 HttpOnly Cookie 保存随机凭证，`studio.db` 的 `web_sessions` 表只存凭证摘要、期限和记住选项。更换访问密钥并重启服务会使旧凭证失效。
- 数据、日志、密钥和 socket 默认在 `~/.local/share/studiowire/`。手工指定 `STUDIOWIRE_HOME` 时，服务、CLI 和 MCP 需指向同一个权限为 0700 的目录。服务使用的 `CODEX_HOME` 需与桌面端一致。

## 测试

```sh
./scripts/build.sh
go vet ./...
go test -race -count=1 ./...
(cd web && npx playwright install chromium && npm test)
```

自动测试在临时目录中验证真实 HTTP 处理器、Cobra 进程、MCP stdio、SQLite、Sidecar 脚本与浏览器交互，桌面投递使用隔离替身。浏览器测试使用端口 22307。

实机验收时，用测试工作室给 Codex 发一条带唯一编号的消息，让它通过 CLI 请 Antigravity 用 `studio_send` 回传自选暗号。核对两个原窗口和 Web 消息流中的暗号，再点击 Antigravity 头像发一条用户消息。第二组选择相同工作目录下的不同会话，核对 `studio_peers` 返回的 ID 和两组消息历史，最后归档临时组。
