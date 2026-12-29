export const applyPreparationExitCode = 75;

// Losing diagnostics is not permission to terminate only the sudo client of
// an independent mutating service. Always drain both pipes and await closure.
export async function waitPrivilegedProcess(child, append) {
  let logError,
    stderr = "";
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  async function consume(stream, isError) {
    for await (const chunk of stream) {
      const value = String(chunk);
      if (isError) stderr = (stderr + value).slice(-8192);
      if (!logError) {
        try {
          await append(value);
        } catch (error) {
          logError = error;
        }
      }
    }
  }
  try {
    const [code] = await Promise.all([
      closed,
      consume(child.stdout, false),
      consume(child.stderr, true),
    ]);
    return { code, stderr, logError };
  } catch (error) {
    await closed.catch(() => {});
    throw error;
  }
}

// The independent updater slot cannot import application packages. Accept
// only canonical status bytes, never diagnostics or arbitrary helper JSON.
const tuple =
  /^(?:managed:(?:host-unproven|runtime-unconfirmed|unsupported-sandbox):none|disabled:disabled:none|confirmation-required:management-unconfirmed:none|unmanaged:configuration-changed:none|unavailable:unavailable:(?:setup-pending|reload-pending))$/;

function statusBytes(raw, nonce, start) {
  if (!raw || Buffer.byteLength(raw) > 512) return null;
  const { generation, checkedAt, status } = JSON.parse(raw);
  const { policy, eligibility, recovery } = status;
  if (
    typeof generation !== "string" ||
    !/^[a-f0-9]{64}$/.test(generation) ||
    !Number.isSafeInteger(checkedAt) ||
    checkedAt < start ||
    checkedAt > Date.now() ||
    ![policy, eligibility, recovery].every(
      (value) => typeof value === "string" && /^[a-z-]+$/.test(value),
    ) ||
    !tuple.test([policy, eligibility, recovery].join(":"))
  )
    return null;
  const expected = JSON.stringify({
    version: 1,
    nonce,
    generation,
    checkedAt,
    status: { policy, eligibility, recovery },
  });
  return raw === expected ? expected : null;
}

export function observeHelper(child, signal) {
  return new Promise((resolve) => {
    let output = Buffer.alloc(0);
    function refuse() {
      output = null;
      resolve(null);
    }
    signal.addEventListener("abort", refuse, { once: true });
    child.once("error", refuse);
    child.stdout.once("error", refuse);
    child.stderr.once("error", refuse);
    child.stderr.on("data", refuse);
    child.stdout.on("data", (bytes) => {
      if (!output || output.length + bytes.length > 512) return refuse();
      output = Buffer.concat([output, bytes]);
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", refuse);
      resolve(code === 0 && output ? output.toString("utf8") : null);
    });
  });
}

export function ingressStatusRelay(busy, compatible, invoke) {
  let next = 0,
    running = false;
  return async function observe({ method, url, headers }) {
    const nonce = /^\/v1\/ingress-status\?nonce=([0-9a-f]{32})$/.exec(url)?.[1];
    if (
      method !== "GET" ||
      !nonce ||
      headers["transfer-encoding"] !== undefined ||
      headers["content-length"] !== undefined ||
      running ||
      globalThis.performance.now() < next ||
      busy()
    )
      return null;
    running = true;
    const started = globalThis.performance.now();
    next = started + 10000;
    const start = Date.now();
    const controller = new globalThis.AbortController();
    const { signal } = controller;
    let timer;
    try {
      const deadline = new Promise((resolve) => {
        timer = globalThis.setTimeout(() => {
          controller.abort();
          resolve(null);
        }, 900);
      });
      const read = async () => {
        if (!(await compatible(signal)) || signal.aborted || busy())
          return null;
        const result = await invoke({ verb: "ingress-status", nonce }, signal);
        if (
          signal.aborted ||
          busy() ||
          globalThis.performance.now() - started > 900 ||
          Date.now() - start > 900
        )
          return null;
        return statusBytes(result, nonce, start);
      };
      return await Promise.race([read(), deadline]);
    } catch {
      return null;
    } finally {
      globalThis.clearTimeout(timer);
      running = false;
    }
  };
}
