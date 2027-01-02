import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiKeyService } from "@latex-renderer/auth";
import type { FontCheckRequest } from "@latex-renderer/contracts";
import {
  localFontConnection,
  localFontRequest,
  type FontPreparationView,
} from "@latex-renderer/contracts/font-preparation";
import {
  personalFontToolRequest,
  personalFontToolResult,
} from "@latex-renderer/contracts/personal-font-tool";
import {
  fontFetchAccess,
  lockdownGeneration,
  readFontFetchPolicy,
  requestSignal,
} from "@latex-renderer/database";
import type { LocalRegistration } from "@latex-renderer/database/font-handoff";
import {
  createFontPreparationViews,
  createPersonalFontTool,
  type PersonalFontIdentity,
  fontPreparationDigest,
  planFor,
  type FontPreparationSnapshot,
} from "@latex-renderer/renderer-core";
import { AppError, parseBearer, sha256Hex } from "@latex-renderer/shared";
import type { Hono } from "hono";
import {
  createLocalFontConnections,
  createLocalFontLifetimes,
} from "./local-font-lifetime.js";
import {
  authenticateLocalFontKey,
  authorizeLocalFontPreparation,
} from "./local-font-preparation.js";
import type { InternalApiDependencies } from "./types.js";
import { readLocalFontPreparationResult } from "./local-font-preparation-result.js";

type Settings = Parameters<typeof createLocalFontLifetimes>[0];
type Lookup = Parameters<typeof readLocalFontPreparationResult>[0];
type Boundary = Parameters<
  ReturnType<typeof createFontPreparationViews>["issue"]
>[0]["boundary"];
type Connection = ReturnType<
  ReturnType<typeof createLocalFontLifetimes>["connect"]
>;
type Operation = ReturnType<Connection["prepare"]>;
type Observation = {
  preparationId: string;
  snapshot: FontPreparationSnapshot & { deadline: number };
};
type LocalIssuer = {
  operationId: string;
  connectionId: string;
  credentialId: string;
  userSecurityVersion: number;
};
type Supply = {
  capacity: number;
  reader: Lookup["database"];
  readReceipt: Lookup["readReceipt"];
  open(
    input: FontCheckRequest,
    preparationId: string,
    actor: FontPreparationSnapshot["actor"],
    issuer: LocalIssuer,
  ): {
    current(publishing: boolean): Observation | undefined;
    claim: Boundary["claim"];
  } & (
    | { attempt: Boundary["attempt"] }
    | {
        apiId: string;
        apiEpoch: string;
        receiptExpiresAt: number;
        register(
          registration: LocalRegistration,
          ...args: Parameters<Boundary["attempt"]>
        ): Promise<void>;
      }
  );
};

const denied = () =>
  new AppError("FORBIDDEN", "Font is missing or unavailable", 403);

export const localFontExchange = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("available") }),
  z.strictObject({ action: z.literal("connect") }),
  localFontConnection.extend({ action: z.literal("disconnect") }),
  localFontConnection.extend({
    action: z.literal("renew"),
    sequence: z.int().positive(),
  }),
  localFontConnection.extend({
    action: z.literal("call"),
    input: personalFontToolRequest,
  }),
]);

export function mountLocalFontTool(app: Hono, deps: InternalApiDependencies) {
  const { database, storageRoot, fontInspection, shutdown } = deps;
  const tool =
    storageRoot && fontInspection?.workerUid
      ? createPersonalFontTool({ ...deps, storageRoot })
      : undefined;
  const sessions = createLocalFontConnections((id) => tool?.disconnect(id));
  shutdown?.addEventListener(
    "abort",
    () => {
      sessions.dispose();
      tool?.dispose();
    },
    { once: true },
  );

  app.post("/fonts/preparation", async (c) => {
    const header = c.req.header("Authorization");
    const body = localFontExchange.safeParse(
      await c.req.json().catch(() => undefined),
    ).data;
    if (!body)
      throw new AppError("INVALID_REQUEST", "The operation failed.", 400);
    if (!header || shutdown?.aborted) throw denied();
    const request = requestSignal(c.req.raw.signal, { includeClient: true });
    const read = (connectionId: string) =>
      database.readSnapshot(() => {
        const key = authenticateLocalFontKey(
          deps.apiKeys,
          header,
          c.req.header("Accept-Language"),
          { recordUsage: false },
        );
        const identity: PersonalFontIdentity = {
          kind: "render",
          connectionId,
          userId: key.userId,
          serviceAccountId: key.serviceAccountId,
          securityVersion: key.userSecurityVersion,
          scopes: key.scopes,
        };
        // The key's rotation successor may read old Jobs, never this connection.
        const policy = readFontFetchPolicy(database);
        const row = database.apiKeys.get(key.apiKeyId);
        if (!row) throw denied();
        const binding = JSON.stringify([
          key,
          row.expires_at,
          lockdownGeneration(database),
          policy.revision,
        ]);
        if (
          !policy.providers.some((requestedProvider) =>
            fontFetchAccess(database, () => ({
              ...identity,
              scope: "private",
              requestedProvider,
            })).enabled.includes(requestedProvider),
          )
        )
          throw denied();
        return { identity, binding };
      });
    if (body.action === "available" || body.action === "connect") {
      const bind = (connectionId: string) => {
        const { binding } = read(connectionId);
        if (!tool || request.aborted) throw denied();
        return binding;
      };
      if (body.action === "available") {
        bind(randomUUID());
        return c.json(true);
      }
      const { connectionId } = sessions.open(header, bind);
      return c.json({ connectionId });
    }
    const session = sessions.get(body.connectionId, header);
    if (body.action === "disconnect") {
      session.close();
      return c.json(true);
    }
    const signal = AbortSignal.any([request, session.signal]);
    function requireAuthorization() {
      if (signal.aborted) throw denied();
      try {
        const live = read(session.connectionId);
        session.check();
        if (session.binding !== live.binding) throw denied();
        return live.identity;
      } catch (error) {
        session.close();
        throw error;
      }
    }
    requireAuthorization();
    if (body.action === "renew") {
      session.renew(body.sequence);
      return c.json(true);
    }
    if (!tool) throw denied();
    const result = await tool.handle(body.input, {
      signal,
      authorize() {
        try {
          return requireAuthorization();
        } catch {
          return undefined;
        }
      },
    });
    requireAuthorization();
    return c.json(personalFontToolResult.parse(result));
  });
}

