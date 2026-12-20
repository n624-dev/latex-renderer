// Keep the installed recovery CLI on the same host policy as the timer.
if (process.getuid() !== 0) throw new Error("Recovery entry requires root");
const args = process.argv.slice(2);
if (
  !(args.length === 1 && ["gc", "status", "create"].includes(args[0])) &&
  !(
    args.length === 2 &&
    args[0] === "acknowledge" &&
    /^rp-[0-9]{13}-[a-f0-9]{12}$/.test(args[1])
  )
)
  throw new Error("Invalid recovery command");
const python = "/usr/bin/python3";
process.execve(
  python,
  [python, "-I", "-B", "-S", "/usr/local/libexec/privileged-runtime.py", "recovery-point", ...args],
  { PATH: "/usr/bin:/usr/sbin:/bin:/sbin", LANG: "C.UTF-8" },
);
