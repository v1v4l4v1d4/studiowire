// Package setup configures local desktop agents and the macOS launchd service
// directly from the single StudioWire binary, requiring no external scripts,
// Python, or Git checkout.
package setup

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type AntigravityStatus struct {
	Installed bool
	Changed   bool
	Ready     bool
}

type DSHStatus struct {
	PluginDir string
	Installed bool
	Ready     bool
}

type ServiceOptions struct {
	Home    string
	DataDir string
	BinPath string
	Port    uint16
}

func writeAtomic(path string, data []byte, perm os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".sw-*")
	if err != nil {
		return err
	}
	name := f.Name()
	defer os.Remove(name)
	if err := f.Chmod(perm); err != nil {
		_ = f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(name, path)
}

func backupFile(path string, expected []byte) error {
	current, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if !bytes.Equal(current, expected) {
		return errors.New("配置文件已被其他程序修改，请重新运行")
	}
	bak := fmt.Sprintf("%s.studiowire-%d.bak", path, time.Now().UnixNano())
	return writeAtomic(bak, expected, 0600)
}

func encodeJSON(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func isAntigravityPresent(home string) bool {
	if _, err := os.Stat(filepath.Join(home, ".gemini", "antigravity")); err == nil {
		return true
	}
	if _, err := os.Stat(filepath.Join(home, "Applications", "Antigravity.app")); err == nil {
		return true
	}
	if realHome, err := os.UserHomeDir(); err == nil && filepath.Clean(realHome) == filepath.Clean(home) {
		if _, err := os.Stat("/Applications/Antigravity.app"); err == nil {
			return true
		}
	}
	return false
}

func AntigravityReady(home string) bool {
	alive := filepath.Join(home, ".gemini", "antigravity", "sidecar_data", "studiowire", "data", "alive")
	info, err := os.Stat(alive)
	return err == nil && time.Since(info.ModTime()) < 6*time.Second
}

// ConfigureAntigravity installs or updates the StudioWire Sidecar and MCP entry
// for Antigravity if Antigravity is present on this machine.
func ConfigureAntigravity(home, binPath string, inboxScript []byte) (AntigravityStatus, error) {
	if !isAntigravityPresent(home) {
		return AntigravityStatus{}, nil
	}
	status := AntigravityStatus{Installed: true}
	root := filepath.Join(home, ".gemini", "config")
	settingsPath := filepath.Join(root, "config.json")
	serversPath := filepath.Join(root, "mcp_config.json")
	sideDir := filepath.Join(root, "sidecars", "studiowire")
	manifestPath := filepath.Join(sideDir, "sidecar.json")
	workerPath := filepath.Join(sideDir, "inbox.sh")

	settingsOrig := []byte("{}")
	settingsExists := false
	if raw, err := os.ReadFile(settingsPath); err == nil {
		settingsOrig = raw
		settingsExists = true
	} else if !os.IsNotExist(err) {
		return status, err
	}
	var config map[string]any
	if err := json.Unmarshal(settingsOrig, &config); err != nil || config == nil {
		return status, errors.New("无法解析 Antigravity config.json")
	}

	mcpOrig := []byte("{}")
	mcpExists := false
	if raw, err := os.ReadFile(serversPath); err == nil {
		mcpOrig = raw
		mcpExists = true
	} else if !os.IsNotExist(err) {
		return status, err
	}
	var mcpRoot map[string]any
	if err := json.Unmarshal(mcpOrig, &mcpRoot); err != nil || mcpRoot == nil {
		return status, errors.New("无法解析 Antigravity mcp_config.json")
	}
	mcpServers, _ := mcpRoot["mcpServers"].(map[string]any)
	if mcpServers == nil {
		mcpServers = map[string]any{}
		mcpRoot["mcpServers"] = mcpServers
	}
	var existingServer map[string]any
	if rawSrv, ok := mcpServers["studiowire"]; ok {
		existingServer, _ = rawSrv.(map[string]any)
		if existingServer == nil {
			return status, errors.New("已存在不同的 studiowire MCP 配置，未覆盖")
		}
		cmdStr, _ := existingServer["command"].(string)
		rawArgs, _ := existingServer["args"].([]any)
		validArgs := len(rawArgs) == 1 && rawArgs[0] == "mcp"
		validCmd := cmdStr == binPath || filepath.Base(cmdStr) == "studiowire"
		if !validArgs || !validCmd {
			return status, errors.New("已存在不同的 studiowire MCP 配置，未覆盖")
		}
	}

	wantSpec := map[string]any{
		"command":        "/bin/sh",
		"args":           []string{"inbox.sh"},
		"restart_policy": "on-failure",
		"display_name":   "StudioWire",
		"description":    "Forward StudioWire messages to Antigravity",
	}
	if rawManifest, err := os.ReadFile(manifestPath); err == nil {
		var got struct {
			Command       string   `json:"command"`
			Args          []string `json:"args"`
			RestartPolicy string   `json:"restart_policy"`
			DisplayName   string   `json:"display_name"`
			Description   string   `json:"description"`
		}
		if json.Unmarshal(rawManifest, &got) != nil ||
			got.Command != "/bin/sh" ||
			len(got.Args) != 1 || got.Args[0] != "inbox.sh" ||
			got.RestartPolicy != "on-failure" ||
			got.DisplayName != "StudioWire" {
			return status, errors.New("已存在不同的 studiowire Sidecar 配置，未覆盖")
		}
	} else if !os.IsNotExist(err) {
		return status, err
	}

	if err := os.MkdirAll(sideDir, 0700); err != nil {
		return status, err
	}
	if curWorker, err := os.ReadFile(workerPath); err != nil || !bytes.Equal(curWorker, inboxScript) {
		if err == nil {
			if err := backupFile(workerPath, curWorker); err != nil {
				return status, err
			}
		}
		if err := writeAtomic(workerPath, inboxScript, 0700); err != nil {
			return status, err
		}
		status.Changed = true
	}
	if _, err := os.Stat(manifestPath); os.IsNotExist(err) {
		specBytes, err := encodeJSON(wantSpec)
		if err != nil {
			return status, err
		}
		if err := writeAtomic(manifestPath, specBytes, 0600); err != nil {
			return status, err
		}
		status.Changed = true
	}

	sidecars, _ := config["sidecars"].(map[string]any)
	if sidecars == nil {
		sidecars = map[string]any{}
		config["sidecars"] = sidecars
	}
	swSidecar, _ := sidecars["studiowire"].(map[string]any)
	if swSidecar == nil {
		swSidecar = map[string]any{}
		sidecars["studiowire"] = swSidecar
	}
	if enabled, _ := swSidecar["enabled"].(bool); !enabled {
		swSidecar["enabled"] = true
		if settingsExists {
			if err := backupFile(settingsPath, settingsOrig); err != nil {
				return status, err
			}
		}
		encoded, err := encodeJSON(config)
		if err != nil {
			return status, err
		}
		if err := writeAtomic(settingsPath, encoded, 0600); err != nil {
			return status, err
		}
		status.Changed = true
	}

	disabled, _ := existingServer["disabled"].(bool)
	curCmd, _ := existingServer["command"].(string)
	if existingServer == nil || disabled || curCmd != binPath {
		if mcpExists {
			if err := backupFile(serversPath, mcpOrig); err != nil {
				return status, err
			}
		}
		usedAgy := false
		if agyBin, err := exec.LookPath("agy"); err == nil && existingServer == nil {
			cmd := exec.Command(agyBin, "mcp", "add", "studiowire", binPath, "mcp")
			cmd.Env = append(os.Environ(), "HOME="+home)
			if cmd.Run() == nil {
				usedAgy = true
			}
		}
		if !usedAgy {
			mcpServers["studiowire"] = map[string]any{
				"command": binPath,
				"args":    []string{"mcp"},
			}
			encoded, err := encodeJSON(mcpRoot)
			if err != nil {
				return status, err
			}
			if err := writeAtomic(serversPath, encoded, 0600); err != nil {
				return status, err
			}
		}
		status.Changed = true
	}

	status.Ready = AntigravityReady(home)
	return status, nil
}

// DSHReady probes the local DSH bridge Unix socket.
func DSHReady(ctx context.Context, dataDir string) bool {
	sock := os.Getenv("STUDIOWIRE_DSH_SOCKET")
	if sock == "" {
		sock = filepath.Join(dataDir, "dsh.sock")
	}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", sock)
		},
	}
	defer transport.CloseIdleConnections()
	reqCtx, cancel := context.WithTimeout(ctx, 800*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, "GET", "http://studiowire/health", nil)
	if err != nil {
		return false
	}
	res, err := (&http.Client{Transport: transport}).Do(req)
	if err != nil {
		return false
	}
	_ = res.Body.Close()
	return res.StatusCode == http.StatusOK
}

