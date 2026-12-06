// Start a signed-in proxy for ui-check with MyTake running locally and the dev DATABASE_URL in .env.
// node --env-file=.env tools/ui-session.mjs --app http://127.0.0.1:3000 --port 3100 [--seed sample|none]

import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { neon } from "@neondatabase/serverless";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-http";

function proxyHeaders(headers) {
  const forwarded = { ...headers };
  const connection = (headers.connection ?? "").toLowerCase().split(",").map((name) => name.trim());
  for (const name of ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
    "te", "trailer", "transfer-encoding", "upgrade", ...connection]) {
    delete forwarded[name];
  }
  return forwarded;
}

let failure = "Expected --app <loopback HTTP(S) origin> --port <port> [--seed sample|none] with DATABASE_URL set";
try {
  const { values } = parseArgs({
    options: {
      app: { type: "string" },
      port: { type: "string" },
      seed: { type: "string", default: "sample" },
    },
  });
  const app = URL.parse(values.app ?? "");
  const port = Number(values.port);
  if (!app || !["http:", "https:"].includes(app.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(app.hostname) || app.href !== `${app.origin}/` ||
      !Number.isInteger(port) || port < 1 || port > 65535 || !["sample", "none"].includes(values.seed)) {
    throw new Error();
  }

  const { DATABASE_URL } = process.env;
  failure = "DATABASE_URL must point to the dev database for both seed modes";
  if (!DATABASE_URL) throw new Error();
  const { user, entries } = createRequire(import.meta.url)("../lib/db/schema.ts");
  let sample = [];
  if (values.seed === "sample") {
    failure = "Could not read the sample library";
    ({ entries: sample } = JSON.parse(await readFile(new URL("../fixtures/sample-library.json", import.meta.url), "utf8")));
  }

  failure = "Could not sign up through the app";
  const name = `ui-${randomBytes(12).toString("hex")}`;
  const email = `${name}@example.test`;
  const password = randomBytes(32).toString("base64url");
  const signup = await postAuth("sign-up/email", { name, email, password });
  if (!signup.ok) {
    failure = `App sign-up returned HTTP ${signup.status}`;
    throw new Error();
  }

  failure = "Could not confirm the test account in the dev database";
  const signal = AbortSignal.timeout(10_000);
  const confirmDb = drizzle(neon(DATABASE_URL, { fetchOptions: { signal } }));
  while (true) {
    const [confirmed] = await confirmDb.update(user).set({ emailVerified: true })
      .where(eq(user.email, email)).returning({ id: user.id });
    if (confirmed) break;
    await delay(100, undefined, { signal });
  }

  failure = "Could not sign in through the app";
  const signin = await postAuth("sign-in/email", { email, password });
  if (!signin.ok) {
    failure = `App sign-in returned HTTP ${signin.status}`;
    throw new Error();
  }
  failure = "Sign-in did not return a user ID and session cookie";
  const userId = (await signin.json()).user?.id;
  const sessionCookie = signin.headers.getSetCookie()
    .map((header) => header.split(";", 1)[0])
    .find((cookie) => /^(?:__Secure-)?better-auth\.session_token=.+/.test(cookie));
  if (typeof userId !== "string" || !userId || !sessionCookie) throw new Error();

  if (sample.length) {
    failure = "Could not insert the sample library";
    const db = drizzle(neon(DATABASE_URL));
    await db.insert(entries).values(sample.map((entry) => ({ ...entry, userId })));
  }

  function postAuth(path, body) {
    return fetch(new URL(`/api/auth/${path}`, app), {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: app.origin },
      body: JSON.stringify(body),
      redirect: "error",
    });
  }

  const cookiePrefix = `${sessionCookie.split("=", 1)[0]}=`;
  const request = app.protocol === "https:" ? httpsRequest : httpRequest;
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const allowedOrigins = allowedHosts.map((host) => `http://${host}`);
  const server = createServer((req, res) => {
    const { host, origin } = req.headers;
    const safeMethod = ["GET", "HEAD", "OPTIONS"].includes(req.method);
    if (!allowedHosts.includes(host) || (!safeMethod && origin !== undefined && !allowedOrigins.includes(origin))) {
      res.writeHead(403).end("Forbidden");
      return;
    }

    const headers = proxyHeaders(req.headers);
    if (req.headers["transfer-encoding"]) headers["transfer-encoding"] = req.headers["transfer-encoding"];
    const cookies = (headers.cookie ?? "").split(";").map((cookie) => cookie.trim())
      .filter((cookie) => cookie && !cookie.startsWith(cookiePrefix));
    const upstream = request(app, {
      method: req.method,
      path: req.url,
      headers: {
        ...headers,
        cookie: [...cookies, sessionCookie].join("; "),
        host: app.host,
        origin: app.origin,
        "x-forwarded-host": app.host,
        "x-forwarded-port": app.port || (app.protocol === "https:" ? "443" : "80"),
        "x-forwarded-proto": app.protocol.slice(0, -1),
      },
    }, (reply) => {
      res.writeHead(reply.statusCode, proxyHeaders(reply.headers));
      reply.on("error", () => res.destroy());
      reply.pipe(res);
    });
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end("MyTake is unavailable");
    });
    req.on("error", () => upstream.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });

  // WebSocket upgrades (next dev's HMR socket: without it a dev page never hydrates), from this proxy's own pages
  // only, and without the session cookie.
  server.on("upgrade", (req, socket, head) => {
    const { host, origin } = req.headers;
    if (!allowedHosts.includes(host) || (origin !== undefined && !allowedOrigins.includes(origin))) {
      socket.destroy();
      return;
    }
    const headers = { ...req.headers };
    delete headers.cookie;
    const upstream = request(app, { method: req.method, path: req.url, headers: { ...headers, host: app.host, origin: app.origin } });
    upstream.on("upgrade", (reply, upstreamSocket, upstreamHead) => {
      const lines = [];
      for (let i = 0; i < reply.rawHeaders.length; i += 2) lines.push(`${reply.rawHeaders[i]}: ${reply.rawHeaders[i + 1]}`);
      socket.write(`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}\r\n${lines.join("\r\n")}\r\n\r\n`);
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.on("error", () => socket.destroy());
      socket.on("error", () => upstreamSocket.destroy());
      upstreamSocket.pipe(socket).pipe(upstreamSocket);
    });
    upstream.on("response", (reply) => {
      reply.resume();
      socket.end(`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}\r\n\r\n`);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    upstream.end();
  });

  failure = `Could not listen on 127.0.0.1:${port}`;
  await once(server.listen(port, "127.0.0.1"), "listening");
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => server.close());
  }
  console.log(`ui-session ready: http://127.0.0.1:${port} (${sample.length} entries)`);
} catch {
  console.error(`ui-session: ${failure}`);
  process.exitCode = 1;
}
