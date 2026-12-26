package desktop

import (
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// Only the opt-in desktop launcher enters this path. Keep the bundled CLI,
// startup flags, working directory and lifecycle owned by the desktop.
// StudioWire's service never starts or stops an app-server.
func CodexStdio(home, bin string, args []string) error {
	// Preserve the original app-server PID and the desktop's native parent
	// relationship, signal handling and exit status. Only the stdio relay
	// runs as a helper. It needs no credentials or desktop environment.
	if desktopServer(args) {
		if err := attachRelay(home); err != nil {
			return err
		}
	}
	return syscall.Exec(bin, append([]string{bin}, args...), os.Environ())
}

func attachRelay(home string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	reader, toServer, err := os.Pipe()
	if err != nil {
		return err
	}
	defer reader.Close()
	defer toServer.Close()
	fromServer, writer, err := os.Pipe()
	if err != nil {
		return err
	}
	defer fromServer.Close()
	defer writer.Close()
	cmd := exec.Command(self, "codex-relay", home)
	cmd.Env = []string{}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.ExtraFiles = []*os.File{toServer, fromServer}
	if err := cmd.Start(); err != nil {
		return err
	}
	if err := syscall.Dup2(int(reader.Fd()), 0); err != nil {
		return err
	}
	return syscall.Dup2(int(writer.Fd()), 1)
}

func CodexRelay(home string) error {
	in := os.NewFile(3, "to-codex")
	out := os.NewFile(4, "from-codex")
	if in == nil || out == nil {
		return errors.New("missing Codex pipes")
	}
	defer out.Close()
	b := newCodexBridge(in)
	ln, err := listenSteer(home)
	if err == nil {
		defer ln.Close()
		go b.serve(ln)
	} else {
		fmt.Fprintln(os.Stderr, "StudioWire: using ordinary Codex delivery:", err)
	}
	go func() {
		_ = pump(os.Stdin, b.forwardDesktop)
		_ = in.Close()
	}()
	return pump(out, func(line []byte) error {
		if b.consume(line) {
			return nil
		}
		_, err := os.Stdout.Write(line)
		return err
	})
}

func desktopServer(args []string) bool {
	for len(args) >= 2 && (args[0] == "-c" || args[0] == "--config") {
		args = args[2:]
	}
	if len(args) == 0 || args[0] != "app-server" {
		return false
	}
	if len(args) > 1 && len(args[1]) > 0 && args[1][0] != '-' {
		return false
	}
	for i, arg := range args {
		if arg == "--listen" && (i+1 == len(args) || args[i+1] != "stdio://") {
			return false
		}
		if strings.HasPrefix(arg, "--listen=") && arg != "--listen=stdio://" {
			return false
		}
	}
	return true
}

func CodexSteerReady(home string) bool {
	path := steerSocket(home)
	if !privateDir(filepath.Dir(path)) {
		return false
	}
	conn, err := net.DialTimeout("unix", path, 250*time.Millisecond)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}
