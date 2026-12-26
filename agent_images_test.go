package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/v1v4l4v1d4/studiowire/internal/agent"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func TestAgentImageCLIAndMCP(t *testing.T) {
	s, _ := fixture(t)
	room, err := s.Create("images", "c1", "a1")
	if err != nil {
		t.Fatal(err)
	}
	dir, err := os.MkdirTemp("/tmp", "sw-img-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	pngPath := filepath.Join(dir, "shot.png")
	png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	if err := os.WriteFile(pngPath, png, 0600); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("unix", filepath.Join(dir, "agent.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go agent.Serve(ln, s)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	cmd := func(src string, args ...string) *exec.Cmd {
		p := exec.CommandContext(ctx, os.Args[0], args...)
		p.Env = []string{"HOME=" + dir, "STUDIOWIRE_HOME=" + dir, "CODEX_THREAD_ID=" + src, "SW_HELPER=cli"}
		return p
	}
	out, err := cmd("c1", "send", "--to", "user", "--id", "cli-image", "--image", pngPath, "--", "CLI screenshot").CombinedOutput()
	if err != nil {
		t.Fatalf("CLI --image: %v %s", err, out)
	}
	var cliMsg studio.Message
	if err := json.Unmarshal(out, &cliMsg); err != nil || cliMsg.From != studio.Codex || cliMsg.To != studio.User || len(cliMsg.Images) != 1 || cliMsg.Images[0].Name != "shot.png" {
		t.Fatalf("CLI image message: %+v %v %s", cliMsg, err, out)
	}
	// Repeatable --image accepts more than one path.
	out, err = cmd("c1", "send", "--to", "user", "--id", "cli-two-images", "--image", pngPath, "--image", pngPath, "two images").CombinedOutput()
	if err != nil {
		t.Fatalf("CLI two --image flags: %v %s", err, out)
	}
	var twoMsg studio.Message
	if err := json.Unmarshal(out, &twoMsg); err != nil || len(twoMsg.Images) != 2 {
		t.Fatalf("CLI two images: %+v %v %s", twoMsg, err, out)
	}

	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1.0"}, nil)
	sess, err := client.Connect(ctx, &mcp.CommandTransport{Command: cmd("c1", "mcp")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer sess.Close()
	tool := func(name string, args map[string]any) *mcp.CallToolResult {
		t.Helper()
		result, err := sess.CallTool(ctx, &mcp.CallToolParams{Name: name, Meta: mcp.Meta{"antigravity.google/conversation_id": "a1", "antigravity.google/root_conversation_id": "a1"}, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		if result.IsError {
			t.Fatalf("%s failed: %+v", name, result.Content)
		}
		return result
	}
	text := tool("studio_send", map[string]any{"to": "user", "request_id": "mcp-image", "message": "MCP screenshot", "images": []string{pngPath}}).Content[0].(*mcp.TextContent).Text
	var mcpMsg studio.Message
	if err := json.Unmarshal([]byte(text), &mcpMsg); err != nil || mcpMsg.From != studio.Agy || len(mcpMsg.Images) != 1 || mcpMsg.Images[0].Name != "shot.png" {
		t.Fatalf("MCP image message: %+v %v %s", mcpMsg, err, text)
	}
	history, err := s.History(room.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	found := 0
	for _, m := range history {
		if m.From == studio.User {
			t.Fatalf("traveling image message lost agent sender: %+v", m)
		}
		if m.From == studio.Codex && m.Body == "CLI screenshot" && len(m.Images) == 1 {
			found++
		}
		if m.From == studio.Agy && m.Body == "MCP screenshot" && len(m.Images) == 1 {
			found++
		}
	}
	if found != 2 {
		t.Fatalf("persistent image messages not found: %d history=%+v", found, history)
	}
}
