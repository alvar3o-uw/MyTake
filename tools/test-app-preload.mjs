import { createRequire } from "node:module";
import { tmdbResponse } from "./test-catalogue.mjs";

// Next calls this loader during both config and server initialization. Keep the
// fork's explicit environment even when a local .env defines extra variables.
if (process.env.NODE_ENV === "production") {
  const require = createRequire(import.meta.url);
  const env = require("@next/env");
  require.cache[require.resolve("@next/env")].exports = {
    ...env,
    loadEnvConfig: () => ({ combinedEnv: process.env, loadedEnvFiles: [] }),
  };
}

export const unexpectedHosts = [];

function refuse(target) {
  unexpectedHosts.push(target);
  process.send?.({ unexpectedHost: target });
  throw new Error(`Unexpected destination: ${target}`);
}

const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (local.has(url.hostname)) return originalFetch(input, init);
  if (url.hostname === "api.themoviedb.org") {
    const body = tmdbResponse(url);
    if (body) return Response.json(body);
    return refuse(url.hostname + url.pathname);
  }
  return refuse(url.hostname);
};

globalThis.WebSocket = class extends WebSocket {
  constructor(url, ...args) {
    const { hostname } = new URL(url);
    if (hostname === "fixture.invalid") super(`ws://${process.env.TEST_RELAY}`, ...args);
    else if (local.has(hostname)) super(url, ...args);
    else refuse(hostname);
  }
};
