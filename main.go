package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/spf13/cobra"
	"github.com/v1v4l4v1d4/studiowire/internal/agent"
	"github.com/v1v4l4v1d4/studiowire/internal/console"
	"github.com/v1v4l4v1d4/studiowire/internal/desktop"
	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
	"github.com/v1v4l4v1d4/studiowire/internal/link"
	"github.com/v1v4l4v1d4/studiowire/internal/setup"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func env(key, fallback string) string {
	if s := os.Getenv(key); s != "" {
		return s
	}
	return fallback
}

func run(home, dir string) error {
	client := agent.Client{Socket: filepath.Join(dir, "agent.sock")}
	root := &cobra.Command{Use: "studiowire", Short: i18n.Local("本机 Codex 与 Antigravity 工作室"), SilenceUsage: true}
	serve := &cobra.Command{Use: "serve", Args: cobra.NoArgs, Short: i18n.Local("启动工作室服务")}
	port := serve.Flags().Uint16("port", 12307, i18n.Local("Web 端口"))
	serve.RunE = func(cmd *cobra.Command, args []string) error {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return err
		}
		info, err := os.Lstat(dir)
		if err != nil {
			return err
		}
		if !info.IsDir() || info.Mode().Perm()&0077 != 0 {
			return errors.New(i18n.Local("StudioWire 数据目录须为私有目录，请检查路径与权限 (0700)"))
		}
		lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_CREATE|os.O_RDWR, 0600)
		if err != nil {
			return err
		}
		defer lock.Close()
		if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
			return errors.New(i18n.Local("StudioWire 已运行"))
		}
		_ = os.Remove(client.Socket)
		ln, err := net.Listen("unix", client.Socket)
		if err != nil {
			return err
		}
		defer ln.Close()
		if err = os.Chmod(client.Socket, 0600); err != nil {
			return err
		}
		path := filepath.Join(dir, "access-key")
		raw, err := os.ReadFile(path)
		if os.IsNotExist(err) {
			var secret [32]byte
			rand.Read(secret[:])
			raw = []byte(hex.EncodeToString(secret[:]))
			err = os.WriteFile(path, raw, 0600)
		}
		if err != nil {
			return err
		}
		// Codex is optional: machines that only run Antigravity or DSH must still start cleanly.
		bin, _ := exec.LookPath("codex")
		d := desktop.NewWithDsh(home, env("CODEX_HOME", filepath.Join(home, ".codex")), bin,
			env("STUDIOWIRE_DSH_SOCKET", filepath.Join(dir, "dsh.sock")))
		s, err := studio.Open(filepath.Join(dir, "studio.db"), d)
		if err != nil {
			return err
		}
		defer s.Close()
		go func() {
			if err := agent.Serve(ln, s); err != nil && !errors.Is(err, net.ErrClosed) {
				fmt.Fprintln(os.Stderr, err)
			}
		}()
		h := console.HTTP(fmt.Sprintf("0.0.0.0:%d", *port), strings.TrimSpace(string(raw)), s)
		ctx, cancel := context.WithCancel(cmd.Context())
		defer cancel()
		go link.Run(ctx, dir, fmt.Sprintf("http://127.0.0.1:%d", *port), strings.TrimSpace(string(raw)))
		h.Spin()
		return nil
	}
	peers := &cobra.Command{Use: "peers", Short: i18n.Local("查看当前 Codex 会话所在的工作室及成员"), Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, args []string) error {
		out, err := client.CLI(cmd.Context(), "peers", agent.Request{})
		fmt.Print(out)
		return err
	}}
	send := &cobra.Command{Use: i18n.Local("send [--to user|antigravity|dsh] [--id key] [--image path] -- '正文'"), Short: i18n.Local("通过 --to user 回复 StudioWire 网页用户，默认发给工作室里其他 Agent；需要用户查看本机文件时请用 Markdown 链接 [文件名](/绝对路径)"), Args: cobra.ExactArgs(1)}
	to := send.Flags().String("to", "", i18n.Local("收件人：user 对应网页用户 [User]；其他 Agent 填 antigravity、dsh 等 ID；省略时发给所有其他 Agent"))
	key := send.Flags().String("id", "", i18n.Local("同一消息重试时复用的请求 ID"))
	images := send.Flags().StringArray("image", nil, i18n.Local("可选本机图片路径（PNG/JPG/WEBP/GIF，最多 9 张），可重复传入"))
	send.RunE = func(cmd *cobra.Command, args []string) error {
		if *key == "" {
			*key = uuid.NewString()
		}
		out, err := client.CLI(cmd.Context(), "send", agent.Request{To: *to, Key: *key, Message: args[0], Images: *images})
		fmt.Print(out)
		return err
	}
	up := upCommand(home, dir)
	status := statusCommand(home, dir)
	root.AddCommand(installCommand(home), up, status, codexCommand(home, dir), serve, peers, send, link.NodeCommand(dir), &cobra.Command{Use: "mcp", Short: i18n.Local("启动 Antigravity stdio MCP"), Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, args []string) error { return client.MCP(cmd.Context()) }})
	return root.Execute()
}

