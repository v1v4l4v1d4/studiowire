package setup

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

const (
	localIdentity  = "StudioWire Local Code Signing"
	nodeIdentifier = "dev.sophist.studiowire"
	securityTool   = "/usr/bin/security"
	codesignTool   = "/usr/bin/codesign"
)

// find-identity may list a trusted certificate twice. A local self-signed
// leaf works without installing a trust root, so do not restrict it to -v.
var identityLine = regexp.MustCompile(`(?m)^\s*\d+\)\s+([0-9A-Fa-f]{40}) "([^"]+)"([^\n]*)`)

func selectIdentity(list, requested string) (string, error) {
	var selected string
	for _, m := range identityLine.FindAllStringSubmatch(list, -1) {
		hash, name, status := strings.ToUpper(m[1]), m[2], strings.TrimSpace(m[3])
		if requested != name && !strings.EqualFold(requested, hash) {
			continue
		}
		if status != "" && !(name == localIdentity && status == "(CSSMERR_TP_NOT_TRUSTED)") {
			return "", fmt.Errorf("code signing identity %q: %s", name, status)
		}
		if selected != "" && selected != hash {
			return "", fmt.Errorf("multiple code signing identities named %q: specify STUDIOWIRE_CODESIGN_IDENTITY by fingerprint", name)
		}
		selected = hash
	}
	return selected, nil
}

// Only an explicit install --init-signing may add a key. Keep the PEM in
// memory, import a non-exportable key and allow just codesign to use it.
func createLocalIdentity(ctx context.Context) error {
	kc, err := exec.CommandContext(ctx, securityTool, "login-keychain").Output()
	if err != nil {
		return fmt.Errorf("locate login keychain: %w", err)
	}
	login := strings.Trim(strings.TrimSpace(string(kc)), `"`)
	if !filepath.IsAbs(login) {
		return errors.New("no login keychain available")
	}
	pem, err := exec.CommandContext(ctx, "/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:3072",
		"-nodes", "-sha256", "-days", "3650", "-subj", "/CN="+localIdentity,
		"-addext", "basicConstraints=critical,CA:FALSE", "-addext", "keyUsage=critical,digitalSignature",
		"-addext", "extendedKeyUsage=critical,codeSigning", "-keyout", "/dev/stdout").Output()
	defer clear(pem)
	if err != nil {
		return fmt.Errorf("create local code signing certificate: %w", err)
	}
	importKey := exec.CommandContext(ctx, securityTool, "import", "/dev/stdin", "-f", "pemseq",
		"-x", "-T", codesignTool, "-k", login)
	importKey.Stdin = bytes.NewReader(pem)
	if out, err := importKey.CombinedOutput(); err != nil {
		return fmt.Errorf("import local signing identity: %w: %s", err, bytes.TrimSpace(out))
	}
	return nil
}

func signingIdentity(ctx context.Context, initialize bool) (string, error) {
	requested := strings.TrimSpace(os.Getenv("STUDIOWIRE_CODESIGN_IDENTITY"))
	explicit := requested != ""
	if !explicit {
		requested = localIdentity
	}
	lookup := func() (string, error) {
		out, err := exec.CommandContext(ctx, securityTool, "find-identity", "-p", "codesigning").Output()
		if err != nil {
			return "", fmt.Errorf("check macOS signing identities: %w", err)
		}
		return selectIdentity(string(out), requested)
	}
	hash, err := lookup()
	if err != nil || hash != "" {
		return hash, err
	}
	if explicit {
		return "", fmt.Errorf("code signing identity %q unavailable", requested)
	}
	// Never silently replace a certificate whose private key is absent.
	certs, err := exec.CommandContext(ctx, securityTool, "find-certificate", "-a", "-c", localIdentity).Output()
	if err != nil {
		return "", fmt.Errorf("check local certificate: %w", err)
	}
	if len(bytes.TrimSpace(certs)) > 0 {
		return "", errors.New("StudioWire certificate exists but its signing key is unavailable")
	}
	if !initialize {
		return "", nil
	}
	if err := createLocalIdentity(ctx); err != nil {
		return "", err
	}
	hash, err = lookup()
	if err == nil && hash == "" {
		err = errors.New("new StudioWire signing identity not found in the user keychain")
	}
	return hash, err
}

func requirement(ctx context.Context, path string) string {
	out, _ := exec.CommandContext(ctx, codesignTool, "-d", "-r-", path).CombinedOutput()
	_, dr, _ := strings.Cut(string(out), "designated => ")
	return strings.TrimSpace(dr)
}

func stableNodeRequirement(dr string) bool {
	return strings.Contains(dr, `identifier "`+nodeIdentifier+`"`) && !strings.Contains(dr, "cdhash") &&
		(strings.Contains(dr, "certificate ") || strings.Contains(dr, "anchor "))
}

func verifySignature(ctx context.Context, path, hash string) error {
	req := fmt.Sprintf(`=identifier "%s" and certificate leaf = H"%s"`, nodeIdentifier, hash)
	if out, err := exec.CommandContext(ctx, codesignTool, "--verify", "--strict", "-R", req, path).CombinedOutput(); err != nil {
		return fmt.Errorf("verify StudioWire signature: %w: %s", err, bytes.TrimSpace(out))
	}
	if !stableNodeRequirement(requirement(ctx, path)) {
		return errors.New("expected a stable StudioWire designated requirement")
	}
	return nil
}

// InstallNode signs a private staged copy, never the running executable or
// the original distribution build. up also calls this for an in-place upgrade.
func InstallNode(ctx context.Context, source, target string, initialize bool) error {
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	if runtime.GOOS != "darwin" {
		return installUnsigned(source, target)
	}
	hash, err := signingIdentity(ctx, initialize)
	if err != nil {
		return err
	}
	if hash == "" {
		if source != target && stableNodeRequirement(requirement(ctx, target)) {
			return errors.New("existing StudioWire installation is signed: restore its signing identity before updating")
		}
		return installUnsigned(source, target)
	}
	if source == target && verifySignature(ctx, source, hash) == nil {
		return nil
	}
	return stageNode(source, target, func(path string) error {
		if source != target && verifySignature(ctx, path, hash) == nil {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		cmd := exec.CommandContext(ctx, codesignTool, "--force", "--timestamp=none", "-i", nodeIdentifier, "-s", hash, path)
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("sign StudioWire: %w: %s", err, bytes.TrimSpace(out))
		}
		return verifySignature(ctx, path, hash)
	})
}

func installUnsigned(source, target string) error {
	if source == target {
		return nil
	}
	return stageNode(source, target, func(string) error { return nil })
}

func stageNode(source, target string, prepare func(string) error) error {
	src, err := os.Open(source)
	if err != nil {
		return err
	}
	defer src.Close()
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".studiowire-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	_, err = io.Copy(tmp, src)
	if closeErr := tmp.Close(); err != nil {
		return err
	} else if closeErr != nil {
		return closeErr
	}
	if err := os.Chmod(name, 0755); err != nil {
		return err
	}
	if err := prepare(name); err != nil {
		return err
	}
	return os.Rename(name, target)
}
