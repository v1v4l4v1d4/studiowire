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
	return message
}

var english = map[string]string{
	"需要 StudioWire 请求头":          "The StudioWire header is required.",
	"需要访问密钥":                     "An access key is required.",
	"访问密钥不正确":                    "Incorrect access key.",
	"请求格式错误":                     "Invalid request format.",
	"无效的分页位置":                    "Invalid page cursor.",
	"请填写 1 至 4000 字的评论和有效的请求 ID": "Enter a comment of 1–4,000 characters and a valid request ID.",
	"选区与消息原文不符，请重新选择":            "The selected text has changed. Select it again.",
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
	"图片数据格式不正确":                                           "Invalid image data.",
	"单张图片大小不能超过 10MB":                                     "Each image must be 10 MB or smaller.",
	"仅支持 PNG、JPG、WEBP 或 GIF 图片":                           "Choose a PNG, JPG, WebP or GIF image.",
	"无法创建图片目录":                                            "Could not create the image directory.",
	"无法保存图片文件":                                            "Could not save the image.",
	"附带图片已保存在本机，可直接读取查看：":                                 "Attached images are available at these local paths: ",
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
	"通过 --to user 回复 StudioWire 网页用户，默认发给工作室里其他 Agent":                       "Reply to the user with --to user or send to all other agents by default",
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
	"通过 StudioWire 发信。收到来自 [User] 的 StudioWire 消息时，用 to=user 把答复发回网页；回复其他 Agent 时 to 填对方 ID；省略时发给其他 Agent。": "Send a StudioWire message. Use to=user to reply to [User], an agent ID to reply to that agent, or omit to for all other agents.",
	"StudioWire 本地连接失败，请核对控制台记录": "Cannot reach StudioWire. Check the node logs",
	"消息": "Message",
	"回复 [User] 时填 user；发给其他 Agent 时填对方 ID（codex、antigravity、dsh）；省略时发给工作室里其他 Agent。": "Use user to reply to [User] or specify an agent ID (codex, antigravity, dsh). Omit to reach all other agents.",
	"消息正文": "Message text",
	"每条新消息的唯一 ID，1 到 80 个英文数字下划线或连字符，重试沿用相同 ID": "Unique ID of 1–80 letters, digits, underscores or hyphens. Reuse it for retries.",
}
