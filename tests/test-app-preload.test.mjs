import { expect, test, vi } from "vitest";

test("the preload blocks and records unknown hosts and TMDB routes", async () => {
  const originalFetch = globalThis.fetch;
  const originalSocket = globalThis.WebSocket;
  vi.stubEnv("TEST_RELAY", "127.0.0.1:3312");
  try {
    const { unexpectedHosts } = await import("../tools/test-app-preload.mjs");
    await expect(fetch("https://outside.invalid/data")).rejects.toThrow("Unexpected");
    await expect(fetch("https://api.themoviedb.org/3/unknown")).rejects.toThrow("Unexpected");
    expect(unexpectedHosts).toEqual(["outside.invalid", "api.themoviedb.org/3/unknown"]);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalSocket;
    vi.unstubAllEnvs();
  }
});
