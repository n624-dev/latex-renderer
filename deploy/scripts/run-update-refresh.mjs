#!/usr/bin/env node
import { request as httpRequest } from "node:http";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { boundedIntegerEnvironment } from "./environment.mjs";
import { isMainModule } from "./is-main-module.mjs";

const reconnectErrors = new Set([
  "ENOENT",
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
]);

function requestManager(socketPath, token, method, path, signal) {
  return new Promise((resolve, reject) => {
    const body =
      method === "POST" ? JSON.stringify({ scheduled: true }) : undefined;
    const request = httpRequest(
      {
        socketPath,
        path,
        method,
        signal,
        timeout: method === "POST" && path === "/v1/refresh" ? 90_000 : 30_000,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          ...(body === undefined
            ? {}
            : {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
              }),
        },
      },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > 256 * 1024) {
            response.destroy(new Error("Update Manager response is too large"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          let value;
          try {
            value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            reject(new Error("Update Manager returned invalid JSON"));
            return;
          }
          if ((response.statusCode ?? 500) >= 400) {
            reject(
              Object.assign(
                new Error(
                  value?.error?.message ??
                    `Update Manager returned HTTP ${response.statusCode}`,
                ),
                { managerCode: value?.error?.code },
              ),
            );
            return;
          }
          resolve(value);
        });
      },
    );
    request.on("timeout", () => {
      request.destroy(
        Object.assign(new Error("Update Manager did not respond"), {
          code: "ETIMEDOUT",
        }),
      );
    });
    request.on("error", reject);
    request.end(body);
  });
}

function report(event, properties) {
  console.log(
    JSON.stringify({ event: `application_update.${event}`, ...properties }),
  );
}

// A refused request or connection started nothing. The Update Manager may
// restart while the operation that holds the host lock finishes. Do not repeat
// a request that was sent but not answered, as it may have started an update.
async function requestRefresh(socketPath, token, lockWaitMs, lockRetryMs) {
  const deadline = Date.now() + lockWaitMs;
  for (let deferred = false; ; deferred = true) {
    try {
      return await requestManager(
        socketPath,
        token,
        "POST",
        "/v1/refresh",
        globalThis.AbortSignal.timeout(90_000),
      );
    } catch (error) {
      const busy =
        error?.managerCode === "MUTATION_LOCK_BUSY" ||
        ["ENOENT", "ECONNREFUSED"].includes(error?.code);
      if (!busy || Date.now() + lockRetryMs > deadline) throw error;
      if (!deferred)
        report("deferred", { code: error.managerCode ?? error.code });
    }
    await delay(lockRetryMs);
  }
}

export async function runUpdateRefresh({
  socketPath,
  token,
  maximumWaitMs,
  pollMs,
  lockWaitMs = 60 * 60_000,
  lockRetryMs = 5 * 60_000,
}) {
  const result = await requestRefresh(
    socketPath,
    token,
    lockWaitMs,
    lockRetryMs,
  );
  const status = result?.status;
  if (["available", "unavailable", "up-to-date"].includes(status)) {
    report("refresh", { status });
    return 0;
  }
  if (status !== "started")
    throw new Error("Update Manager returned an invalid refresh status");

  const id = result.operation?.id;
  if (typeof id !== "string" || !/^updop_[A-Za-z0-9_-]+$/.test(id))
    throw new Error("Update Manager did not return an operation ID");
  report("started", { operationId: id });

  const signal = globalThis.AbortSignal.timeout(maximumWaitMs);
  let reconnecting = false;
  for (;;) {
    let operation;
    try {
      await delay(pollMs, undefined, { signal });
      operation = await requestManager(
        socketPath,
        token,
        "GET",
        `/v1/operations/${id}?includeLog=0`,
        signal,
      );
    } catch (error) {
      if (signal.aborted)
        throw new Error(
          `Automatic application update ${id} timed out after ${maximumWaitMs} ms`,
          { cause: error },
        );
      if (!reconnectErrors.has(error?.code)) throw error;
      if (!reconnecting) report("reconnecting", { operationId: id });
      reconnecting = true;
      continue;
    }
    reconnecting = false;

    if (
      operation?.id !== id ||
      !["running", "failed", "succeeded", "unconfirmed"].includes(
        operation.status,
      )
    )
      throw new Error(
        `Update Manager did not return the state of update ${id}`,
      );
    if (operation.status === "failed") {
      if (operation.outcome?.application === "interrupted") {
        report("interrupted", { operationId: id });
        return 10;
      }
      throw new Error(`Automatic application update ${id} failed`);
    }
    if (operation.status === "unconfirmed")
      throw new Error(
        `Automatic application update ${id} requires recovery. ${operation.error}`,
      );
    if (
      operation.status === "succeeded" &&
      operation.outcome?.complete === true
    ) {
      report("completed", { operationId: id });
      return 0;
    }
    const finished = Date.parse(operation.finishedAt ?? "");
    if (Number.isFinite(finished) && Date.now() - finished >= 10 * 60_000)
      throw new Error(
        `Automatic application update ${id} did not activate the expected Updater`,
      );
  }
}

if (isMainModule(import.meta.url)) {
  const socketPath =
    process.env.UPDATE_MANAGER_SOCKET ??
    "/run/latex-renderer/update-manager.sock";
  const tokenFile =
    process.env.UPDATE_MANAGER_TOKEN_FILE ??
    "/etc/latex-renderer/secrets/update-manager-token";
  if (
    !socketPath.startsWith("/run/latex-renderer/") ||
    !socketPath.endsWith(".sock")
  )
    throw new Error("UPDATE_MANAGER_SOCKET must be below /run/latex-renderer");
  const token = (await readFile(tokenFile, "utf8")).trim();
  if (token.length < 32) throw new Error("Update Manager token is too short");
  const maximumWaitMs = boundedIntegerEnvironment(
    process.env,
    "UPDATE_REFRESH_MAX_WAIT_MS",
    4.5 * 60 * 60 * 1000,
    60_000,
    12 * 60 * 60 * 1000,
  );
  const pollMs = boundedIntegerEnvironment(
    process.env,
    "UPDATE_REFRESH_POLL_MS",
    5_000,
    1_000,
    60_000,
  );
  process.exitCode = await runUpdateRefresh({
    socketPath,
    token,
    maximumWaitMs,
    pollMs,
  });
}
