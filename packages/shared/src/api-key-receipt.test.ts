import { expect, it } from "vitest";
import {
  ApiKeyReceiptUncertainError,
  readApiKeyReceipt,
} from "./api-key-receipt.js";

const guidance = "Identify the key, revoke it, and issue a fresh key.";
const read = async (response: Response): Promise<unknown> => {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
};

it.each([
  new Response('{"apiKey":"dummy-partial-value', { status: 201 }),
  Response.json({ id: "key_dummy" }, { status: 201 }),
  Response.json({ apiKey: " " }, { status: 201 }),
  new Response(null, { status: 408 }),
  Response.json({ message: "dummy-proxy-value" }, { status: 502 }),
])(
  "handles an unconfirmed credential receipt (HTTP $status)",
  async (response) => {
    const result = readApiKeyReceipt(Promise.resolve(response), read, guidance);
    await expect(result).rejects.toBeInstanceOf(ApiKeyReceiptUncertainError);
    await expect(result).rejects.toHaveProperty("message", guidance);
  },
);

it("preserves the response reader's rejection for a definite client error", async () => {
  await expect(
    readApiKeyReceipt(
      Promise.resolve(new Response(null, { status: 403 })),
      read,
      guidance,
    ),
  ).rejects.toThrow(/^HTTP 403$/);
});
