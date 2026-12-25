package setup

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestConfigureAntigravityAndStageDSH(t *testing.T) {
	home := t.TempDir()
	dataDir := filepath.Join(home, ".local", "share", "studiowire")
	binPath := filepath.Join(home, ".local", "bin", "studiowire")

	// 1) When Antigravity is absent on the machine, ConfigureAntigravity succeeds as a no-op.
	st, err := ConfigureAntigravity(home, binPath, []byte("#!/bin/sh\necho ok\n"))
	if err != nil || st.Installed || st.Changed {
		t.Fatalf("expected absent Antigravity no-op, got %+v err=%v", st, err)
	}

	// 2) Simulate an Antigravity installation with pre-existing config keys to preserve.
	if err := os.MkdirAll(filepath.Join(home, ".gemini", "antigravity", "bin"), 0700); err != nil {
		t.Fatal(err)
	}
	cfgDir := filepath.Join(home, ".gemini", "config")
	if err := os.MkdirAll(cfgDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cfgDir, "config.json"), []byte(`{"theme":"light","sidecars":{"other":{"enabled":true}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cfgDir, "mcp_config.json"), []byte(`{"mcpServers":{"existing":{"command":"foo","args":["bar"]}}}`), 0600); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", "/usr/bin:/bin")
	st, err = ConfigureAntigravity(home, binPath, []byte("#!/bin/sh\necho v1\n"))
	if err != nil || !st.Installed || !st.Changed || st.Ready {
		t.Fatalf("first configure failed: %+v err=%v", st, err)
	}

	// Idempotent second run produces Changed=false.
	st2, err := ConfigureAntigravity(home, binPath, []byte("#!/bin/sh\necho v1\n"))
	if err != nil || !st2.Installed || st2.Changed {
		t.Fatalf("second configure should be idempotent: %+v err=%v", st2, err)
	}

	// Verify existing keys in config.json and mcp_config.json were preserved.
	var cfg map[string]any
	rawCfg, err := os.ReadFile(filepath.Join(cfgDir, "config.json"))
	if err != nil || json.Unmarshal(rawCfg, &cfg) != nil || cfg["theme"] != "light" {
		t.Fatalf("config.json corrupted: %s %v", rawCfg, err)
	}
	sidecars := cfg["sidecars"].(map[string]any)
	if !sidecars["other"].(map[string]any)["enabled"].(bool) || !sidecars["studiowire"].(map[string]any)["enabled"].(bool) {
		t.Fatalf("sidecars map corrupted: %+v", sidecars)
	}

	var mcpCfg struct {
		Servers map[string]struct {
			Command string   `json:"command"`
			Args    []string `json:"args"`
		} `json:"mcpServers"`
	}
	rawMCP, err := os.ReadFile(filepath.Join(cfgDir, "mcp_config.json"))
	if err != nil || json.Unmarshal(rawMCP, &mcpCfg) != nil {
		t.Fatalf("mcp_config.json invalid: %s %v", rawMCP, err)
	}
	if mcpCfg.Servers["existing"].Command != "foo" || mcpCfg.Servers["studiowire"].Command != binPath {
		t.Fatalf("mcp_config.json unexpected: %+v", mcpCfg)
	}

	// Updating studio binary path updates mcp_config.json cleanly; unrelated custom MCP entry is protected.
	newBin := "/opt/studiowire/bin/studiowire"
	st3, err := ConfigureAntigravity(home, newBin, []byte("#!/bin/sh\necho v2\n"))
	if err != nil || !st3.Changed {
		t.Fatalf("expected binary path update to succeed: %+v %v", st3, err)
	}
	if err := os.WriteFile(filepath.Join(cfgDir, "mcp_config.json"), []byte(`{"mcpServers":{"studiowire":{"command":"/custom/tool","args":["other"]}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := ConfigureAntigravity(home, newBin, []byte("#!/bin/sh\necho v2\n")); err == nil {
		t.Fatal("expected custom non-studiowire MCP entry to be protected")
	}

	// 3) StageDSHPlugin extracts embedded plugin tree cleanly.
	fsys := fstest.MapFS{
		"dsh-plugin/index.js":        {Data: []byte("export const name = 'studiowire-bridge'\n")},
		"dsh-plugin/package.json":    {Data: []byte(`{"name":"@studiowire/dsh-bridge"}`)},
		"dsh-plugin/locale/zh.json":  {Data: []byte(`{"ok":"好"}`)},
	}
	dsh, err := StageDSHPlugin(context.Background(), home, dataDir, fsys)
	if err != nil || dsh.PluginDir != filepath.Join(dataDir, "dsh-plugin") {
		t.Fatalf("StageDSHPlugin failed: %+v %v", dsh, err)
	}
	if raw, err := os.ReadFile(filepath.Join(dsh.PluginDir, "locale", "zh.json")); err != nil || string(raw) != `{"ok":"好"}` {
		t.Fatalf("staged locale file mismatch: %s %v", raw, err)
	}

	// 4) BuildLaunchdPlist renders valid XML containing binary, custom port and STUDIOWIRE_HOME.
	plist := string(BuildLaunchdPlist(ServiceOptions{
		Home:    home,
		DataDir: filepath.Join(home, "custom-dir"),
		BinPath: binPath,
		Port:    22307,
	}))
	for _, want := range []string{"com.studiowire.local", binPath, "<string>22307</string>", "STUDIOWIRE_HOME"} {
		if !strings.Contains(plist, want) {
			t.Fatalf("plist missing %q:\n%s", want, plist)
		}
	}
}
