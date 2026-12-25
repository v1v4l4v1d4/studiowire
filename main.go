package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/google/uuid"
	"github.com/spf13/cobra"
	"github.com/v1v4l4v1d4/studiowire/internal/agent"
	"github.com/v1v4l4v1d4/studiowire/internal/console"
	"github.com/v1v4l4v1d4/studiowire/internal/desktop"
	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
	"github.com/v1v4l4v1d4/studiowire/internal/link"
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
		bin, err := exec.LookPath("codex")
		if err != nil {
			return err
		}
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
	send := &cobra.Command{Use: i18n.Local("send [--to user|antigravity|dsh] [--id key] -- '正文'"), Short: i18n.Local("通过 --to user 回复 StudioWire 网页用户，默认发给工作室里其他 Agent"), Args: cobra.ExactArgs(1)}
	to := send.Flags().String("to", "", i18n.Local("收件人：user 对应网页用户 [User]；其他 Agent 填 antigravity、dsh 等 ID；省略时发给所有其他 Agent"))
	key := send.Flags().String("id", "", i18n.Local("同一消息重试时复用的请求 ID"))
	send.RunE = func(cmd *cobra.Command, args []string) error {
		if *key == "" {
			*key = uuid.NewString()
		}
		out, err := client.CLI(cmd.Context(), "send", agent.Request{To: *to, Key: *key, Message: args[0]})
		fmt.Print(out)
		return err
	}
	root.AddCommand(serve, peers, send, link.NodeCommand(dir), &cobra.Command{Use: "mcp", Short: i18n.Local("启动 Antigravity stdio MCP"), Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, args []string) error { return client.MCP(cmd.Context()) }})
	return root.Execute()
}

func main() {
	home, err := os.UserHomeDir()
	if err != nil {
		panic(err)
	}
	if run(home, env("STUDIOWIRE_HOME", filepath.Join(home, ".local/share/studiowire"))) != nil {
		os.Exit(1)
	}
}
