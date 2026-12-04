import { wasIngressActiveBeforeSnapshot } from "./update-recovery-host.mjs";

if (process.getuid() !== 0 || process.argv.length !== 2)
  throw new Error("Privileged deployment recovery journal reader only");

console.log(await wasIngressActiveBeforeSnapshot());
