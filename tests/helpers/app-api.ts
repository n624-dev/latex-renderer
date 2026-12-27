import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiKeyService, type AccessJwtVerifier } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import type { ResourceLimits } from "@latex-renderer/shared";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../../apps/admin-api/src/app.js";
import { legacyTestBrowserAuth } from "./browser-auth.js";

interface AppApiFixture {
  app: ReturnType<typeof createAdminApp>;
  database: RendererDatabase;
  tickets: TicketService;
  root: string;
}

export function createAppApiFixture(
  limits: Partial<ResourceLimits> = {},
  browserOrigin?: string,
): AppApiFixture {
  const database = new RendererDatabase(":memory:");
  database.migrate();
  const timestamp = new Date().toISOString();
  for (const [id, subject, email] of [
    ["user_one", "subject-user", "user@example.test"],
    ["user_two", "subject-other", "other@example.test"],
  ] as const)
    database.raw
      .prepare(
        `INSERT INTO users
         (id,access_subject,access_subject_linked_at,access_subject_generation,email,display_name,role,status,security_version,created_by,created_at,updated_at)
         VALUES (?,?,?,1,?,?,'user','active',1,'test',?,?)`,
      )
      .run(id, subject, timestamp, email, id, timestamp, timestamp);
  database.transaction(() => database.webPrincipals.ensureAll());
  const root = mkdtempSync(join(tmpdir(), "latex-renderer-app-api-"));
  const environmentRoot = join(root, "environment");
  mkdirSync(environmentRoot);
  writeFileSync(
    join(environmentRoot, "document-requirements.json"),
    JSON.stringify({
      version: 1,
      runtime: "test",
      entries: "package\tamsmath\npackage\ttabularray\npackage\ttikz\n",
    }),
  );
  writeFileSync(
    join(environmentRoot, "packages.txt"),
    "amsmath\ntabularray\ntikz\n",
  );
  writeFileSync(
    join(environmentRoot, "fonts.txt"),
    "Harano Aji Mincho\nLatin Modern Roman\n",
  );
  const tickets = new TicketService(
      database,
      "latex-renderer",
      "latex-render",
      { kid: "v1", secret: Buffer.alloc(32, 7) },
      [],
    ),
    access = {
      verify: (token: string) => {
        const other = token === "other";
        return Promise.resolve({
          subject: other ? "subject-other" : "subject-user",
          email: other ? "other@example.test" : "user@example.test",
          payload: { sub: other ? "subject-other" : "subject-user" },
        });
      },
    } as unknown as AccessJwtVerifier,
    app = createAdminApp({
      database,
      apiKeys: new ApiKeyService(
        database,
        new Map([["v1", Buffer.alloc(32, 1)]]),
        "v1",
      ),
      browserAuth: legacyTestBrowserAuth(database, access),
      deploymentMode: "cloudflare",
      publicOrigin: "https://latex.example.com",
      allowedOrigins: new Set(
        browserOrigin === undefined ? [] : [browserOrigin],
      ),
      writeEnabled: true,
      storageRoot: root,
      environmentRoot,
      rendererVersion: "test",
      ...limits,
      maxOutputBytes: 1,
      maxQueueLength: 20,
      maxUserStorageBytes: 1024 * 1024,
      minFreeStorageBytes: 1,
      activeTicketKid: "v1",
      verificationTicketKids: [],
      renderTickets: {
        tickets,
        rendererPublicUrl: "https://latex.example.com",
      },
    });
  return { app, database, tickets, root };
}

export function assertion(token: string): Record<string, string> {
  return { "Cf-Access-Jwt-Assertion": token };
}

export function mutation(token: string): Record<string, string> {
  return {
    ...assertion(token),
    "X-CSRF-Token": "1",
    "Content-Type": "application/json",
  };
}
