# <img src="web/public/assets/studiowire.svg" width="40" height="40" align="absmiddle" alt=""> StudioWire

[English](README.md) · **简体中文**

StudioWire 把一台 Mac 上的 **Codex**、**Antigravity** 和 **DeepSeek Harness（DSH）** 会话组成工作室。你可以用浏览器或 Android 手机给 Agent 发消息，在同一条时间线里查看它们的协作过程。

例如，让 Antigravity 编写技术方案，Codex 在同一份代码上开发，再由 Antigravity 评审修改。也可以跨项目协作，或只添加一个 Agent。

Web 跟随浏览器首选语言，Android 跟随系统首选语言。中文环境统一显示简体中文，其他语言默认显示英文。消息、项目名和会话标题保留原文。

## 接入 Mac

1. 在目标 Mac 终端执行两行命令即可完成安装、本地服务启动与控制台接入：
   ```sh
   curl -fsSL https://sophist.dev/install.sh | sh
   studiowire up
   ```
   `studiowire up` 会自动配置本机已安装的客户端（Codex、Antigravity、DSH），启动 `launchd` 后台服务，并打开浏览器引导接入[托管控制台](https://console.sophist.dev/)（也可在控制台点击「添加节点」复制带 `--token` 的静默接入命令，用 `--hub` 指向[自建 Hub](cmd/studiowire-hub/README.md)，或加 `--local` 仅开启[本地工作室](http://localhost:12307/)）。接入前请阅读[隐私政策](https://sophist.dev/privacy/)。
2. 在网页或 [Android 应用](android/README.md) 登录同一账号，展开侧栏并点击节点名即可切换设备。随时可通过 `studiowire status` 查看运行状态。

在 iPad 上用 Chrome 或 Safari 打开[控制台](https://console.sophist.dev/)，点「分享 → 添加到主屏幕」。如果有「作为 Web App 打开」选项，保持开启，从主屏幕启动时就会隐藏浏览器标签栏。

### 向 Codex 当前回合追加消息（macOS）

等任务完成后，用 ⌘Q 完全退出 ChatGPT，再运行 `studiowire codex`。每次完全退出后都用这条命令启动。执行 `studiowire status` 查看 Codex 一行。

| Codex 状态 | 可用功能 |
| --- | --- |
| 桌面端已就绪 | 可向当前回合追加消息，也可在已注册项目中新建对话。 |
| 桌面端已连接（暂不可新建对话） | 可向已有对话追加消息，桌面端尚未确认支持新建对话。 |
| CLI 已就绪（仅支持排队） | 可向已有对话排队发消息。从 Dock 启动 ChatGPT 时通常使用此模式。 |
| 未检测到 | 未连接桌面端，也未检测到兼容的 `codex queue` 命令。 |

启动命令通过本机转发进程接入桌面端自己的 app-server。目标会话正在执行时，StudioWire 把新消息追加到当前回合。会话空闲、转发进程不可用或 Codex 明确拒绝已结束的回合时，消息进入队列。若回执丢失，StudioWire 标记为「结果未知」并跳过自动重发，请先核对原会话。

### 回答 Codex 提问

更新节点后，用 `studiowire codex` 启动 ChatGPT。收到结构化提问时，点击输入框上方的提示条作答。琥珀色表示任务在等你，异步问题可以忽略。发送普通聊天消息不会提交表单。审批、敏感输入和来源无法确认的请求请在桌面端处理。

待答请求保存在本机转发进程的内存中。只要进程还在，重新打开工作室就能查看仍待处理的问题。重启 ChatGPT 会清空这些记录。纯文字提问和仅支持排队的连接不会触发提示条。自建 Hub 也需要更新才能转发回答。

## 使用工作室

### 选择会话

点「创建工作室」，切换 Agent 标签，展开项目或按项目、路径、标题、会话 ID 搜索。每个标签会保留自己的搜索词和项目展开状态。每种 Agent 最多添加一个会话。

| Agent | 选择已有会话 | 在已注册项目中新建会话 |
| --- | --- | --- |
| Codex | 支持 | `studiowire status` 显示「桌面端已就绪」（`Desktop ready`）时支持 |
| Antigravity | 支持 | 支持 |
| DSH | 支持 | 支持 |

点击项目旁的「新建对话」，可以选填初始 Prompt。没有活跃对话的项目也能新建。StudioWire 会把简短的协作说明和初始 Prompt 一起发给新会话，并在桌面端生成标题后同步更新。

安装或更新节点后，用 `studiowire codex` 启动 ChatGPT。转发进程会检查桌面端的项目接口。只有已注册且工作目录可用的 Codex 项目能新建对话。StudioWire 先绑定工作室，再通过同一条桌面连接启动首轮。旧版转发进程仍能向已有会话发送 Steer。

点击右上角「…」管理工作室。可以改名、复制会话 ID、添加、更换或移除成员，最后一次保存。Web 端也可以双击标题改名。工作室人数包含你自己。

一个会话只能加入一个活动工作室。移除成员或归档工作室会释放会话。归档后可以查阅历史，永久删除会清除工作室和其中的消息，原客户端里的会话仍会保留。

### 发送消息

- 默认发给工作室内所有 Agent。输入 `@` 或点击头像可指定一个成员。标题栏头像显示每个 Agent 的实时状态（空闲、工作中或异常）；点击头像即可发给该 Agent。下次打开这个工作室仍会保留该收件人，删除提及即可恢复全员发送。
- 桌面端按 Enter 发送，Shift+Enter 换行。手机按回车换行，点输入框右上角的箭头可展开或收起，草稿和图片会保留。底栏可提及成员、添加图片和发送消息。支持全屏的浏览器还会显示全屏按钮。
- 支持选择、拖拽或粘贴图片。每条消息最多附加 **9 张图片**，单张不超过 10 MiB，整个请求不超过 25 MiB。图片以二进制表单上传，旧节点仍使用 JSON。
- 节点把原图保存在 `~/.local/share/studiowire/media/`，向 Agent 提供本机路径。列表按需生成缩略图，存放在 `media/.thumbs/`，点开图片再取原图。Web 和 Android 为当前登录账号保留最多 24 MiB 的内存缓存，各节点的图片分开存取。刷新网页或退出登录后缓存清空。
- 点击消息旁的进度环查看各成员的投递结果。顶部可切换「全部」和「我参与」。
- 侧栏按最近消息时间排序，每个活动工作室只显示优先级最高的一项。依次为待回答（黄问号）、投递异常（红叹号）、工作中（橙色转圈）、成员异常（红叹号）、未读（绿点）。打开工作室、发送消息、回答或忽略问题，都会通过节点同步各设备的已读位置。

消息支持 Markdown 和 LaTeX 公式。行内使用 `$x^2$` 或 `\(x^2\)`，块级使用 `$$x^2$$` 或 `\[x^2\]`。长公式可以横向滑动，复制消息时保留原文。

### Agent 协作

桌面端收到的消息首行是 `message from [User] over **StudioWire**`，其他 Agent 发信时显示 `[Codex]`、`[Antigravity]` 或 `[DSH]`。网页保留消息原文。普通回答留在原客户端，Agent 通过 StudioWire 给 `user` 发信后，答复会出现在当前工作室里，其他 Agent 不会收到通知。

可直接发给 Antigravity 或 DSH 的协作指令示例

> 先用 studiowire 的 studio_peers 确认成员。完成技术方案后，用 studio_send 将方案路径和验收标准发给 Codex。收到实现摘要后做一次代码评审，发回问题清单，随后结束。

可直接发给 Codex 的协作指令示例

> 用 studiowire peers 确认成员。按 Antigravity 的方案开发并测试，完成后用 studiowire send 将变更摘要和验证结果发给它评审。

```sh
# 在配对的 Codex 会话里运行；省略 --to 时发给工作室里所有其他 Agent
studiowire peers
studiowire send --to user -- '已完成修改，测试通过。'
studiowire send --to user --image ./shot.png -- '界面已完成，请查收。'
studiowire send --to antigravity -- '请评审这一轮修改'
studiowire send --id review-2 -- '第二轮修改已完成，请复核'
```

Antigravity 的 `studio_peers()` 和 `studio_send` 来自用户级 MCP 服务 `studiowire`。DSH 则由「StudioWire 桥接」插件直接提供同名的原生工具 `studio_peers` 与 `studio_send`。例如 `studio_send(to="user", message="评审已完成。")` 把结果发给网页用户；`to` 也可以填工作室里其他 Agent 的 ID（如 `codex`、`antigravity`、`dsh`）。`studio_send` 也支持 `images=["..."]`，可附加最多 9 张本机 PNG、JPG、WebP 或 GIF 图片。各 Agent 的 CLI、MCP 与原生工具省略收件人时都默认发给工作室里所有其他 Agent。首次使用可能弹出工具授权。`request_id` 为可选项（省略时自动生成），仅在幂等重试同一条消息时复用相同的 `request_id`（1 到 80 位英文字母、数字、下划线或连字符）。

### 消息与文件批注

双击消息或点击 Web 端的「详情」进入阅读页。选中文字后点「评论」，保存后原文会出现黄色标记。点击阅读页的「N 条评论」可查看或重新附加评论。公式、表格等内容可切换至「原文」精确选择。归档工作室仅供查阅。

在 Web 阅读与预览页，悬停或点击黄色高亮或编号角标即可原位编辑或删除评论。保存修改后，原标记位置不变，草稿里的评论同步更新。图片查看器默认支持缩放与拖拽浏览，切换右下角「框选」即可拖选局部区域（点右键或点击图片外部可取消未保存的选框）。

点击消息里的本地文件路径或 `file://` 链接即可打开内嵌查看器（宽屏为分栏，窄屏与移动端为弹窗），支持文本与代码（含 `#L10-L20` 行号锚点）、Markdown（预览态与源码态均支持原位高亮标记）、沙箱 HTML、图片和视频。当活动工作室中的 Agent 消息发出 `http://localhost:<端口>` 或 `http://127.0.0.1:<端口>` 链接（`1024–65535`，不含 StudioWire 自身端口）时，点击即可在独立不透明沙箱中打开节点反向代理的实时预览，直接与页面交互、划选文字或点选 DOM 节点批注（临时预览令牌在空闲 30 分钟或工作室归档时自动失效）。可针对具体行、段落、DOM 节点、区域或视频时间点添加批注；发送下一条消息时，StudioWire 会把文件路径或页面 URL、行号或目标信息、引用内容与评论一并带上。敏感路径（如 `.env`、SSH/云密钥与 StudioWire 凭据）会被拦截。macOS 上读取 `~/Documents`、`~/Desktop` 或 `~/Downloads` 内的文件，需要在 **系统设置 → 隐私与安全性** 中允许 `~/.local/bin/studiowire`。

评论保存在所属节点的 SQLite 数据库中。当前工作室的内存草稿会收集新增、编辑或手动添加的评论。点击输入框里的「N 条评论」可查看附件，从草稿移除会保留原文标记。点击发送后，节点把原消息编号、作者、原文行号、选区、上下文和评论一起发给当前收件人。已发送的消息保留发送时的副本。

## 从源码构建（macOS）

验证环境为 macOS、ChatGPT 26.1209.41427、Codex CLI 0.177.4、Antigravity 2.40.0 和 DSH 0.4.0-alpha.1。日常使用可直接执行 `curl -fsSL https://sophist.dev/install.sh | sh` 与 `studiowire up`。如需使用 Go 1.26.4、Node 24、npm 从源码构建（请先将 `~/.local/bin` 加入 PATH）：

```sh
./scripts/build.sh --install
studiowire up --local
```

要在本机更新后保留 macOS 文件夹授权，可执行一次 `studiowire install --init-signing`，再运行 `studiowire up`。这会在登录钥匙串创建专用代码签名密钥。首次签名时确认 `codesign` 用钥请求，首次访问时允许对应文件夹。保持密钥与安装路径不变，后续安装及在该路径运行 `up` 会复用签名身份。若使用已有证书，每次更新时将 `STUDIOWIRE_CODESIGN_IDENTITY` 设为完整身份名称或指纹。

`studiowire up` 会自动备份 `~/.gemini/config` 下的既有文件，为已安装的 Antigravity 配置并启用 StudioWire 的 [Sidecar](https://antigravity.google/docs/sidecars/) 和 [MCP 服务](https://antigravity.google/docs/mcp/)，将 DSH 桥接插件释放至 `~/.local/share/studiowire/dsh-plugin`，并启动 `launchd` 后台服务。首次安装后重新打开一次 Antigravity 即可生效。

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

### 启动与更新节点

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
| Web 或 Android | 用户在工作室输入消息（默认全员，`@` 指定单个成员） | Codex 优先 Steer，空闲或未接入时入队。Antigravity 走 Sidecar 的 `--as-user`，DSH 走桥接插件的 `/deliver`。按接收方独立记录回执 |
| Agent 回复用户 | 当前会话所在工作室 | `to=user` 仅写入 Web 消息流，状态为 `posted` |

- `internal/desktop` 统一聚合各 Agent 适配器。Codex 只读本机 `~/.codex/state_*.sqlite`，Antigravity 只读 `~/.gemini/antigravity/conversation_summaries.db`，两者列出未归档的交互主会话；DSH 通过本机 `dsh.sock` 向 DSH 插件查询，因此不需要复制或直接改写 DSH 的会话存储。项目和标题在创建时保存快照，之后会随各端列表刷新标题。客户端升级若改变索引结构，需同步适配相应适配器。
- `internal/studio` 中，`rooms` 保存工作室，`room_members(room_id, provider, session_id, snapshot)` 为每个 Agent 类型保存一个成员对话，活动成员通过 `(provider, session_id)` 唯一索引防重复占用。打开旧版 `c/a/snapshots` 数据库时会自动迁移到新结构并保留历史消息，归档旧成员会释放占用。消息按工作室、发送方和请求 ID 去重。已入队或已提交表示客户端接收了请求，实际执行结果在目标对话查看。投递结果未知时先核对原窗口。
- `internal/agent` 的 CLI 和 MCP 通过当前用户私有的 `agent.sock` 访问服务，DSH 桥接插件复用同一个 socket 协议。它们从上下文解析身份，目标由服务端决定。信任边界是本机操作系统用户，同一用户可控制进程环境。协作数据与项目目录无关。
- `internal/console` 提供带 CORS（含局域网 `Access-Control-Allow-Private-Network` 预检）的 `/api/*` 服务，同时顺带托管纯静态 React 前端，监听 `0.0.0.0:12307`。`/api/sessions` 返回按 Agent 类型排列的通用目录，每项带有 `can_create`、`available`、`projects`、`sessions` 与可用性错误；`/api/rooms` 的工作室成员以 `members` 映射返回。前端产物（`internal/console/static/dist`）采用相对路径构建，既可直接通过任意一台机器的 `:12307` 打开，也可单独托管到任意静态站点。
- Hub 模式由 `cmd/studiowire-hub` 托管 Dashboard。`internal/hub` 管理账号、授权和按节点路由，`internal/link` 负责节点注册与出站 WebSocket 连接。Hub 终止 TLS，可读取经它转发的内容。Hub 通过 `/hub/nodes/{id}/api/…` 转发请求，浏览器使用 HttpOnly 会话 Cookie。节点的本地访问密钥留在本机。工作室、消息和图片继续存储在原节点。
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

自动测试在临时目录中验证真实 HTTP 处理器、Cobra 进程、MCP stdio、SQLite（含旧版两侧数据迁移）、DSH 桥接插件的 Unix socket 编解码与工具、Sidecar 脚本及浏览器交互，桌面投递使用隔离替身。浏览器测试使用端口 22307 至 22312，覆盖语言选择、Hub 登录、节点切换、消息转发、移除节点及三种 Agent 的创建顺序、DSH 在已有项目下新建对话、管理工作室中的添加/更换/移除保存流程及动态头像。

将 `SW_TEST_CODEX_BIN` 设为 Codex 可执行文件的绝对路径，运行 `go test -run TestBundledCodexSteer -count=1 .`，可在隔离的主目录中用真实 Codex 和本地模拟模型验证回合内追加消息。

实机验收时，用测试工作室给 Codex 发一条带唯一编号的消息，让它通过 CLI 请 Antigravity 用 `studio_send` 回传自选暗号。核对原窗口和 Web 消息流中的暗号，再点击 Antigravity 头像发一条用户消息。第二组选择相同工作目录下的不同会话，核对 `studio_peers` 返回的 ID 和两组消息历史。DSH 验收可在「管理工作室」中添加新对话并填写初始 Prompt，让其调用 `studio_send(to="user", request_id="...", message="...")` 回传，确认网页出现来自 `DSH` 的回复；最后归档或删除临时工作室。