func nodeInstallPath(home string) string {
	return filepath.Join(env("STUDIOWIRE_BIN_DIR", filepath.Join(home, ".local", "bin")), "studiowire")
}

func installCommand(home string) *cobra.Command {
	var initialize bool
	cmd := &cobra.Command{
		Use: "install", Args: cobra.NoArgs,
		Short: i18n.Local("安装当前节点程序并复用本机签名身份"),
		RunE: func(cmd *cobra.Command, args []string) error {
			source, err := os.Executable()
			if err != nil {
				return err
			}
			target := nodeInstallPath(home)
			if err := setup.InstallNode(cmd.Context(), source, target, initialize); err != nil {
				return err
			}
			fmt.Fprintln(cmd.OutOrStdout(), target)
			return nil
		},
	}
	cmd.Flags().BoolVar(&initialize, "init-signing", false, i18n.Local("在 macOS 登录钥匙串中初始化专用本机签名身份"))
	return cmd
}

func resolveSelfBinary(home string) string {
	if exe, err := os.Executable(); err == nil && exe != "" {
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			return resolved
		}
		return exe
	}
	return filepath.Join(home, ".local", "bin", "studiowire")
}

func openBrowser(target string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", target)
	case "linux":
		cmd = exec.Command("xdg-open", target)
	default:
		return
	}
	_ = cmd.Start()
}

