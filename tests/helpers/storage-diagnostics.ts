import {
  SecurityRepository,
  type RendererDatabase,
} from "@latex-renderer/database";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, vi } from "vitest";
import legacySchemas from "../fixtures/legacy-local-mcp-storage.schema.json" with { type: "json" };
import { legacyLocalMcpStorageParsers } from "../fixtures/legacy-local-mcp-storage.js";

type StorageTool = keyof typeof legacyLocalMcpStorageParsers;
const ajv = new Ajv2020({ strict: false });
const legacyValidators = {
  get_project_storage_usage: ajv.compile(
    legacySchemas.get_project_storage_usage,
  ),
  apply_project_changes: ajv.compile(legacySchemas.apply_project_changes),
};

export function expectLegacyStorageOutput(
  tool: StorageTool,
  output: unknown,
  compatible = true,
) {
  const parsed = legacyLocalMcpStorageParsers[tool].safeParse(output);
  expect(parsed.success).toBe(compatible);
  if (parsed.success) expect(parsed.data).toEqual(output);
  const validate = legacyValidators[tool];
  const valid = validate(output);
  expect(valid, ajv.errorsText(validate.errors)).toBe(compatible);
}

export function expectAdvertisedStorageOutput(
  catalogue: unknown,
  tool: StorageTool,
  result: unknown,
) {
  const { tools } = catalogue as {
    tools: { name: string; outputSchema?: object }[];
  };
  const schema = tools.find(({ name }) => name === tool)?.outputSchema;
  expect(schema, tool).toBeDefined();
  if (!schema) throw new Error(`No advertised output schema for ${tool}`);
  const validate = ajv.compile(schema);
  const valid = validate(result);
  expect(valid, ajv.errorsText(validate.errors)).toBe(true);
}

export function seedJobStorageMetadata(
  database: RendererDatabase,
  jobId: string,
) {
  const sha256 = "a".repeat(64);
  const paths = ["章.tex"];
  const manifest = JSON.stringify({
    files: [{ path: paths[0], sha256 }],
    truncated: false,
  });
  const artifactId = `metadata-pdf-${jobId}`;
  database.raw
    .prepare("UPDATE jobs SET input_file_hashes_json=? WHERE id=?")
    .run(manifest, jobId);
  database.artifacts.insert({
    id: artifactId,
    job_id: jobId,
    type: "pdf",
    relative_path: "result.pdf",
    size: 7,
    sha256,
    created_at: new Date().toISOString(),
  });
  database.artifacts.recordSourceMap(artifactId, sha256, 123, paths);
  return Buffer.byteLength(manifest) + Buffer.byteLength(JSON.stringify(paths));
}

export function draftReplyPressureFixture(database: RendererDatabase) {
  const limits = { replyBytes: 16_384, userBytes: 4_096, totalBytes: 16_384 };
  const repository = new SecurityRepository(database.raw, limits);
  const spies = [
    vi
      .spyOn(database.security, "hasDraftReplyCapacity")
      .mockImplementation((...args) =>
        repository.hasDraftReplyCapacity(...args),
      ),
    vi
      .spyOn(database.security, "makeDraftReplyRoom")
      .mockImplementation((...args) => repository.makeDraftReplyRoom(...args)),
    vi
      .spyOn(database.security, "draftReplyStorageUsage")
      .mockImplementation((...args) =>
        repository.draftReplyStorageUsage(...args),
      ),
  ];
  return {
    fillServerQuota(requests = 2) {
      limits.userBytes = 16_384;
      const seedRepository = new SecurityRepository(database.raw);
      // Leave reclaimable rows after every request exhausts its cleanup budget.
      database.transaction(() => {
        for (let i = 0; i < (requests + 1) * 128; i++) {
          seedRepository.insertIdempotency({
            actorType: "oauth",
            actorId: "other-account",
            draftOwnerUserId: "other-account",
            operation: "remote_mcp.apply_project_changes",
            keyHash: `expired-reply-${i}`,
            requestHash: "fixture",
            resourceId: "1",
            responseCode: 200,
            responseJson: "{}",
            createdAt: "2000-01-01T00:00:00.000Z",
            expiresAt: "2000-01-02T00:00:00.000Z",
          });
        }
      });
    },
    restore() {
      for (const spy of spies) spy.mockRestore();
    },
  };
}
