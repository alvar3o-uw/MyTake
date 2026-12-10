// Start a signed-in proxy for ui-check with MyTake running locally and the dev DATABASE_URL in .env.
// node --env-file=.env tools/ui-session.mjs --app http://127.0.0.1:3000 --port 3100 [--seed sample|many|none]
// --seed many: the 12 sample entries plus 48 more (60 across films, TV and anime and every status, some Watching and
// Watched with no rating), for paging and the filters; it loads the library until every title is stored (none
// pending), so the first capture shows them all.

import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { neon } from "@neondatabase/serverless";
import { and, count, eq, isNull, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-http";

// More real TMDB titles for --seed many (only MyTake's own fields, as in the sample): films, TV and anime in turn.
const moreTitles = [
  ["movie", 769], ["tv", 1396], ["tv", 37854], ["movie", 603], ["tv", 1402], ["tv", 31910],
  ["movie", 155], ["tv", 66732], ["tv", 46260], ["movie", 274], ["tv", 1668], ["tv", 65930],
  ["movie", 13], ["tv", 2316], ["tv", 85937], ["movie", 278], ["tv", 60059], ["tv", 95479],
  ["movie", 238], ["tv", 100088], ["tv", 13916], ["movie", 496243], ["tv", 87108], ["tv", 31911],
  ["movie", 27205], ["tv", 70523], ["tv", 30984], ["movie", 157336], ["tv", 1438], ["tv", 12971],
  ["movie", 120], ["tv", 60625], ["tv", 46298], ["movie", 105], ["tv", 76479], ["tv", 120089],
  ["movie", 862], ["tv", 82856], ["tv", 114410], ["movie", 438631], ["tv", 93405], ["tv", 63926],
  ["movie", 872585], ["tv", 119051], ["tv", 30991], ["movie", 545611], ["movie", 4935], ["movie", 8392],
];

/** Statuses in turn; every sixth Watching or Watched title has no rating, the rest 4.0 to 10.0. */
function moreEntries() {
  return moreTitles.map(([mediaType, tmdbId], index) => {
    const status = ["watched", "watched", "watching", "watchlist", "watched"][index % 5];
    const rating = status === "watchlist" || index % 6 === 5 ? null : 40 + ((index * 37) % 61);
    return { mediaType, tmdbId, status, rating, take: null };
  });
}

function proxyHeaders(headers) {
  const forwarded = { ...headers };
  const connection = (headers.connection ?? "").toLowerCase().split(",").map((name) => name.trim());
  for (const name of ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
    "te", "trailer", "transfer-encoding", "upgrade", ...connection]) {
    delete forwarded[name];
  }
  return forwarded;
}

let failure = "Expected --app <loopback HTTP(S) origin> --port <port> [--seed sample|many|none] with DATABASE_URL set";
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
      !Number.isInteger(port) || port < 1 || port > 65535 || !["sample", "many", "none"].includes(values.seed)) {
    throw new Error();
  }

  const { DATABASE_URL } = process.env;
  failure = "DATABASE_URL must point to the dev database for both seed modes";
  if (!DATABASE_URL) throw new Error();
  const { user, entries, titles } = createRequire(import.meta.url)("../lib/db/schema.ts");
  let sample = [];
  if (values.seed !== "none") {
    failure = "Could not read the sample library";
    ({ entries: sample } = JSON.parse(await readFile(new URL("../fixtures/sample-library.json", import.meta.url), "utf8")));
  }
  if (values.seed === "many") sample = [...sample, ...moreEntries()];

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

    // 60 titles can outrun a view's 2.5 s fill budget: views fill what's left after their reply, 8 at a time, so
    // load the library until none of this account's titles is missing or pending.
    if (values.seed === "many") {
      failure = "The library's titles were still pending after 40 loads";
      const titleJoin = and(eq(entries.mediaType, titles.mediaType), eq(entries.tmdbId, titles.tmdbId));
      for (let load = 0; ; load++) {
        const view = await fetch(new URL("/library", app), { headers: { cookie: sessionCookie }, redirect: "error" });
        await view.text();
        if (!view.ok) throw new Error();
        const [{ waiting }] = await db.select({ waiting: count() }).from(entries).leftJoin(titles, titleJoin)
          .where(and(eq(entries.userId, userId), or(isNull(titles.tmdbId), eq(titles.state, "pending"))));
        if (!waiting) break;
        if (load === 40) throw new Error();
        await delay(1000);
      }
    }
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
