package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unsafe"
)

// Only the immutable memfd name carries evidence. An observer can readlink
// the front's procfs entry without opening any of its files or sockets.
func startupEvidence(raw []byte) *os.File {
	// Linux UAPI for the two release targets. The frozen syscall package
	// lacks SYS_MEMFD_CREATE on amd64.
	var create uintptr
	switch runtime.GOARCH {
	case "amd64":
		create = 319
	case "arm64":
		create = 279
	default:
		return nil
	}
	const (
		flags    = 0x0001 | 0x0002 // MFD_CLOEXEC | MFD_ALLOW_SEALING
		addSeals = 1033            // F_ADD_SEALS
		seals    = 0x0f            // F_SEAL_SEAL | SHRINK | GROW | WRITE
	)
	name := fmt.Sprintf("latex-renderer-lan-config-v1-sha256-%x\x00", sha256.Sum256(raw))
	fd, _, errno := syscall.Syscall(create, uintptr(unsafe.Pointer(unsafe.StringData(name))), flags, 0)
	if errno != 0 {
		return nil
	}
	if _, _, errno := syscall.Syscall(syscall.SYS_FCNTL, fd, addSeals, seals); errno != 0 {
		syscall.Close(int(fd))
		return nil
	}
	return os.NewFile(fd, "LAN startup evidence")
}
