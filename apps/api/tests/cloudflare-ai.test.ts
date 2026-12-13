import assert from "node:assert/strict";
import test from "node:test";
import { cloudflareImageGeneration, CloudflareAiError } from "../src/services/cloudflare-ai.js";

test("Cloudflare HTTP errors include provider detail without leaking the API token", async () => {
  const originalFetch = globalThis.fetch;
  const apiToken = "test-cloudflare-secret";
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: false,
    errors: [{ code: 4000, message: `Prompt exceeds the model limit. token=${apiToken}` }],
  }), { status: 400 });

  try {
    await assert.rejects(cloudflareImageGeneration({
      accountId: "a".repeat(32),
      apiToken,
      model: "@cf/black-forest-labs/flux-1-schnell",
      prompt: "A shop owner smiling at her phone.",
    }), (error: unknown) =>
      error instanceof CloudflareAiError &&
      error.status === 400 &&
      /image model returned HTTP 400/.test(error.message) &&
      /Prompt exceeds the model limit/.test(error.message) &&
      !error.message.includes(apiToken),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

