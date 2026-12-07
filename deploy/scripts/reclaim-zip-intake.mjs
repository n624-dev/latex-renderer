import { isAbsolute } from "node:path";
import { reclaimZipIntake } from "../../packages/zip-validation/dist/intake.js";

const storageRoot = process.env.STORAGE_ROOT;
if (!storageRoot || !isAbsolute(storageRoot))
  throw new Error("STORAGE_ROOT must be an absolute path");
await reclaimZipIntake(storageRoot);
