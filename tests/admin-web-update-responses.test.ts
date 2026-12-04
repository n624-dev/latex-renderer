import { describe, expect, it } from "vitest";
import {
  isCheckedUpdate,
  isUpdateOperation,
  isUpdatePolicy,
  isUpdateState,
} from "../apps/admin-web/src/browser/admin/update-responses.js";

describe("Admin Update Manager responses", () => {
  it("accepts older and current state responses", () => {
    expect(isUpdateState({ activeOperationId: null })).toBe(true);
    expect(
      isUpdateState({
        activeOperationId: null,
        installed: { version: "1.7.2", releaseId: "release-1" },
        policy: { channel: "stable", mode: "automatic" },
        toolchain: {
          node: { version: "26.13.0" },
          corepack: { version: null },
          apt: {
            status: "available",
            nodeVersion: "26.13.0",
            corepackVersion: "0.36.0",
          },
        },
        updater: { status: "ready", running: { version: "1.7.2" } },
        available: null,
        previousReleaseId: null,
        previousRollbackCompatible: false,
        persistenceError: null,
        updatedAt: "2026-12-01T00:00:00Z",
      }),
    ).toBe(true);
  });

  it.each([
    [null],
    [[]],
    [{}],
    [{ activeOperationId: null, previousRollbackCompatible: "false" }],
    [{ activeOperationId: null, toolchain: { node: { version: 20 } } }],
    [{ activeOperationId: null, updater: { running: [] } }],
    [
      {
        activeOperationId: null,
        policy: { channel: "stable", mode: "unknown" },
      },
    ],
    [{ activeOperationId: 42 }],
  ])("rejects invalid state %j", (input: unknown) => {
    expect(isUpdateState(input)).toBe(false);
  });

  it("requires a release version and a recognized policy in mutation responses", () => {
    expect(isCheckedUpdate({ version: "1.7.2", installable: true })).toBe(true);
    expect(isCheckedUpdate({ installable: true })).toBe(false);
    expect(isCheckedUpdate({ version: 1 })).toBe(false);
    expect(isUpdatePolicy({ channel: "stable", mode: "notify" })).toBe(true);
    expect(isUpdatePolicy({ mode: "notify" })).toBe(false);
  });

  it("accepts minimal receipts and legacy or interrupted operation details", () => {
    expect(isUpdateOperation({ id: "op-1", status: "running" })).toBe(true);
    expect(
      isUpdateOperation({ id: "op-1", status: "succeeded", log: "" }),
    ).toBe(true);
    expect(
      isUpdateOperation({
        id: "op-1",
        status: "failed",
        outcome: {
          application: "interrupted",
          updater: "not-confirmed",
          complete: false,
        },
        error: "Interrupted",
      }),
    ).toBe(true);
    expect(isUpdateOperation({ id: "op-1", status: "unconfirmed" })).toBe(true);
  });

  it("accepts an ingress migration result independently of the application update status", () => {
    const operation = { id: "op-1", status: "succeeded" };
    expect(
      isUpdateOperation({
        ...operation,
        ingressMigration: { status: "migrated", mode: "lan-https" },
      }),
    ).toBe(true);
    expect(
      isUpdateOperation({ ...operation, ingressMigration: { status: "failed" } }),
    ).toBe(true);
    expect(
      isUpdateOperation({ ...operation, ingressMigration: { status: "migrated" } }),
    ).toBe(false);
  });

  it.each([
    { status: "running" },
    { id: "", status: "running" },
    { id: "op-1", status: "unknown" },
    { id: "op-1", status: "succeeded", outcome: { complete: "false" } },
    { id: "op-1", status: "running", log: ["line"] },
  ])("rejects invalid operation %j", (input) => {
    expect(isUpdateOperation(input)).toBe(false);
  });
});
