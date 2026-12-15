import { describe, expect, it } from "vitest";
import {
  createUserSchema,
  projectDisplayNameSchema,
  userDisplayNameSchema,
} from "../packages/contracts/src/index.js";
import { rendererMcpToolDefinitions } from "../packages/contracts/src/renderer-mcp-definitions.js";
import { attachProjectRevisionInputSchema } from "../packages/mcp-core/src/index.js";
import { appRenderTicketRequestSchema } from "../apps/admin-api/src/routes/app.js";
import { updateUserRequestSchema } from "../apps/admin-api/src/routes/users.js";
import { projectNameRequestSchema } from "../apps/internal-api/src/routes.js";

const withNul = ["\u0000", "\u0000Leading", "Embedded\u0000Name", "Trailing\u0000"];

describe("display name NUL validation", () => {
  it("rejects NUL in the shared user and Project display-name schemas", () => {
    for (const value of withNul) {
      expect(userDisplayNameSchema.safeParse(value).success, value).toBe(false);
      expect(projectDisplayNameSchema.safeParse(value).success, value).toBe(
        false,
      );
    }
    expect(userDisplayNameSchema.parse(" Spaced ")).toBe(" Spaced ");
    expect(projectDisplayNameSchema.parse(" Spaced ")).toBe("Spaced");
    expect(userDisplayNameSchema.safeParse("x".repeat(201)).success).toBe(false);
    expect(projectDisplayNameSchema.safeParse("   ").success).toBe(false);
  });

  it("applies the shared rule to every request schema that writes a display name", () => {
    const tools = rendererMcpToolDefinitions(1);
    const projectId = "project_" + "0".repeat(32);
    // "Valid" checks each fixture is otherwise accepted.
    for (const displayName of [...withNul, "Valid"]) {
      for (const [label, schema, value] of [
        [
          "admin user create",
          createUserSchema,
          {
            displayName,
            role: "user",
            authentication: { type: "external", subject: "subject" },
          },
        ],
        ["admin user update", updateUserRequestSchema, { displayName }],
        ["API-key Project name", projectNameRequestSchema, { displayName }],
        [
          "app render ticket",
          appRenderTicketRequestSchema,
          {
            sourceId: "source_" + "0".repeat(32),
            entrypoint: "main.tex",
            projectId,
            displayName,
            originalFilename: "main.zip",
            outputs: ["pdf"],
          },
        ],
        [
          "Local MCP revision",
          attachProjectRevisionInputSchema,
          {
            projectId,
            sourceId: "source_" + "0".repeat(32),
            displayName,
            originalFilename: "main.zip",
            outputs: ["pdf"],
          },
        ],
        ["Remote MCP create", tools.create_project.inputSchema, { displayName }],
        [
          "Remote MCP rename",
          tools.rename_project.inputSchema,
          { projectId, displayName },
        ],
      ] as const)
        expect(
          (schema as { safeParse(value: unknown): { success: boolean } })
            .safeParse(value).success,
          `${label} ${JSON.stringify(displayName)}`,
        ).toBe(displayName === "Valid");
    }
  });
});