// Explicit test installation only. The production route uses the shared tool.
export function mountOfflineLocalFonts(
  app: Hono,
  settings: Settings,
  supply: Supply,
  path = "/internal/v1/fonts/preparation",
) {
  const lifetimes = createLocalFontLifetimes(settings);
  const views = createFontPreparationViews({ capacity: supply.capacity });
  const keys = new ApiKeyService(
    settings.database,
    settings.peppers,
    settings.activePepperId,
  );
  const connections = new Map<
    string,
    { connection: Connection; credentialId: string; userId: string }
  >();
  const pending = new Map<
    string,
    {
      operation: Operation;
      confirm(
        view: unknown,
        header: string,
        signal: AbortSignal,
      ): ReturnType<typeof views.confirm>;
    }
  >();

  function identity(header: string, connectionId: string, userId: string) {
    const key = authorizeLocalFontPreparation(
      keys,
      header,
      { ownerUserId: userId, scope: "private", thirdParty: false },
      undefined,
      { recordUsage: false },
    );
    return {
      actor: {
        type: "service_account",
        id: key.serviceAccountId,
        userId: key.userId,
      },
      credentialId: key.apiKeyId,
      userSecurityVersion: key.userSecurityVersion,
      serviceAccountSecurityVersion: key.serviceAccountSecurityVersion,
      connectionId,
    };
  }

  async function preview(
    connection: Connection,
    userId: string,
    header: string,
    input: FontCheckRequest,
    signal: AbortSignal,
  ) {
    const { connectionId } = connection;
    const authenticate = () => identity(header, connectionId, userId);
    const owner = authenticate();
    const operationId = randomUUID();
    const issuedAt = Date.now();
    let publishing = false;
    let source: ReturnType<Supply["open"]> | undefined;
    let deadline: number | undefined;
    function current(id: string) {
      source ??= supply.open(input, id, owner.actor, {
        operationId,
        connectionId,
        credentialId: owner.credentialId,
        userSecurityVersion: owner.userSecurityVersion,
      });
      const observation = source.current(publishing);
      if (!observation || observation.preparationId !== id) return;
      const { snapshot } = observation;
      if (
        !Object.is(snapshot.thirdParty, false) ||
        snapshot.scope !== "private" ||
        (snapshot.policy ?? "confirm") !== "confirm"
      )
        return;
      deadline ??= snapshot.deadline;
      if (deadline !== snapshot.deadline) return;
      return snapshot;
    }
    const operation = connection.prepare(header, signal, (id) => {
      const snapshot = current(id);
      const plan = snapshot && planFor(id, snapshot);
      if (!snapshot || !plan) return;
      return {
        preparationId: plan.preparationId,
        planDigest: fontPreparationDigest(plan),
        deadline: snapshot.deadline,
        request: {
          actor: plan.actor,
          ownerUserId: userId,
          scope: plan.scope,
          thirdParty: plan.thirdParty,
          policy: plan.policy,
          engine: plan.engine,
          selected: plan.selected,
          input,
        },
      };
    });
    const { ticket } = operation;
    let kept = false;
    type Check = LocalRegistration["requireInTransaction"];
    let admission: (() => Check) | undefined;
    let finalCheck: Check | undefined;
    try {
      if (deadline === undefined) throw denied();
      const planDeadline = deadline;
      const view = await views.issue({
        preparationId: ticket.preparationId,
        expiresAt: deadline,
        authenticate,
        signal: operation.signal,
        boundary: {
          current: () => current(ticket.preparationId),
          claim(...args) {
            if (!admission || !source) return false;
            finalCheck = admission();
            return source.claim(...args);
          },
          async attempt(plan, stop, valid) {
            if (!source || !finalCheck) throw denied();
            if ("register" in source) {
              const { apiId, apiEpoch, receiptExpiresAt } = source;
              const check = finalCheck;
              const binding = {
                kind: "local" as const,
                apiId,
                apiEpoch,
                operationId,
                connectionId,
                issuedAt,
                requestId: randomUUID(),
                referenceHash: sha256Hex(reference),
                planDigest: ticket.planDigest,
                deadline: planDeadline,
                receiptExpiresAt,
                userId,
                securityVersion: owner.userSecurityVersion,
                serviceAccountId: owner.actor.id,
                apiKeyId: owner.credentialId,
                serviceAccountSecurityVersion:
                  owner.serviceAccountSecurityVersion,
              };
              return source.register(
                {
                  preparationId: ticket.preparationId,
                  current: () => binding,
                  requireInTransaction(db) {
                    publishing = true;
                    try {
                      return check(db);
                    } finally {
                      publishing = false;
                    }
                  },
                },
                plan,
                stop,
                valid,
              );
            }
            // Inspection-only fixtures have no store transaction.
            await source.attempt(plan, stop, valid);
            settings.database.transaction(() => {
              if (!valid() || !finalCheck) throw denied();
              finalCheck(settings.database);
            });
          },
        },
      });
      if (view.status === "stopped") return view;
      const { reference } = view;
      const remove = () => {
        pending.delete(reference);
        views.cancel(reference, () => owner);
      };
      if (operation.signal.aborted || view.digest !== ticket.planDigest) {
        remove();
        throw denied();
      }
      operation.signal.addEventListener("abort", remove, { once: true });
      pending.set(reference, {
        operation,
        async confirm(value, authorization, requestSignal) {
          if (admission) throw denied();
          admission = () => {
            const proof = { ...ticket, authorization };
            const check = operation.begin(proof, requestSignal);
            return (db) => {
              check(db, proof);
              return true;
            };
          };
          try {
            return await views.confirm(value, {
              authenticate: () => identity(authorization, connectionId, userId),
              signal: requestSignal,
            });
          } finally {
            admission = undefined;
            finalCheck = undefined;
            operation.cancel();
          }
        },
      });
      kept = true;
      return view;
    } finally {
      if (!kept) operation.cancel();
    }
  }

  app.post(path, async (c) => {
    const authorization = c.req.header("Authorization");
    const signal = c.req.raw.signal;
    try {
      const body = localFontRequest.parse(await c.req.json());
      if (body.action === "result") {
        const { reference, digest } = body;
        return c.json(
          readLocalFontPreparationResult({
            ...settings,
            database: supply.reader,
            authorization,
            request: { reference, digest },
            readReceipt: supply.readReceipt,
          }),
        );
      }
      if (signal.aborted) throw denied();
      if (body.action === "connect") {
        if (!authorization) throw denied();
        const { userId } = keys.authenticate(
          parseBearer(authorization),
          undefined,
          { recordUsage: false },
        );
        const connection = lifetimes.connect();
        const { connectionId } = connection;
        const { credentialId } = identity(authorization, connectionId, userId);
        connections.set(connectionId, { connection, userId, credentialId });
        return c.json({ connectionId });
      }
      const { connectionId } = body;
      const session = connections.get(connectionId);
      if (!session) throw denied();
      const { connection, userId, credentialId } = session;
      if (body.action === "confirm") {
        const entry = pending.get(body.reference);
        if (!entry || entry.operation.ticket.connectionId !== connectionId)
          throw denied();
        // Never let a substituted view consume a different operation.
        const view = body.view as Partial<FontPreparationView> | null;
        const accepted =
          view?.reference === body.reference && view.digest === body.digest
            ? view
            : { reference: body.reference };
        return c.json(
          await entry.confirm(accepted, authorization ?? "", signal),
        );
      }
      if (!authorization) throw denied();
      if (
        body.action !== "renew" &&
        identity(authorization, connectionId, userId).credentialId !==
          credentialId
      )
        throw denied();
      if (body.action === "disconnect") {
        connections.delete(connectionId);
        connection.disconnect();
        views.disconnect(connectionId);
        return c.json(true);
      }
      if (body.action === "preview")
        return c.json(
          await preview(connection, userId, authorization, body.input, signal),
        );
      const operation = pending.get(body.reference)?.operation;
      if (
        !operation ||
        operation.ticket.connectionId !== connectionId ||
        operation.ticket.planDigest !== body.digest
      )
        throw denied();
      switch (body.action) {
        case "renew":
          lifetimes.renew({
            ...operation.ticket,
            authorization,
            sequence: body.sequence,
          });
          break;
        case "delivered":
          operation.previewDelivered();
          break;
        case "cancel":
          operation.cancel();
          break;
      }
      return c.json(true);
    } catch (error) {
      if (error instanceof AppError && error.code === "INSUFFICIENT_SCOPE")
        throw error;
      throw denied();
    }
  });
  return {
    dispose() {
      lifetimes.dispose();
      views.dispose();
      connections.clear();
      pending.clear();
    },
  };
}
