//go:build amd64 || arm64

package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"syscall"
	"testing"
)

func TestStartupEvidence(t *testing.T) {
	for _, raw := range []string{
		`{"provider":{"keylessFallback":false}}`,
		"{\"provider\":{\"keylessFallback\":false}}\n",
		`{"provider":{"keylessFallback":true}}`,
	} {
		var config configuration
		if err := decode([]byte(raw), &config); err != nil {
			t.Fatal(err)
		}
		file := startupEvidence([]byte(raw))
		if file == nil {
			t.Fatal("missing startup evidence")
		}
		defer file.Close()
		fd := file.Fd()
		path := fmt.Sprintf("/proc/self/fd/%d", fd)
		want := fmt.Sprintf("/memfd:latex-renderer-lan-config-v1-sha256-%x (deleted)", sha256.Sum256([]byte(raw)))
		if got, err := os.Readlink(path); err != nil || got != want {
			t.Fatalf("unexpected evidence %q (%v)", got, err)
		}
		flags, _, errno := syscall.Syscall(syscall.SYS_FCNTL, fd, syscall.F_GETFD, 0)
		if errno != 0 || flags&syscall.FD_CLOEXEC == 0 {
			t.Fatal("descriptor could survive exec")
		}
		if info, err := file.Stat(); err != nil || info.Size() != 0 || file.Truncate(1) == nil {
			t.Fatal("expected a sealed empty file")
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
		if got, _ := os.Readlink(path); got == want {
			t.Fatal("startup evidence survived close")
		}
	}
}
