package setup

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// Keep the override scoped to this launch. Do not patch the signed app or
// replace the user's CLI. The launcher can still start Codex after uninstall.
func CodexLauncher(dir, studio, bin string) (string, error) {
	if !filepath.IsAbs(studio) || !filepath.IsAbs(bin) {
		return "", errors.New("expected absolute executable paths")
	}
	quote := func(path string) string { return "'" + strings.ReplaceAll(path, "'", "'\\''") + "'" }
	path := filepath.Join(dir, "codex-launch")
	script := "#!/bin/sh\n" +
		"studio=" + quote(studio) + "\n" +
		"bin=" + quote(bin) + "\n" +
		"unset CODEX_CLI_PATH\n" +
		"export CODEX_APP_RUNTIME_CLI_PATH=\"$bin\"\n" +
		"if [ -x \"$studio\" ] && [ \"${CODEX_INTERNAL_ORIGINATOR_OVERRIDE:-}\" = 'Codex Desktop' ]; then\n" +
		"  exec \"$studio\" codex-stdio \"$bin\" \"$@\"\nfi\n" +
		"exec \"$bin\" \"$@\"\n"
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return "", errors.New("private StudioWire directory required")
	}
	return path, writeAtomic(path, []byte(script), 0700)
}
