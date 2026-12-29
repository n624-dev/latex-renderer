import { randomBytes } from "node:crypto";
import {
  encodeHttpsStatus,
  isHttpsManagement,
  unavailableHttps,
  type HttpsManagement,
} from "../../../../packages/server-setup-core/src/https-management.mjs";

// The adapter must authenticate the producer, enforce the byte bound before
// buffering and independently verify the current generation around the read.
export interface HttpsStatusSource {
  generation(signal: AbortSignal): Promise<unknown>;
  read(nonce: string, signal: AbortSignal): Promise<unknown>;
}

const deadlineMs = 1000;

async function verified(
  source: HttpsStatusSource,
  signal: AbortSignal,
): Promise<HttpsManagement> {
  const start = Date.now();
  const started = performance.now();
  const generation = await source.generation(signal);
  signal.throwIfAborted();
  if (typeof generation !== "string" || !/^[a-f0-9]{64}$/.test(generation))
    return unavailableHttps;
  const nonce = randomBytes(16).toString("hex");
  const raw = await source.read(nonce, signal);
  signal.throwIfAborted();
  if (
    typeof raw !== "string" ||
    raw.length > 512 ||
    Buffer.byteLength(raw) > 512
  )
    return unavailableHttps;
  const { checkedAt, status } = JSON.parse(raw) as {
    checkedAt: number;
    status: unknown;
  };
  if (
    !Number.isSafeInteger(checkedAt) ||
    checkedAt < start ||
    checkedAt > Date.now() ||
    !isHttpsManagement(status)
  )
    return unavailableHttps;
  if (
    raw !== encodeHttpsStatus(nonce, generation, checkedAt, status) ||
    generation !== (await source.generation(signal)) ||
    signal.aborted
  )
    return unavailableHttps;
  const now = Date.now();
  return checkedAt <= now &&
    now - start <= deadlineMs &&
    performance.now() - started <= deadlineMs
    ? status
    : unavailableHttps;
}

export async function readHttpsManagement(
  source?: HttpsStatusSource,
): Promise<HttpsManagement> {
  if (!source) return unavailableHttps;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<HttpsManagement>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(unavailableHttps);
      }, deadlineMs);
    });
    return await Promise.race([verified(source, controller.signal), deadline]);
  } catch {
    return unavailableHttps;
  } finally {
    clearTimeout(timer);
  }
}
