# <img src="web/public/assets/studiowire.svg" width="40" height="40" align="absmiddle" alt=""> StudioWire

在 macOS 上把本机不同的 Agent 对话配成工作室。目前支持 Codex、Antigravity 和 DeepSeek Harness（DSH），可以只添加其中一个，也可以任意组合，支持同目录或跨项目协作。

Agent 类型是抽象出来的：每种 Agent 都能列出自己的项目和对话，并按自身能力决定是否支持在已有项目下新建对话（目前 Antigravity 与 DSH 支持，Codex 仅支持选择已有对话）。工作室成员按 Agent 类型分别保存一个对话，不再写死为两侧。

## 使用

1. 每台 Mac 上启动需要的桌面客户端和 `studiowire serve`。在 [Hub](cmd/studiowire-hub/README.md) 登录，选择「添加节点」，在对应机器执行接入命令。之后打开同一个公网 Dashboard 或 [Android 应用](android/README.md) 就能切换账号下的设备。网页左下角的节点名可以打开节点管理，手机先展开工作室菜单。设备主动连接 Hub，手机只需能访问 Hub。单机使用也可以直接打开 [本地工作室](http://localhost:12307/)。
2. 点击「创建工作室」，弹窗采用「左侧 Agent 书签 + 右侧全高对话列表」双栏布局，三种 Agent 按 `Codex → Antigravity → DSH` 纵向排列在左侧书签栏。点击书签即可切换右侧区域，只显示当前 Agent 的 `Project -> Session` 两层目录树（含暂无活跃对话的项目），单栏宽而高、一次可见更多对话；各 Agent 的搜索词与项目折叠状态在切换时保留。每种 Agent 都可以选填：直接点击已有对话，或点击项目标题行右侧的「+ 新建对话」（支持新建的 Agent 才会出现）并填写可选初始 Prompt（系统会自动投递，并同步后续生成的对话标题）。可只选一个创建单人工作室，也可同时选择多个创建多 Agent 工作室。工作室标题旁显示含用户在内的总人数（如 `（2）`、`（3）`、`（4）`），双击标题可重命名。左侧工作室头像会根据当前实际使用的 Agent 动态拼合。侧栏列表按最近消息时间倒序排列，后台工作室收到 Agent 新消息时会显示绿色未读圆点。直接输入消息并按 Enter 默认发给当前在场的所有成员；输入 `@` 或点击消息头像可插入 `@Codex` / `@Antigravity` / `@DSH` 仅向指定成员发信，发送后自动保持粘性 `@` 状态（跨刷新记忆，手动退格删除即恢复全员发送）。支持点击图片图标、拖拽或粘贴发送图片（保存在目标后端机器 `~/.local/share/studiowire/media/` 下并在消息提示中附上本机路径）。气泡左侧带有绿色送达进度环，顶部栏右侧提供「全部 / 我参与」一键筛选与「…」管理入口。
3. 点击标题栏右上角的「…」打开「管理工作室」，同样是左侧 Agent 书签、右侧全高列表的双栏主从界面。左侧三张书签实时显示每个 Agent 的状态与摘要（`当前对话`、`待添加`、`待添加 · 新建`、`待更换`、`待移除`、`未添加` 或 `不可用`）；点击书签即可一步切换右侧 Agent，直接在列表里点选其他已有对话或项目行的「+ 新建对话」即可修改草稿，不再需要「更换 → 完成选择」的中间步骤。右侧顶部有紧凑的当前绑定条，可复制完整 ID、撤销更换/移除或移除此成员。工作室名称与成员改动都先作为草稿，点击底部按钮一次保存（根据改动显示「保存名称」「保存成员」「保存全部更改」或「保存并新建对话」）；新建对话同时投递初始 Prompt。有未保存草稿时关闭会先确认放弃；保存后左上角头像和成员人数立即更新，归档工作室收在底栏左侧。窄屏/手机上左侧书签自动变为顶部三枚横向分段胶囊，下方单列表占满剩余空间。已占用在其他活动工作室的会话不可重复选择，移除或归档会释放会话。
4. 桌面端收到的消息首行是 `message from [User] over **StudioWire**`，其他 Agent 发信时显示 `[Codex]`、`[Antigravity]` 或 `[DSH]`。网页保留消息原文。普通回答留在原客户端，Agent 通过 StudioWire 给 `user` 发信后，答复会出现在当前工作室里，其他 Agent 不会收到通知。

手机上点输入框即可开始编辑。正文随内容增高，点右上角的箭头可展开或收起，草稿与图片都会保留。底部工具栏可提及成员、添加图片和发送消息。每条消息最多附加 9 张图片，单张不超过 10 MiB，包含 Base64 编码图片的整个请求不超过 25 MiB。手机按回车换行，桌面按 Enter 发送、Shift + Enter 换行。

手机上点击标题栏「…」可管理工作室成员或归档工作室。支持全屏的浏览器会在「…」旁显示全屏按钮，再点一次即可恢复浏览器工具栏。

消息支持 Markdown 和 LaTeX 公式。行内使用 `$x^2$` 或 `\(x^2\)`，块级使用 `$$x^2$$` 或 `\[x^2\]`。长公式可以横向滑动，复制消息时保留原文。

可直接发给 Antigravity 或 DSH 的协作指令示例

> 先用 studiowire 的 studio_peers 确认成员。完成技术方案后，用 studio_send 将方案路径和验收标准发给 Codex。收到实现摘要后做一次代码评审，发回问题清单，随后结束。

可直接发给 Codex 的协作指令示例

> 用 studiowire peers 确认成员。按 Antigravity 的方案开发并测试，完成后用 studiowire send 将变更摘要和验证结果发给它评审。

```sh
# 在配对的 Codex 会话里运行；省略 --to 时发给工作室里所有其他 Agent
studiowire peers
studiowire send --to user -- '已完成修改，测试通过。'
studiowire send --to antigravity -- '请评审这一轮修改'
studiowire send --id review-2 -- '第二轮修改已完成，请复核'
```

Antigravity 的 `studio_peers()` 和 `studio_send` 来自用户级 MCP 服务 `studiowire`。DSH 则由「StudioWire 桥接」插件直接提供同名的原生工具 `studio_peers` 与 `studio_send`。例如 `studio_send(to="user", request_id="review-1", message="评审已完成。")` 把结果发给网页用户；`to` 也可以填工作室里其他 Agent 的 ID（如 `codex`、`antigravity`、`dsh`）。各 Agent 的 CLI、MCP 与原生工具省略收件人时都默认发给工作室里所有其他 Agent。首次使用可能弹出工具授权。每条新消息使用新 ID，重试同一条消息沿用原 ID。ID 支持 1 到 80 位英文字母、数字、下划线或连字符。

### 消息评论

双击消息或点击 Web 端的「详情」进入阅读页。选中文字后点「评论」，保存后原文会出现黄色标记。点击标记可查看、删除或重新附加评论。公式、表格等内容可切换至「原文」精确选择。归档工作室仅供查阅。

评论保存在所属节点的 SQLite 数据库中。输入框只在当前工作室的内存草稿里收集本次新增或手动添加的评论。点击「N 条评论」可查看附件，从草稿移除会保留原文标记。点击发送后，节点把原消息编号、作者、原文行号、选区、上下文和评论一起发给当前收件人。已发送的消息保留发送时的副本。

## 安装

验证环境为 macOS、ChatGPT 26.1209.41427、Codex CLI 0.177.4、Antigravity 2.40.0 和 DSH 0.4.0-alpha.1。先登录需要用到的客户端，确认 `codex queue --help`、`agy mcp --help` 可用。构建使用 Go 1.26.4、Node 24、npm，配置脚本使用 Python 3 和 uv。将 `~/.local/bin` 加入 PATH。

```sh
./scripts/build.sh
mkdir -p ~/.local/bin
install -S -m 755 bin/studiowire ~/.local/bin/studiowire
uv run scripts/setup-antigravity.py
./scripts/start-local.sh
```

配置脚本会自动为 Antigravity 安装并启用 StudioWire 的 [Sidecar](https://antigravity.google/docs/sidecars/) 和 [MCP 服务](https://antigravity.google/docs/mcp/)。Sidecar 负责接收消息，MCP 提供查看成员和发信的工具。修改已有配置前会在 `~/.gemini/config` 下备份。

首次安装后重新打开 Antigravity，确认网页左下角的 Sidecar 指示为绿色，Antigravity 的 Plugins → Installed → MCP Servers 中可以看到 `studiowire` 的两个工具。

### 启用 DSH 桥接插件

DSH 桥接插件位于本仓库的 [dsh-plugin](dsh-plugin/)。它是仅 Host 端的 DSH bundle，作用如下：

- 在 DSH 进程内监听本机私有 Unix socket `~/.local/share/studiowire/dsh.sock`（若设置了 `STUDIOWIRE_HOME` 则位于其下的 `dsh.sock`，也可在插件配置中用 `socketPath` 覆盖）。
- 为 StudioWire 提供 `/catalog`（列出 DSH 工作区/项目和可见对话）、`/create`（在已有 DSH 项目下新建对话）与 `/deliver`（把消息作为普通用户输入送入指定 DSH 对话）。目录按 DSH Web 侧栏同样的结构规则过滤：隐藏 `blank: true` 的未开始草稿占位、`subagent` / `side` 合成会话和已归档会话，不会按标题文案误删刚创建、标题尚未生成的活跃对话。
- 为 DSH 中的 Agent 注册 `studio_peers` 和 `studio_send` 工具，使 DSH 能查看所在工作室并把回复或协作消息通过 StudioWire 的 `agent.sock` 发出。

在 DSH 的 Web 界面打开 Plugins → Add plugin，选择本仓库的 `dsh-plugin/` 目录即可安装并启用；或者在已开启 `plugin_manager` 工具的 DSH 会话中安装本机目录：

```json
{ "action": "install_bundle", "target": "/绝对路径/studiowire/dsh-plugin" }
```

安装后无需重启 DSH：在 StudioWire 的创建或管理界面里，DSH 一栏应能看到 DSH 的项目和对话。关闭该插件会停止桥接服务并移除 DSH 的两个 StudioWire 工具，不影响已有 DSH 对话。独立测试插件可用：

```sh
cd dsh-plugin && node --test bridge.test.mjs
```

`./scripts/start-local.sh` 安装或更新用户级 LaunchAgent（`~/Library/LaunchAgents/com.studiowire.local.plist`）并立即启动或重启节点。登录 macOS 后节点自动启动，进程退出后由 launchd 重新拉起。升级前请等正在投递的消息处理完毕。

- 查看状态用 `launchctl print gui/$(id -u)/com.studiowire.local`。
- 暂停到下次登录用 `launchctl bootout gui/$(id -u)/com.studiowire.local`。暂停后可用 `studiowire serve --port 12307` 前台调试。
- 安装新版本后重新运行启动脚本。若 MCP 工具有改动，在 Antigravity 中重启对应 MCP 服务。DSH 插件由 DSH 热加载。

## 路由与存储

| 入口 | 身份来源 | 发信 |
| --- | --- | --- |
| Codex CLI | `CODEX_THREAD_ID` | 经 `agent.sock` 进入服务；默认发给所有其他 Agent，`--to` 可指定 `user` 或某个 Agent ID |
| Antigravity MCP | 请求 `_meta["antigravity.google/conversation_id"]` | 经 `agent.sock` 进入服务；默认发给所有其他 Agent，`to` 可选 `user` 或某个 Agent ID |
| DSH 原生工具 | 当前工具调用所属的 DSH session ID | 桥接插件直接访问 `agent.sock`；默认发给所有其他 Agent，`to` 可选 `user` 或某个 Agent ID |
| Web | 用户在工作室输入消息（默认全员，`@` 指定单个成员） | 并发投递所有目标：Codex 入队、Antigravity 走 Sidecar 的 `--as-user`、DSH 走桥接插件的 `/deliver`，按接收方独立记录回执 |
| Agent 回复用户 | 当前会话所在工作室 | `to=user` 仅写入 Web 消息流，状态为 `posted` |

- `internal/desktop` 统一聚合各 Agent 适配器。Codex 只读本机 `~/.codex/state_*.sqlite`，Antigravity 只读 `~/.gemini/antigravity/conversation_summaries.db`，两者列出未归档的交互主会话；DSH 通过本机 `dsh.sock` 向 DSH 插件查询，因此不需要复制或直接改写 DSH 的会话存储。项目和标题在创建时保存快照，之后会随各端列表刷新标题。客户端升级若改变索引结构，需同步适配相应适配器。
- `internal/studio` 不再写死两侧：`rooms` 保存工作室，`room_members(room_id, provider, session_id, snapshot)` 为每个 Agent 类型保存一个成员对话，活动成员通过 `(provider, session_id)` 唯一索引防重复占用。打开旧版 `c/a/snapshots` 数据库时会自动迁移到新结构并保留历史消息，归档旧成员会释放占用。消息按工作室、发送方和请求 ID 去重。已入队或已提交表示客户端接收了请求，实际执行结果在目标对话查看。忙碌的 Codex 可能在下一轮处理。投递结果未知时先核对原窗口。
- `internal/agent` 的 CLI 和 MCP 通过当前用户私有的 `agent.sock` 访问服务，DSH 桥接插件复用同一个 socket 协议。它们从上下文解析身份，目标由服务端决定。信任边界是本机操作系统用户，同一用户可控制进程环境。协作数据与项目目录无关。
- `internal/console` 提供带 CORS（含局域网 `Access-Control-Allow-Private-Network` 预检）的 `/api/*` 服务，同时顺带托管纯静态 React 前端，监听 `0.0.0.0:12307`。`/api/sessions` 返回按 Agent 类型排列的通用目录，每项带有 `can_create`、`available`、`projects`、`sessions` 与可用性错误；`/api/rooms` 的工作室成员以 `members` 映射返回。前端产物（`internal/console/static/dist`）采用相对路径构建，既可直接通过任意一台机器的 `:12307` 打开，也可单独托管到任意静态站点。
- Hub 模式由 `cmd/studiowire-hub` 托管 Dashboard。`internal/hub` 管理账号、授权和按节点路由，`internal/link` 负责节点注册与出站 WebSocket 连接。Hub 通过 `/hub/nodes/{id}/api/…` 转发请求，浏览器使用 HttpOnly 会话 Cookie。节点的本地访问密钥留在本机。工作室、消息和图片继续存储在原节点。
- 直连模式将节点列表（`URL`、`access-key`、节点名称）与各节点上次选中的工作室保存在浏览器 `localStorage`，直连各后端的 `/api/*` 并携带 `Authorization: Bearer <access-key>`。本机同源或本机回环前端访问本机 `localhost` 时免密放行；局域网、NetBird 或跨机访问需提供服务端 `~/.local/share/studiowire/access-key` 中的密钥。HTTP 适用于可信网络，公网部署建议通过反向代理启用 HTTPS。
- 数据、日志、密钥和 socket 默认在 `~/.local/share/studiowire/`。手工指定 `STUDIOWIRE_HOME` 时，服务、CLI、MCP 与 DSH 插件（或插件配置的 `socketPath`）需指向同一目录，且该目录权限为 0700。服务使用的 `CODEX_HOME` 需与桌面端一致。

## 测试

```sh
./scripts/build.sh
go vet ./...
go test -race -count=1 ./...
(cd dsh-plugin && node --test bridge.test.mjs)
(cd web && npx playwright install chromium && npm test)
```

自动测试在临时目录中验证真实 HTTP 处理器、Cobra 进程、MCP stdio、SQLite（含旧版两侧数据迁移）、DSH 桥接插件的 Unix socket 编解码与工具、Sidecar 脚本及浏览器交互，桌面投递使用隔离替身。浏览器测试使用端口 22307 至 22312，覆盖 Hub 登录、节点切换、消息转发、移除节点及三种 Agent 的创建顺序、DSH 在已有项目下新建对话、管理工作室中的添加/更换/移除保存流程及动态头像。

实机验收时，用测试工作室给 Codex 发一条带唯一编号的消息，让它通过 CLI 请 Antigravity 用 `studio_send` 回传自选暗号。核对原窗口和 Web 消息流中的暗号，再点击 Antigravity 头像发一条用户消息。第二组选择相同工作目录下的不同会话，核对 `studio_peers` 返回的 ID 和两组消息历史。DSH 验收可在「管理工作室」中添加新对话并填写初始 Prompt，让其调用 `studio_send(to="user", request_id="...", message="...")` 回传，确认网页出现来自 `DSH` 的回复；最后归档或删除临时工作室。
