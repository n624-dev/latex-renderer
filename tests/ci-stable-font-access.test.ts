import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

// Exercise Linux ACL cleanup on anonymous CI files. Only the installed
// guest runs the separate UID read check and the real Worker retry.
it.runIf(process.platform === "linux")(
  "removes even a partial reader grant and leaves a pre-existing ACL untouched",
  () => {
    const script = String.raw`
import os, runpy, stat, struct, tempfile
access = runpy.run_path("deploy/ci/test-hosts/stable-font-access.py")
acl = access["ACL"]
assert access["PAIR"] == ("font-inspector", "font-structure")
with tempfile.TemporaryFile() as first, tempfile.TemporaryFile() as second:
    pair = dict(zip(access["PAIR"], [first.fileno(), second.fileno()]))
    for fd in pair.values():
        os.fchmod(fd, 0o640)
        assert access["no_acl"](fd)

    def interrupted():
        for fd in pair.values():
            raw = os.getxattr(fd, acl)
            assert struct.unpack("<I", raw[:4]) == (2,)
            assert list(struct.iter_unpack("<HHI", raw[4:])) == [
                (1, 6, 0xffffffff), (2, 4, 109999), (4, 4, 0xffffffff),
                (16, 4, 0xffffffff), (32, 0, 0xffffffff)]
        raise TimeoutError()

    changed, restored = [], []
    try:
        access["temporary_read"](pair, 109999, changed, restored, interrupted)
    except TimeoutError:
        pass
    else:
        raise RuntimeError("expected interruption")
    assert changed == list(pair) and restored == changed[::-1]
    for fd in pair.values():
        assert access["no_acl"](fd) and stat.S_IMODE(os.fstat(fd).st_mode) == 0o640

    previous = access["reader_acl"](110000)
    os.setxattr(second.fileno(), acl, previous)
    changed, restored = [], []
    try:
        access["temporary_read"](pair, 109999, changed, restored, interrupted)
    except AssertionError:
        pass
    else:
        raise RuntimeError("unexpected replacement")
    assert changed == restored == ["font-inspector"]
    assert access["no_acl"](first.fileno())
    assert os.getxattr(second.fileno(), acl) == previous
`;
    const result = spawnSync(
      "/usr/bin/python3",
      ["-I", "-B", "-S", "-c", script],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 },
    );
    expect(result.status, result.stderr).toBe(0);
  },
);
