package setup

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestSigningIdentitySelection(t *testing.T) {
	const hash = "0123456789ABCDEF0123456789ABCDEF01234567"
	const other = "9876543210ABCDEF9876543210ABCDEF98765432"
	const local = "  1) " + hash + " \"StudioWire Local Code Signing\""
	const apple = "  2) " + other + " \"Developer ID Application: Example (TEAM)\""
	const selfSigned = local + " (CSSMERR_TP_NOT_TRUSTED)"
	for _, tc := range []struct {
		name, list, requested, want string
		fail                        bool
	}{
		{"no certificate", "  0 valid identities found", localIdentity, "", false},
		{"no automatic use of other accounts", apple, localIdentity, "", false},
		{"dedicated local leaf", apple + "\n" + selfSigned, localIdentity, hash, false},
		{"duplicate in valid section", local + "\n" + local, localIdentity, hash, false},
		{"explicit name", apple, "Developer ID Application: Example (TEAM)", other, false},
		{"explicit fingerprint", apple, strings.ToLower(other), other, false},
		{"expired", local + " (CSSMERR_TP_CERT_EXPIRED)", localIdentity, "", true},
		{"untrusted external identity", apple + " (CSSMERR_TP_NOT_TRUSTED)", other, "", true},
		{"ambiguous", local + "\n" + strings.Replace(local, hash, other, 1), localIdentity, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := selectIdentity(tc.list, tc.requested)
			if got != tc.want || (err != nil) != tc.fail {
				t.Fatalf("got %q, %v", got, err)
			}
		})
	}
}

func TestStableNodeRequirement(t *testing.T) {
	const id = `identifier "dev.sophist.studiowire"`
	if !stableNodeRequirement(id+` and certificate leaf = H"0123456789"`) ||
		!stableNodeRequirement(id+" and anchor apple generic") ||
		stableNodeRequirement(id+` and cdhash H"0123456789"`) ||
		stableNodeRequirement(id) || stableNodeRequirement(`identifier "a.out"`) || stableNodeRequirement("") {
		t.Fatal("incorrect signing policy")
	}
}

func TestInstallNodeWithoutSigning(t *testing.T) {
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "build"), filepath.Join(dir, "bin", "studiowire")
	if err := os.WriteFile(src, []byte("node"), 0600); err != nil {
		t.Fatal(err)
	}
	// Never consult a developer's real signing keychain in this test.
	install := installUnsigned
	if runtime.GOOS != "darwin" {
		install = func(src, dst string) error { return InstallNode(t.Context(), src, dst, false) }
	}
	if err := install(src, dst); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(dst)
	if err != nil || fi.Mode().Perm() != 0755 {
		t.Fatalf("installed mode: %v %v", fi, err)
	}
	if err := install(dst, dst); err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(dst)
	if err != nil || !os.SameFile(fi, after) {
		t.Fatalf("unexpected rewrite: %v", err)
	}
}

func TestInstallStagesBeforeReplacing(t *testing.T) {
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "build"), filepath.Join(dir, "studiowire")
	check := func(path, want string) {
		t.Helper()
		b, err := os.ReadFile(path)
		if err != nil || string(b) != want {
			t.Fatalf("%s: got %q %v, want %q", path, b, err, want)
		}
	}
	if err := os.WriteFile(src, []byte("release"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, []byte("live"), 0755); err != nil {
		t.Fatal(err)
	}
	rejected := errors.New("signing denied")
	err := stageNode(src, dst, func(tmp string) error {
		check(tmp, "release")
		check(dst, "live")
		return rejected
	})
	if !errors.Is(err, rejected) {
		t.Fatal(err)
	}
	check(dst, "live")
	err = stageNode(src, dst, func(tmp string) error {
		return os.WriteFile(tmp, []byte("signed"), 0755)
	})
	if err != nil {
		t.Fatal(err)
	}
	check(dst, "signed")
	check(src, "release")
	if files, err := os.ReadDir(dir); err != nil || len(files) != 2 {
		t.Fatalf("unexpected staging files: %v %v", files, err)
	}
}