func upCommand(home, dir string) *cobra.Command {
	var hubURL, name, token string
	var localOnly, relink, noBrowser, noService bool
	var port uint16
	cmd := &cobra.Command{
		Use:   "up",
		Args:  cobra.NoArgs,
		Short: i18n.Local("一键配置本机 Agent、启动后台服务并接入控制台"),
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			out := cmd.OutOrStdout()
			if err := os.MkdirAll(dir, 0700); err != nil {
				return err
			}
			_ = os.Chmod(dir, 0700)

			binPath := resolveSelfBinary(home)
			// An older installer may have placed an ad-hoc build here. Leave
			// source builds and package-manager paths outside our control.
			if !noService && binPath == nodeInstallPath(home) {
				if err := setup.InstallNode(ctx, binPath, binPath, false); err != nil {
					return err
				}
			}
			agyStatus, err := setup.ConfigureAntigravity(home, binPath, embeddedInboxScript)
			if err != nil {
				return err
			}
			dshStatus, err := setup.StageDSHPlugin(ctx, home, dir, embeddedDSHPlugin)
			if err != nil {
				return err
			}
			_, codexErr := exec.LookPath("codex")
			codexFound := codexErr == nil

			var detected []string
			if codexFound {
				detected = append(detected, "Codex")
			}
			if agyStatus.Installed {
				detected = append(detected, "Antigravity")
			}
			if dshStatus.Installed {
				detected = append(detected, "DSH")
			}
			if len(detected) > 0 {
				fmt.Fprintf(out, i18n.Local("已就绪本机 Agent：%s")+"\n", strings.Join(detected, ", "))
			}
			if agyStatus.Installed && !agyStatus.Ready {
				fmt.Fprintln(out, i18n.Local("提示：请打开或重启一次 Antigravity 以启用消息接收。"))
			}

			if !noService {
				if err := setup.EnsureService(ctx, setup.ServiceOptions{
					Home:    home,
					DataDir: dir,
					BinPath: binPath,
					Port:    port,
				}); err != nil {
					return err
				}
				fmt.Fprintf(out, i18n.Local("本地后台服务已运行 (http://localhost:%d/)")+"\n", port)
			}

			if localOnly {
				return nil
			}

			if token == "-" {
				b, err := io.ReadAll(io.LimitReader(cmd.InOrStdin(), 512))
				if err != nil {
					return err
				}
				token = strings.TrimSpace(string(b))
			}
			targetHub := strings.TrimRight(strings.TrimSpace(hubURL), "/")
			if name == "" {
				name = link.DefaultNodeName()
			}

			if token != "" {
				cfg, err := link.EnrollWithToken(ctx, dir, targetHub, name, token)
				if err != nil {
					return err
				}
				fmt.Fprintf(out, i18n.Local("已接入控制台：%s (%s → %s)")+"\n", name, cfg.ID, cfg.Hub)
				return nil
			}

			existing, hasExisting := link.LoadConfig(dir)
			hubExplicit := cmd.Flags().Changed("hub")
			if hasExisting && !relink && (!hubExplicit || existing.Hub == targetHub) {
				fmt.Fprintf(out, i18n.Local("本机已绑定控制台：%s (节点 %s)")+"\n", existing.Hub, existing.ID)
				return nil
			}

			cfg, err := link.EnrollWithBrowser(ctx, dir, targetHub, name, func(url string) {
				fmt.Fprintf(out, i18n.Local("请在浏览器确认接入本机 (%s)：")+"\n  %s\n", name, url)
				if !noBrowser {
					openBrowser(url)
				}
				fmt.Fprintln(out, i18n.Local("正在等待浏览器确认…"))
			})
			if err != nil {
				return err
			}
			fmt.Fprintf(out, i18n.Local("已接入控制台：%s (%s → %s)")+"\n", name, cfg.ID, cfg.Hub)
			return nil
		},
	}
	cmd.Flags().StringVar(&hubURL, "hub", env("STUDIOWIRE_HUB", link.DefaultHub), i18n.Local("Hub 控制台地址"))
	cmd.Flags().StringVar(&name, "name", "", i18n.Local("节点名称（默认主机名）"))
	cmd.Flags().StringVar(&token, "token", "", i18n.Local("一次性接入码，省略时通过浏览器登录确认"))
	cmd.Flags().BoolVar(&localOnly, "local", false, i18n.Local("仅启动本地服务，不连接远程控制台"))
	cmd.Flags().BoolVar(&relink, "relink", false, i18n.Local("重新在浏览器授权并绑定本机"))
	cmd.Flags().BoolVar(&noBrowser, "no-browser", false, i18n.Local("仅打印授权链接，不自动打开浏览器"))
	cmd.Flags().BoolVar(&noService, "no-service", false, i18n.Local("仅完成配置与节点绑定，不安装或重启 launchd 服务"))
	cmd.Flags().Uint16Var(&port, "port", 12307, i18n.Local("本地服务端口"))
	return cmd
}

func codexDesktopStatus(codexHome string) string {
	if desktop.CodexCreateReady(codexHome) {
		return "Codex: " + i18n.Local("桌面端已就绪")
	}
	return "Codex: " + i18n.Local("桌面端已连接（暂不可新建对话）")
}

