// With MyTake running locally, start a signed-in proxy for ui-check:
// node --env-file=.env tools/ui-session.mjs --app http://127.0.0.1:3000 --port 3100 [--seed sample|none]

import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { neon } from "@neondatabase/serverless";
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

let failure = "Expected --app <loopback HTTP(S) origin> --port <port> [--seed sample|none]";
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
  let sample = [];
  if (values.seed === "sample") {
    failure = "Sample seeding requires DATABASE_URL";
    if (!DATABASE_URL) throw new Error();
    failure = "Could not read the sample library";
    ({ entries: sample } = JSON.parse(await readFile(new URL("../fixtures/sample-library.json", import.meta.url), "utf8")));
  }

  failure = "Could not sign up through the app";
  const name = `ui-${randomBytes(12).toString("hex")}`;
  const email = `${name}@example.test`;
  const signup = await fetch(new URL("/api/auth/sign-up/email", app), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: app.origin },
    body: JSON.stringify({ name, email, password: randomBytes(32).toString("base64url") }),
    redirect: "error",
  });
  if (!signup.ok) {
    failure = `App sign-up returned HTTP ${signup.status}`;
    throw new Error();
  }
  failure = "Sign-up did not return a user ID and session cookie";
  const userId = (await signup.json()).user?.id;
  const sessionCookie = signup.headers.getSetCookie()
    .map((header) => header.split(";", 1)[0])
    .find((cookie) => /^(?:__Secure-)?better-auth\.session_token=.+/.test(cookie));
  if (typeof userId !== "string" || !userId || !sessionCookie) throw new Error();

  if (sample.length) {
    failure = "Could not insert the sample library";
    const { entries } = createRequire(import.meta.url)("../lib/db/schema.ts");
    const db = drizzle(neon(DATABASE_URL));
    await db.insert(entries).values(sample.map((entry) => ({ ...entry, userId })));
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

  failure = `Could not listen on 127.0.0.1:${port}`;
  await once(server.listen(port, "127.0.0.1"), "listening");
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => server.close());
  }
  console.log(`ui-session ready: http://127.0.0.1:${port} (account ${email}, ${sample.length} entries)`);
} catch {
  console.error(`ui-session: ${failure}`);
  process.exitCode = 1;
}
