import { setTimeout as delay } from "node:timers/promises";

// The registry or the network failed. Authentication, integrity, disk and
// missing-image errors remain final, so callers can use their own fallback.
const final =
  /certificate|x509|signature|checksum|\bhash\b|mismatch|integrity|verification failed|failed to verify|invalid digest|permission|denied|forbidden|unauthorized|failed to (?:register|extract)|no space left/i;
const transient =
  /(?:^|: )(?:unexpected EOF|EOF|connection reset by peer|connection refused|broken pipe|i\/o timeout|TLS handshake timeout|temporary failure in name resolution|network is unreachable|context deadline exceeded|Client\.Timeout exceeded while awaiting headers\)?)$/i;
const serverError =
  /(?:unexpected status(?: code)? from \S+ request(?: to \S+)?: |received unexpected HTTP status: |unexpected status(?: code)?[: ]+)(?:429|5\d\d)\b/i;

export function transientPullFailure(stderr) {
  const line = String(stderr).trimEnd().split(/\r?\n/).at(-1);
  // A registry address may contain any of these words.
  const message = line.replace(/https?:\/\/[^\s"]+/g, "");
  return (
    !final.test(message) && (transient.test(line) || serverError.test(line))
  );
}

/** Runs an image pull at most three times. `pull` reports stderr to its callback.
 * Docker keeps the layers it completed, so a repeated pull continues from them. */
export async function retryImagePull(pull, { report, wait = delay } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let stderr = "";
    try {
      return await pull((text) => {
        stderr = (stderr + text).slice(-8192);
      });
    } catch (error) {
      if (attempt === 3 || !transientPullFailure(stderr)) throw error;
      await report?.(
        `Retrying the image pull after a network failure (attempt ${attempt + 1}/3)\n`,
      );
      await wait(attempt * 5_000);
    }
  }
}