func codexCommand(home, dir string) *cobra.Command {
	return &cobra.Command{
		Use: "codex", Args: cobra.NoArgs, Short: i18n.Local("启动支持 Steer 的 Codex 桌面端"),
		RunE: func(cmd *cobra.Command, args []string) error {
			codexHome := env("CODEX_HOME", filepath.Join(home, ".codex"))
			const app = "/Applications/ChatGPT.app"
			bin := filepath.Join(app, "Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex")
			if _, err := os.Stat(bin); err != nil {
				return err
			}
			launcher, err := setup.CodexLauncher(dir, resolveSelfBinary(home), bin)
			if err != nil {
				return err
			}
			if desktop.CodexSteerReady(codexHome) {
				fmt.Fprintln(cmd.OutOrStdout(), codexDesktopStatus(codexHome))
				return nil
			}
			if err := exec.CommandContext(cmd.Context(), "/usr/bin/open", "-a", app, "--env", "CODEX_CLI_PATH="+launcher).Run(); err != nil {
				return err
			}
			// The app can briefly launch a bootstrap process before the
			// desktop settles on the long-lived local server.
			consecutive := 0
			for range 60 {
				select {
				case <-cmd.Context().Done():
					return cmd.Context().Err()
				case <-time.After(250 * time.Millisecond):
				}
				if !desktop.CodexSteerReady(codexHome) {
					consecutive = 0
					continue
				}
				consecutive++
				if consecutive >= 8 {
					fmt.Fprintln(cmd.OutOrStdout(), codexDesktopStatus(codexHome))
					return nil
				}
			}
			return errors.New(i18n.Local("尚未连接 Steer，请完全退出 ChatGPT 后执行 studiowire codex"))
		},
	}
}

func statusCommand(home, dir string) *cobra.Command {
	var port uint16
	cmd := &cobra.Command{
		Use:   "status",
		Args:  cobra.NoArgs,
		Short: i18n.Local("查看本地服务、控制台连接和本机 Agent 状态"),
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			out := cmd.OutOrStdout()
			running := setup.CheckDaemon(ctx, dir, port)
			if running {
				fmt.Fprintf(out, i18n.Local("本地服务：运行中 (http://localhost:%d/)")+"\n", port)
			} else {
				fmt.Fprintln(out, i18n.Local("本地服务：未运行（执行 studiowire up 启动）"))
			}
			if cfg, ok := link.LoadConfig(dir); ok {
				fmt.Fprintf(out, i18n.Local("控制台连接：%s (节点 %s)")+"\n", cfg.Hub, cfg.ID)
			} else {
				fmt.Fprintln(out, i18n.Local("控制台连接：未绑定（仅本地模式，执行 studiowire up 接入）"))
			}
			codexHome := env("CODEX_HOME", filepath.Join(home, ".codex"))
			if desktop.CodexSteerReady(codexHome) {
				fmt.Fprintln(out, codexDesktopStatus(codexHome))
			} else if desktop.CodexQueueReady(ctx) {
				fmt.Fprintln(out, "Codex: "+i18n.Local("CLI 已就绪（仅支持排队）"))
			} else {
				fmt.Fprintln(out, "Codex: "+i18n.Local("未检测到"))
			}
			if setup.AntigravityReady(home) {
				fmt.Fprintln(out, "Antigravity: "+i18n.Local("已就绪"))
			} else if _, err := os.Stat(filepath.Join(home, ".gemini", "antigravity")); err == nil {
				fmt.Fprintln(out, "Antigravity: "+i18n.Local("已安装（打开或重启 Antigravity 后接收消息）"))
			} else {
				fmt.Fprintln(out, "Antigravity: "+i18n.Local("未检测到"))
			}
			if setup.DSHReady(ctx, dir) {
				fmt.Fprintln(out, "DSH: "+i18n.Local("已就绪"))
			} else if _, err := os.Stat(filepath.Join(dir, "dsh-plugin", "index.js")); err == nil {
				fmt.Fprintf(out, "DSH: "+i18n.Local("桥接插件已就绪 (%s)")+"\n", filepath.Join(dir, "dsh-plugin"))
			}
			return nil
		},
	}
	cmd.Flags().Uint16Var(&port, "port", 12307, i18n.Local("本地服务端口"))
	return cmd
}

func main() {
	if len(os.Args) == 3 && os.Args[1] == "codex-relay" {
		if err := desktop.CodexRelay(os.Args[2]); err != nil {
			os.Exit(1)
		}
		return
	}
	home, err := os.UserHomeDir()
	if err != nil {
		panic(err)
	}
	if len(os.Args) > 2 && os.Args[1] == "codex-stdio" {
		if err := desktop.CodexStdio(env("CODEX_HOME", filepath.Join(home, ".codex")), os.Args[2], os.Args[3:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if run(home, env("STUDIOWIRE_HOME", filepath.Join(home, ".local/share/studiowire"))) != nil {
		os.Exit(1)
	}
}