func isDSHPresent(home string, ready bool) bool {
	if ready {
		return true
	}
	candidates := []string{
		filepath.Join(home, "Library", "Application Support", "DeepSeek Harness"),
		filepath.Join(home, ".dsh"),
		filepath.Join(home, "Applications", "DeepSeek Harness.app"),
	}
	if realHome, err := os.UserHomeDir(); err == nil && filepath.Clean(realHome) == filepath.Clean(home) {
		candidates = append(candidates, "/Applications/DeepSeek Harness.app")
	}
	for _, p := range candidates {
		if _, err := os.Stat(p); err == nil {
			return true
		}
	}
	return false
}

// StageDSHPlugin extracts the embedded DSH bridge plugin files to <dataDir>/dsh-plugin.
func StageDSHPlugin(ctx context.Context, home, dataDir string, pluginFS fs.FS) (DSHStatus, error) {
	sub, err := fs.Sub(pluginFS, "dsh-plugin")
	if err != nil {
		return DSHStatus{}, err
	}
	destRoot := filepath.Join(dataDir, "dsh-plugin")
	err = fs.WalkDir(sub, ".", func(rel string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		target := filepath.Join(destRoot, filepath.FromSlash(rel))
		if d.IsDir() {
			return os.MkdirAll(target, 0700)
		}
		raw, err := fs.ReadFile(sub, rel)
		if err != nil {
			return err
		}
		if cur, err := os.ReadFile(target); err == nil && bytes.Equal(cur, raw) {
			return nil
		}
		return writeAtomic(target, raw, 0600)
	})
	if err != nil {
		return DSHStatus{}, err
	}
	ready := DSHReady(ctx, dataDir)
	return DSHStatus{
		PluginDir: destRoot,
		Installed: isDSHPresent(home, ready),
		Ready:     ready,
	}, nil
}

