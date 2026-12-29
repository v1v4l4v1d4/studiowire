// Package i18n localizes StudioWire-generated notices, never user content.
package i18n

import (
	"os"
	"strings"
)

type Language string

const (
	English Language = "en"
	Chinese Language = "zh"
)

// Only the primary language determines the interface, even when Chinese
// appears later in an Accept-Language list.
func Parse(value string) Language {
	tag, _, _ := strings.Cut(value, ",")
	tag, _, _ = strings.Cut(tag, ";")
	tag = strings.ToLower(strings.TrimSpace(tag))
	if tag == "zh" || strings.HasPrefix(tag, "zh-") || strings.HasPrefix(tag, "zh_") {
		return Chinese
	}
	return English
}

func LocalLanguage() Language {
	for _, key := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if v := os.Getenv(key); v != "" {
			return Parse(v)
		}
	}
	return English
}

func Local(message string) string {
	return LocalLanguage().Text(message)
}

func (lang Language) Text(message string) string {
	if lang != English || message == "" {
		return message
	}
	if text, ok := english[message]; ok {
		return text
	}
	if name, ok := strings.CutSuffix(message, " 仅支持选择已有会话"); ok {
		return "Choose an existing session for " + name + "."
	}
	if name, ok := strings.CutPrefix(message, "工作室尚未添加 "); ok {
		return "This studio has no " + strings.TrimSuffix(name, " 会话") + " session."
	}
	if rest, ok := strings.CutPrefix(message, "无法连接本机预览服务 localhost:"); ok {
		if port, _, found := strings.Cut(rest, "，"); found {
			return "Cannot connect to local preview service localhost:" + port + ". Make sure it is running."
		}
	}
	return message
}

