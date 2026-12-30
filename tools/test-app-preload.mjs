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
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  let currentInput = input;
  let currentInit = init;
  for (let hops = 0; hops < 20; hops++) {
    const url = new URL(currentInput instanceof Request ? currentInput.url : currentInput);
    if (local.has(url.hostname)) {
      const mode = currentInit?.redirect ?? (currentInput instanceof Request ? currentInput.redirect : "follow");
      const response = await originalFetch(currentInput, {
        ...currentInit,
        redirect: mode === "error" ? "error" : "manual",
      });
      if (mode !== "follow" || !redirectStatuses.has(response.status)) return response;
      const location = response.headers.get("location");
      if (!location) return response;
      currentInput = new URL(location, url).href;
      currentInit = response.status === 303 ? { ...currentInit, method: "GET", body: undefined } : currentInit;
      continue;
    }
    if (url.hostname === "api.themoviedb.org") {
      const body = tmdbResponse(url);
      if (body) return Response.json(body);
      return refuse(url.hostname + url.pathname);
    }
    return refuse(url.hostname);
  }
  throw new Error("Too many redirects");
};

globalThis.WebSocket = class extends WebSocket {
  constructor(url, ...args) {
    const { hostname } = new URL(url);
    if (hostname === "fixture.invalid") super(`ws://${process.env.TEST_RELAY}`, ...args);
    else if (local.has(hostname)) super(url, ...args);
    else refuse(hostname);
  }
};