// CheckDaemon returns true when the local StudioWire Unix socket and loopback HTTP API are live.
func CheckDaemon(ctx context.Context, dataDir string, port uint16) bool {
	if _, err := os.Stat(filepath.Join(dataDir, "agent.sock")); err != nil {
		return false
	}
	reqCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	url := fmt.Sprintf("http://127.0.0.1:%d/api/rooms", port)
	req, err := http.NewRequestWithContext(reqCtx, "GET", url, nil)
	if err != nil {
		return false
	}
	req.Host = fmt.Sprintf("localhost:%d", port)
	req.Header.Set("X-StudioWire", "1")
	if rawKey, err := os.ReadFile(filepath.Join(dataDir, "access-key")); err == nil {
		if k := strings.TrimSpace(string(rawKey)); k != "" {
			req.Header.Set("Authorization", "Bearer "+k)
		}
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	_ = res.Body.Close()
	return res.StatusCode == http.StatusOK
}

func buildLaunchdPATH(home, binPath string) string {
	seen := map[string]bool{}
	var parts []string
	add := func(dir string) {
		dir = strings.TrimSpace(dir)
		if dir == "" || seen[dir] {
			return
		}
		seen[dir] = true
		parts = append(parts, dir)
	}
	if binPath != "" {
		add(filepath.Dir(binPath))
	}
	if codexBin, err := exec.LookPath("codex"); err == nil {
		add(filepath.Dir(codexBin))
	}
	add(filepath.Join(home, ".local", "bin"))
	add("/opt/homebrew/bin")
	add("/usr/local/bin")
	for _, entry := range filepath.SplitList(os.Getenv("PATH")) {
		add(entry)
	}
	add("/usr/bin")
	add("/bin")
	add("/usr/sbin")
	add("/sbin")
	return strings.Join(parts, ":")
}

func xmlEscape(s string) string {
	var buf bytes.Buffer
	_ = xml.EscapeText(&buf, []byte(s))
	return buf.String()
}

// BuildLaunchdPlist renders the com.studiowire.local launchd plist XML.
func BuildLaunchdPlist(opts ServiceOptions) []byte {
	port := opts.Port
	if port == 0 {
		port = 12307
	}
	args := []string{opts.BinPath, "serve"}
	if port != 12307 {
		args = append(args, "--port", strconv.Itoa(int(port)))
	}
	var argXML strings.Builder
	for _, a := range args {
		argXML.WriteString("    <string>" + xmlEscape(a) + "</string>\n")
	}
	extraEnv := ""
	defaultData := filepath.Join(opts.Home, ".local", "share", "studiowire")
	if filepath.Clean(opts.DataDir) != filepath.Clean(defaultData) {
		extraEnv = "    <key>STUDIOWIRE_HOME</key>\n    <string>" + xmlEscape(opts.DataDir) + "</string>\n"
	}
	pathVal := buildLaunchdPATH(opts.Home, opts.BinPath)
	plist := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.studiowire.local</string>
  <key>ProgramArguments</key>
  <array>
` + argXML.String() + `  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>` + xmlEscape(opts.Home) + `</string>
    <key>PATH</key>
    <string>` + xmlEscape(pathVal) + `</string>
` + extraEnv + `  </dict>
  <key>StandardOutPath</key>
  <string>` + xmlEscape(filepath.Join(opts.DataDir, "service.log")) + `</string>
  <key>StandardErrorPath</key>
  <string>` + xmlEscape(filepath.Join(opts.DataDir, "service.err")) + `</string>
  <key>Umask</key>
  <integer>63</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
</dict>
</plist>
`
	return []byte(plist)
}

func parseLaunchctlPID(output string) int {
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 3 && fields[0] == "pid" && fields[1] == "=" {
			if pid, err := strconv.Atoi(fields[2]); err == nil && pid > 0 {
				return pid
			}
		}
	}
	return 0
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}

// EnsureService installs/updates the macOS launchd user agent and waits until
// the local StudioWire daemon is healthy.
func EnsureService(ctx context.Context, opts ServiceOptions) error {
	if runtime.GOOS != "darwin" {
		return errors.New("自动安装后台服务目前仅支持 macOS launchd，请直接运行 studiowire serve")
	}
	if opts.Port == 0 {
		opts.Port = 12307
	}
	if err := os.MkdirAll(opts.DataDir, 0700); err != nil {
		return err
	}
	_ = os.Chmod(opts.DataDir, 0700)
	agentsDir := filepath.Join(opts.Home, "Library", "LaunchAgents")
	if err := os.MkdirAll(agentsDir, 0700); err != nil {
		return err
	}
	const label = "com.studiowire.local"
	plistPath := filepath.Join(agentsDir, label+".plist")
	if err := writeAtomic(plistPath, BuildLaunchdPlist(opts), 0600); err != nil {
		return err
	}

	domain := fmt.Sprintf("gui/%d", os.Getuid())
	job := domain + "/" + label
	loaded := func() (bool, int) {
		out, err := exec.CommandContext(ctx, "launchctl", "print", job).CombinedOutput()
		if err != nil {
			return false, 0
		}
		return true, parseLaunchctlPID(string(out))
	}

	if ok, oldPID := loaded(); ok {
		_ = exec.CommandContext(ctx, "launchctl", "bootout", job).Run()
		deadline := time.Now().Add(8 * time.Second)
		for time.Now().Before(deadline) {
			stillLoaded, _ := loaded()
			if !stillLoaded && !processAlive(oldPID) {
				break
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(250 * time.Millisecond):
			}
		}
		if stillLoaded, _ := loaded(); stillLoaded || processAlive(oldPID) {
			return errors.New("原进程仍在退出，请查看服务日志")
		}
	}

	if out, err := exec.CommandContext(ctx, "launchctl", "bootstrap", domain, plistPath).CombinedOutput(); err != nil {
		return fmt.Errorf("launchctl bootstrap: %s", strings.TrimSpace(string(out)))
	}
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if ok, _ := loaded(); ok && CheckDaemon(ctx, opts.DataDir, opts.Port) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
	return fmt.Errorf("启动失败，请检查 %s", filepath.Join(opts.DataDir, "service.err"))
}
