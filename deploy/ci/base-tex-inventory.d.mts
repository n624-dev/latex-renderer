import type {
  Architecture,
  Receipt,
} from "../scripts/ghcr-base-publication.mjs";

export type NativeReceipt = Pick<
  Receipt,
  "schema" | "validated" | "architecture" | "imageId" | "manifest"
>;
export interface BaseTexInventory {
  schema: 1;
  architecture: Architecture;
  imageId: string;
  manifestDigest: string;
  packages: { name: string; revision: string | null }[] | null;
  engines: {
    command: string;
    binary: string | null;
    banner: string | null;
    version: string | null;
    owners: string[];
    owner: string | null;
  }[];
}
export function baseTexIdentity(
  receipt: NativeReceipt,
): Omit<BaseTexInventory, "packages" | "engines">;
export function collectBaseTexInventory(
  receipt: NativeReceipt,
  run?: (program: string, args: string[], options: unknown) => string,
): BaseTexInventory;
export function parseBaseTexInventory(
  receipt: NativeReceipt,
  output: string | null,
): BaseTexInventory;
export function validateBaseTexInventory(
  value: unknown,
  receipt: NativeReceipt,
): BaseTexInventory;

export function isTexPackageName(value: unknown): value is string;
export function isTexRevision(value: unknown): value is string;
export function texPlatform(architecture: Architecture): string;