var english = map[string]string{
	"问题已处理或已失效，请刷新工作室": "Already handled or expired. Refresh the studio.",
	"请填写每道题的有效答案":      "Enter a valid answer to each question.",
	"无法确认回答结果，请先核对桌面端": "Answer not confirmed. Check the desktop before trying again.",

	"需要 StudioWire 请求头":          "The StudioWire header is required.",
	"需要访问密钥":                     "An access key is required.",
	"访问密钥不正确":                    "Incorrect access key.",
	"请求格式错误":                     "Invalid request format.",
	"无效的分页位置":                    "Invalid page cursor.",
	"请填写 1 至 4000 字的评论和有效的请求 ID": "Enter a comment of 1–4,000 characters and a valid request ID.",
	"请填写 1 至 4000 字的评论":          "Enter a comment of 1–4,000 characters.",
	"选区与消息原文不符，请重新选择":            "The selected text has changed. Select it again.",
	"无效的书签类型":                                "Invalid pin target type.",
	"请选择当前工作室的消息":                            "Select a message in this studio.",
	"书签路径需为 1 至 2000 个字符":                    "Enter a pin path of 1 to 2,000 characters.",
	"无效的书签信息":                                "Invalid pin details.",
	"评论附件重复":                     "The same comment was attached twice.",
	"评论已删除或不属于本工作室，请移除该附件后重试":                             "A comment was deleted or belongs to another studio. Remove it and try again.",
	"评论附件过长，请分批发送":                                        "Too many comments to send at once. Split them into smaller batches.",
	"请用 studiowire 工具通信。":                                 "Use StudioWire tools to communicate.",
	"会话已被占用，或工作室成员不可变更":                                   "The session is in use or the studio membership cannot be changed.",
	"请先归档工作室后再删除":                                         "Archive the studio before deleting it.",
	"当前会话未加入活动工作室":                                        "No active studio for this session.",
	"请提供 1 至 12000 字的消息（或图片）和有效的请求 ID":                    "Provide a message of 1–12,000 characters or an attachment and a valid request ID.",
	"同一个请求 ID 已用于其他消息":                                    "This request ID has already been used for a different message.",
	"服务在发送期间退出，请先核对收件会话":                                  "The service stopped during delivery. Check the recipient session before retrying.",
	"请选择列表中的有效会话":                                         "Choose an available session from the list.",
	"请选择有效的项目":                                            "Choose a valid project.",
	"请选择列表中带有效目录的项目":                                      "Choose a project with a valid working directory.",
	"不支持的会话类型":                                            "Unsupported session type.",
	"同一侧不能同时选择已有会话和新建会话":                                  "Choose either an existing session or a new one for each agent.",
	"未能获取新建会话 ID":                                         "Could not get the new session ID.",
	"未命名对话":                                               "Untitled session",
	"未命名工作室":                                              "Untitled studio",
	"未关联项目":                                               "No project",
	"工作室名称最长 100 字":                                       "Studio names can contain up to 100 characters.",
	"初始 Prompt 最长 12000 字":                                "The initial prompt can contain up to 12,000 characters.",
	"请至少选择或新建一个会话":                                        "Select or create at least one session.",
	"无效的成员类型":                                             "Invalid member type.",
	"工作室至少保留一个 Agent 会话":                                  "Keep at least one agent in this studio.",
	"工作室名称不能为空":                                           "Enter a studio name.",
	"单条消息最多附加 9 张图片":                                      "You can attach up to 9 images per message.",
	"单条消息最多附加 9 个附件":                                      "You can attach up to 9 files per message.",
	"图片数据格式不正确":                                           "Invalid image data.",
	"附件数据格式不正确":                                           "Invalid attachment data.",
	"单张图片大小不能超过 10MB":                                     "Each image must be 10 MB or smaller.",
	"单个文档大小不能超过 10MB":                                     "Each document must be 10 MB or smaller.",
	"单个音频大小不能超过 20MB":                                     "Each audio file must be 20 MB or smaller.",
	"单个视频压缩后大小不能超过 20MB":                                  "Each compressed video must be 20 MB or smaller.",
	"仅支持 PNG、JPG、WEBP 或 GIF 图片":                           "Choose a PNG, JPG, WebP or GIF image.",
	"仅支持图片、视频（MP4/WEBM/MOV）或常见文档格式":                       "Choose an image, video (MP4/WebM/MOV), or supported document.",
	"仅支持图片、视频、音频或常见文档格式":                                  "Choose an image, video, audio file, or supported document.",
	"无法创建图片目录":                                            "Could not create the image directory.",
	"无法创建附件目录":                                            "Could not create the attachment directory.",
	"无法保存图片文件":                                            "Could not save the image.",
	"无法保存附件文件":                                            "Could not save the attachment.",
	"附带图片已保存在本机，可直接读取查看：":                                 "Attached images are available at these local paths: ",
	"附带视频已保存在本机，可直接读取查看：":                                 "Attached videos are available at these local paths: ",
	"附带音频已保存在本机，可直接读取查看：":                                 "Attached audio files are available at these local paths: ",
	"附带文档已保存在本机，可直接读取查看：":                                 "Attached documents are available at these local paths: ",
	"附带附件已保存在本机，可直接读取查看：":                                 "Attached files are available at these local paths: ",
	"当前工作室尚未添加其他 Agent 会话，仅支持向 user 发信":                   "This studio has no other agents. Only user can receive messages.",
	"不能给自己发信":                                             "You cannot send a message to yourself.",
	"收件人只能是 user 或当前工作室的其他 Agent":                         "Choose user or another agent in this studio.",
	"工作室暂无可用成员":                                           "No studio members are available.",
	"请选择收件人":                                              "Choose a recipient.",
	"单条消息最多附 100 条评论":                                     "You can attach up to 100 comments per message.",
	"无法读取 Codex 会话索引，请确认客户端已启动和索引版本":                      "Cannot read the Codex session index. Check that Codex is running and the index version is supported.",
	"无法读取 Antigravity 会话索引，请确认客户端已启动和索引版本":                "Cannot read the Antigravity session index. Check that Antigravity is running and the index version is supported.",
	"未确认投递结果，请先核对收件会话":                                    "Delivery could not be confirmed. Check the recipient session before retrying.",
	"无效的 Antigravity 项目 ID":                               "Invalid Antigravity project ID.",
	"请打开 Antigravity 并启用 StudioWire Sidecar":              "Open Antigravity and enable the StudioWire Sidecar.",
	"无法创建 Sidecar 请求":                                     "Could not create a Sidecar request.",
	"无法写入 Sidecar 新建会话请求":                                 "Could not send the new session request to the Sidecar.",
	"Antigravity 新建会话失败，请确认客户端已打开":                        "Could not start an Antigravity session. Check that the app is running.",
	"Antigravity 未返回有效的会话 ID":                             "Antigravity did not return a valid session ID.",
	"Sidecar 新建会话超时":                                      "The Sidecar timed out while creating the session.",
	"无效的桌面消息路由":                                           "Invalid desktop message route.",
	"无效的会话 ID":                                            "Invalid session ID.",
	"Codex 入队失败，请核对目标会话和本机登录状态":                           "Could not queue the message in Codex. Check the session and sign-in status.",
	"无法运行 codex CLI":                                      "Could not run the Codex CLI.",
	"无法写入 Sidecar 请求":                                     "Could not write the Sidecar request.",
	"agentapi 拒绝投递，请核对 Antigravity 会话及权限":                 "agentapi rejected the message. Check the Antigravity session and permissions.",
	"Sidecar 未取件，已撤回":                                     "The Sidecar did not collect the message. Delivery was cancelled.",
	"无法连接 DSH StudioWire 桥接插件，请确认 DSH 正在运行并已启用该插件":        "Cannot reach the DSH bridge. Start DSH and enable the StudioWire plugin.",
	"DSH 无法读取项目和对话列表":                                     "DSH could not list projects and sessions.",
	"DSH 返回了无效的项目列表":                                      "DSH returned an invalid project list.",
	"DSH 新建对话失败，请确认 DSH 正在运行":                             "Could not start a DSH session. Check that DSH is running.",
	"DSH 未返回有效的新对话 ID":                                    "DSH did not return a valid session ID.",
	"DSH 拒绝接收该消息，请核对目标对话":                                 "DSH rejected the message. Check the target session.",
	"请选择一个 DSH 项目":                                        "Choose a DSH project.",
	"未找到该项目，请刷新 DSH 项目列表":                                 "Project not found. Refresh the DSH project list.",
	"DSH 未返回新建对话 ID":                                      "DSH did not return a new session ID.",
	"无效的 DSH 会话 ID":                                       "Invalid DSH session ID.",
	"消息正文不能为空":                                            "Enter a message.",
	"该 DSH 对话已归档，无法接收消息":                                  "This DSH session is archived and cannot receive messages.",
	"DSH 未接受该消息":                                          "DSH did not accept the message.",
	"请先登录":                                                "Sign in first.",
	"无法登录":                                                "Could not sign in.",
	"退出失败":                                                "Could not sign out.",
	"读取节点失败":                                              "Could not load nodes.",
	"登录码无效或已过期":                                           "The sign-in code is invalid or expired.",
	"Google 登录尚未启用":                                       "Google sign-in is unavailable.",
	"无效请求":                                                "Invalid request.",
	"需要邮箱地址":                                              "Enter an email address.",
	"请先添加账号":                                              "Add an account first.",
	"请求无效":                                                "Invalid request.",
	"来源无效":                                                "Invalid origin.",
	"无法生成接入码":                                             "Could not generate an enrollment code.",
	"节点名称无效":                                              "Invalid node name.",
	"服务暂不可用":                                              "Service temporarily unavailable.",
	"接入码无效或已使用":                                           "This enrollment code is invalid or has already been used.",
	"注册失败":                                                "Registration failed.",
	"无法移除节点，请重试":                                          "Could not remove the node. Try again.",
	"无权操作该节点":                                             "You do not have access to this node.",
	"节点身份无效":                                              "Invalid node identity.",
	"接口不存在":                                               "Endpoint not found.",
	"节点不存在":                                               "Node not found.",
	"节点离线，请检查节点服务":                                        "Node offline. Check the node service.",
	"请求较多，请稍后再试":                                          "Too many requests. Try again later.",
	"请求过大":                                                "Request too large.",
	"连接中断，请先核对投递结果":                                       "Connection lost. Check delivery before retrying.",
	"节点请求失败，请检查本机服务":                                      "Node request failed. Check the local service.",
	"缺少桌面会话 ID，请从已配对的桌面会话调用":                              "Missing session ID. Run this from a linked desktop session.",
	"本机 Codex 与 Antigravity 工作室":                          "Connect local agent sessions in a StudioWire studio",
	"启动工作室服务":                                             "Start the StudioWire node",
	"Web 端口":                                              "Web port",
	"StudioWire 数据目录须为私有目录，请检查路径与权限 (0700)":               "The StudioWire data directory must be private (0700). Check its path and permissions.",
	"StudioWire 已运行":                                      "StudioWire is already running",
	"查看当前 Codex 会话所在的工作室及成员":                              "List the current Codex session's studio and members",
	"send [--to user|antigravity|dsh] [--id key] -- '正文'": "send [--to user|antigravity|dsh] [--id key] -- 'message'",
	"通过 --to user 回复 StudioWire 网页用户，默认发给工作室里其他 Agent；需要用户查看本机文件时请用 Markdown 链接 [文件名](/绝对路径)": "Reply to the user with --to user or send to all other agents by default; use Markdown links [name](/abs/path) when sharing local files for the user to inspect",
	"收件人：user 对应网页用户 [User]；其他 Agent 填 antigravity、dsh 等 ID；省略时发给所有其他 Agent": "Recipient ID (user, antigravity, dsh). Defaults to all other agents",
	"同一消息重试时复用的请求 ID":                   "Request ID to reuse when retrying this message",
	"启动 Antigravity stdio MCP":          "Start the Antigravity stdio MCP server",
	"请填写 Hub 的 HTTPS 地址":                "Enter the HTTPS URL of your Hub.",
	"注册失败，请检查地址和一次性接入码":                 "Registration failed. Check the URL and one-time code.",
	"管理本机与 StudioWire Hub 的连接":          "Manage this device's connection to StudioWire Hub",
	"使用 Hub 一次性接入码注册本机":                 "Register this device with a one-time code",
	"请提供 --token，或用 --token - 从标准输入读取":  "Provide --token or use --token - to read from standard input.",
	"本机已经绑定，请先运行 studiowire node leave": "This node is already linked. Run studiowire node leave first.",
	"已注册 %s (%s)，运行中的服务将自动连接。":          "Registered %s (%s). The running service will connect automatically.",
	"Hub 地址":      "Hub URL",
	"节点名称（默认主机名）": "Node name (defaults to hostname)",
	"一次性接入码，- 表示从标准输入读取":                      "One-time code or - for standard input",
	"从 Hub 移除本机并断开连接":                         "Remove this node from the Hub and disconnect",
	"节点配置错误":                                  "Invalid node configuration",
	"Hub 移除节点失败":                              "Could not remove the node from the Hub.",
	"StudioWire Hub 已撤销节点，请 node leave 后重新注册": "The Hub revoked this node. Run node leave and register again.",
	"查询当前工作室成员和可用收件人（user 及其他 Agent）。":        "List studio members and available recipients (user and other agents).",
	"通过 StudioWire 发信。收到来自 [User] 的 StudioWire 消息时，用 to=user 把答复发回网页；回复其他 Agent 时 to 填对方 ID；省略时发给其他 Agent。需要用户查看本机文件时请用 Markdown 链接 [文件名](/绝对路径)。": "Send a StudioWire message. Use to=user to reply to [User], an agent ID to reply to that agent, or omit to for all other agents. Use Markdown links [name](/abs/path) when sharing local files for the user to inspect.",
	"StudioWire 本地连接失败，请核对控制台记录": "Cannot reach StudioWire. Check the node logs",
	"消息": "Message",
	"回复 [User] 时填 user；发给其他 Agent 时填对方 ID（codex、antigravity、dsh）；省略时发给工作室里其他 Agent。": "Use user to reply to [User] or specify an agent ID (codex, antigravity, dsh). Omit to reach all other agents.",
	"消息正文": "Message text",
	"每条新消息的唯一 ID，1 到 80 个英文数字下划线或连字符，重试沿用相同 ID":          "Unique ID of 1–80 letters, digits, underscores or hyphens. Reuse it for retries.",
	"可选幂等 ID（1 到 80 个英文数字下划线或连字符），仅在重试同一条消息时传入；省略则自动生成。": "Optional idempotency ID (1–80 letters, digits, underscores or hyphens) for retrying the same message. Auto-generated when omitted.",
	"接入请求无效或已过期":                           "This enrollment request is invalid or expired.",
	"接入请求已过期或已取消，请重新运行 studiowire up":      "Enrollment expired or was cancelled. Run studiowire up again.",
	"无法发起浏览器登录授权，请检查 Hub 地址或使用 --token":    "Could not start browser enrollment. Check the Hub URL or pass --token.",
	"安装当前节点程序并复用本机签名身份":                    "Install this node binary using the local signing identity when available",
	"在 macOS 登录钥匙串中初始化专用本机签名身份":            "Initialize a dedicated local signing identity in the macOS login keychain",
	"一键配置本机 Agent、启动后台服务并接入控制台":            "Configure local agents, start the background service, and connect to the console",
	"已就绪本机 Agent：%s":                       "Configured local agents: %s",
	"提示：请打开或重启一次 Antigravity 以启用消息接收。":     "Tip: Open or restart Antigravity once to enable incoming messages.",
	"本地后台服务已运行 (http://localhost:%d/)":     "Local background service is running (http://localhost:%d/)",
	"已接入控制台：%s (%s → %s)":                  "Connected to console: %s (%s → %s)",
	"本机已绑定控制台：%s (节点 %s)":                  "Already connected to console: %s (node %s)",
	"请在浏览器确认接入本机 (%s)：":                    "Confirm connecting this Mac (%s) in your browser:",
	"正在等待浏览器确认…":                           "Waiting for browser approval…",
	"Hub 控制台地址":                            "Console Hub URL",
	"一次性接入码，省略时通过浏览器登录确认":                  "One-time enrollment token (opens browser sign-in when omitted)",
	"仅启动本地服务，不连接远程控制台":                     "Start local service only without connecting to a Hub",
	"重新在浏览器授权并绑定本机":                        "Re-authenticate in the browser and re-link this Mac",
	"仅打印授权链接，不自动打开浏览器":                     "Print the approval URL without opening a browser",
	"仅完成配置与节点绑定，不安装或重启 launchd 服务":         "Configure agents and Hub link without managing launchd",
	"本地服务端口":                               "Local service port",
	"查看本地服务、控制台连接和本机 Agent 状态":             "Show local service, console link, and desktop agent status",
	"本地服务：运行中 (http://localhost:%d/)":      "Local service: running (http://localhost:%d/)",
	"本地服务：未运行（执行 studiowire up 启动）":        "Local service: stopped (run studiowire up to start)",
	"控制台连接：%s (节点 %s)":                     "Console link: %s (node %s)",
	"控制台连接：未绑定（仅本地模式，执行 studiowire up 接入）": "Console link: not linked (local-only mode; run studiowire up to connect)",
	"已就绪": "ready",
	"已安装（打开或重启 Antigravity 后接收消息）": "installed (open or restart Antigravity to receive messages)",
	"未检测到":         "not detected",
	"桥接插件已就绪 (%s)": "bridge plugin staged (%s)",
	"配置文件已被其他程序修改，请重新运行":                                 "A configuration file changed concurrently. Run the command again.",
	"无法解析 Antigravity config.json":                       "Could not parse Antigravity config.json.",
	"无法解析 Antigravity mcp_config.json":                   "Could not parse Antigravity mcp_config.json.",
	"已存在不同的 studiowire MCP 配置，未覆盖":                       "Found an unrelated studiowire MCP configuration; left unchanged.",
	"已存在不同的 studiowire Sidecar 配置，未覆盖":                   "Found an unrelated studiowire Sidecar configuration; left unchanged.",
	"自动安装后台服务目前仅支持 macOS launchd，请直接运行 studiowire serve": "Automatic background service setup currently requires macOS launchd. Run studiowire serve directly.",
	"原进程仍在退出，请查看服务日志":                                    "The previous service process is still shutting down. Check the service logs.",

	"Antigravity 未就绪":                                                    "Antigravity offline",
	"最近回合执行失败":                                                           "The last turn failed.",
	"最近一次投递失败":                                                           "The last delivery failed.",
	"文件不存在或已被移动":                                                         "The file is missing or has been moved.",
	"该路径是目录，请选择具体文件":                                                     "This path is a directory. Choose a file.",
	"仅支持预览常规文件":                                                          "Only regular files can be previewed.",
	"出于安全限制，不允许读取该敏感路径":                                                  "This sensitive path cannot be read for security reasons.",
	"系统权限不足，无法读取该文件":                                                     "Permission denied when reading this file.",
	"macOS 隐私权限不足，无法读取文稿/桌面/下载目录中的文件；请在节点 Mac 的「系统设置 → 隐私与安全性 → 完全磁盘访问权限（或文件与文件夹）」中允许 studiowire": "macOS privacy permissions blocked access to Documents, Desktop, or Downloads. Allow studiowire under System Settings → Privacy & Security → Full Disk Access (or Files and Folders) on that Mac.",
	"读取文稿/桌面/下载目录超时：macOS 正在节点桌面上等待隐私授权弹窗确认，请前往该 Mac 点击「允许」，或在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中允许 studiowire": "Timed out reading Documents, Desktop, or Downloads: macOS is waiting for a privacy prompt on that Mac's screen. Click Allow on the Mac, or grant studiowire Full Disk Access in System Settings → Privacy & Security.",
	"读取文件超时，请检查文件所在磁盘或系统隐私权限": "Timed out while reading this file. Check the disk or system privacy permissions.",
	"暂不支持预览该文件格式":                                                        "This file format cannot be previewed.",
	"文件超过预览大小限制":                                                         "This file is larger than the preview size limit.",
	"文件不是有效的 UTF-8 文本":                                                   "This file is not valid UTF-8 text.",
	"选区与文件原文不符，请重新选择":                                                    "The selected text no longer matches the file. Select it again.",
	"无效的文件批注类型":                                                          "Invalid file comment type.",
	"文件批注内容无效":                                                           "Enter a valid comment target.",
	"文件批注范围无效":                                                           "Invalid file comment region.",
	"仅支持预览当前工作室授权的本机 localhost 端口":                                       "Only localhost HTTP ports authorized in this studio can be previewed.",
	"仅支持预览 1024–65535 范围内的本机 HTTP 端口":                                    "Only local HTTP ports in the range 1024–65535 can be previewed.",
	"不能在工作室预览面板中嵌套打开 StudioWire 自身服务端口":                                  "StudioWire's own console port cannot be previewed inside StudioWire.",
	"已归档工作室已停止本机端口预览":                                                    "Local port previews are stopped for archived studios.",
	"该本机端口未在当前活动工作室的 Agent 消息中授权预览":                                      "This local port has not been authorized by an agent message in the active studio.",
	"预览会话已失效，请从工作室消息重新打开链接":                                              "This preview session has expired. Reopen the link from the studio message.",
	"无法连接本机预览服务 localhost:%d，请确认该服务正在运行":                                 "Cannot connect to local preview service localhost:%d. Make sure it is running.",
	"请确认 Agent 启动的本地 Web 服务仍在运行，然后点右上角「刷新」重试。":                           "Make sure the local web server started by the agent is still running, then click Reload.",
	"send [--to user|antigravity|dsh] [--id key] [--image path] -- '正文'": "send [--to user|antigravity|dsh] [--id key] [--image path] -- 'message'",
	"可选本机图片路径（PNG/JPG/WEBP/GIF，最多 9 张），可重复传入":                            "Optional local image path (PNG/JPG/WEBP/GIF, up to 9). Repeat for multiple images.",
	"可选本机图片路径列表（PNG/JPG/WEBP/GIF，最多 9 张），随消息一并发送。": "Optional local image paths (PNG/JPG/WEBP/GIF, up to 9) to send with the message.",

	"启动支持 Steer 的 Codex 桌面端":                        "Launch the Codex desktop app with steering",
	"桌面端已就绪":                                        "Desktop ready",
	"桌面端已连接（暂不可新建对话）":                               "Desktop connected (new sessions unavailable)",
	"CLI 已就绪（仅支持排队）":                                "CLI ready (queue only)",
	"未确认 Codex 新建结果，请先核对桌面端":                        "Codex did not confirm creation. Check the desktop app before retrying.",
	"无法创建 Codex 会话，请检查桌面端连接和项目目录":                   "Could not create the Codex session. Check the desktop connection and project directory.",
	"Codex 首轮未启动，请检查桌面端中的新会话":                       "The first Codex turn did not start. Check the new session in the desktop app.",
	"尚未连接 Steer，请完全退出 ChatGPT 后执行 studiowire codex": "Steering is unavailable. Quit ChatGPT completely and run studiowire codex.",
}
