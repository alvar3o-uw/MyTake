// Start a signed-in proxy for ui-check or seed a QA account with MyTake running locally and the dev DATABASE_URL in .env.
// node --env-file=.env tools/ui-session.mjs --app http://127.0.0.1:3000 --port 3100 [--seed sample|many|none|shows|stats|unrated]
// node --env-file=.env tools/ui-session.mjs --app http://127.0.0.1:3000 --seed-only --credentials-out <path> [--seed sample|many|none|shows|stats|unrated]
// Proxy runs delete their account on stop. Successful --seed-only runs keep theirs.
// node --env-file=.env tools/ui-session.mjs --clear-leftovers --host <dev database host>
// This permanently deletes all ui-session accounts, including those used by running proxies and --seed-only.
// --seed many: the 12 sample entries plus 48 more (60 across films, TV and anime and every status, some Watching and
// Watched with no rating), for paging and the filters; it loads the library until every title is stored (none
// pending), so the first capture shows them all.
// --seed shows: seven real TMDB shows for the show page's states (F5, F6), with episode ticks, episode and season
// ratings and favourites copied from TMDB's own episode lists (read with TMDB_READ_ACCESS_TOKEN, never printed).
// --seed stats: the shows above plus the sample's other titles (films, TV and anime, rated), for Account's stats (F7).
// --seed unrated: the sample library with every rating cleared, for Account's stats with entries but no ratings.
// Both load the library until every title is stored, as --seed many does, so the stats know each title's medium.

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
import { clearLeftovers, deleteAccount } from "./ui-session-cleanup.mjs";
import { credentialsWriteFailure, writeCredentials } from "./ui-session-credentials.mjs";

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

// --seed shows: each show's status and which aired regular episodes are ticked ("all", or season → last episode);
// F6: ticked episodes' ratings (season → ratings from E1, in tenths), and the favourite episode and season.
const shows = [
  // Watching, partly ticked (the main state): S1 complete, S2 up to E5; S1 rated 8.8; S3 not aired; one special.
  // F6: S1 and S2's ticked episodes rated (the approved sketch's figures), S2E4 the favourite episode, S1 the favourite
  // season; with a take, its card shows only the episode.
  { tmdbId: 95396, status: "watching", rating: 91, take: "Office satire that turns into a thriller. The finale had me shouting at the screen.",
    ticks: { 1: Infinity, 2: 5 }, seasonRating: [1, 88],
    episodeRatings: { 1: [82, 74, 68, 79, 85, 71, 90, 87, 98], 2: [80, 75, 88, 96, 82] },
    favouriteEpisode: [2, 4], favouriteSeason: 1 },
  // A new season: only S1 ticked, S2 aired since, so the nightly job moved it back from Watched to Watching with its
  // New Season notice.
  { tmdbId: 94605, status: "watching", sweepNewSeason: true, rating: 90,
    take: "The rare adaptation that made me care about a game I've never played.", ticks: { 1: Infinity } },
  // Watchlist, no ticks.
  { tmdbId: 26867, status: "watchlist", rating: null, take: null, ticks: {} },
  // An ended show, fully watched.
  { tmdbId: 1396, status: "watched", rating: 95, take: null, ticks: "all" },
  // One season ("Ep 3"), no specials.
  { tmdbId: 87108, status: "watching", rating: 88, take: null, ticks: { 1: 3 } },
  // Several seasons and no specials.
  { tmdbId: 66732, status: "watching", rating: 80, take: null, ticks: { 1: Infinity } },
  // F6: a 62-episode first season (the Ratings table wraps into columns of 25), E1–E40 ticked and rated across every
  // band, S1 rated 9.1; no take and no favourites, so its card shows "S1E4 · 10.0" then "Season 1 · 9.1" (no "Top").
  { tmdbId: 46298, status: "watching", rating: 87, take: null, ticks: { 1: 40 }, seasonRating: [1, 91],
    episodeRatings: { 1: Array.from({ length: 40 }, (_, index) => 45 + ((index * 37) % 56)) } },
];

/** A show's regular seasons from TMDB: ids, numbers and air dates of every episode. */
async function tmdbSeasons(tmdbId) {
  const headers = { Authorization: `Bearer ${process.env.TMDB_READ_ACCESS_TOKEN}` };
  const show = await (await fetch(`https://api.themoviedb.org/3/tv/${tmdbId}`, { headers })).json();
  const numbers = show.seasons.map((season) => season.season_number).filter((number) => number >= 1);
  const body = await (await fetch(
    `https://api.themoviedb.org/3/tv/${tmdbId}?append_to_response=${numbers.map((n) => `season/${n}`).join(",")}`,
    { headers },
  )).json();
  // An appended season's own id isn't reliable; the show's season list carries it.
  return numbers.map((number) => ({
    ...body[`season/${number}`], id: show.seasons.find((season) => season.season_number === number).id,
  }));
}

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

const seeds = ["sample", "many", "none", "shows", "stats", "unrated"];
let failure = `Expected --app <loopback HTTP(S) origin> (--port <port> | --seed-only --credentials-out <path>) [--seed ${seeds.join("|")}] with DATABASE_URL set`;
const { DATABASE_URL } = process.env;
let email;
let server;
let stopping = false;

async function stop(code, reason) {
  if (stopping) return;
  stopping = true;
  server?.close();
  try {
    const signal = AbortSignal.timeout(10_000);
    await deleteAccount(drizzle(neon(DATABASE_URL, { fetchOptions: { signal } })), email);
  } catch {
    reason = "Test account left behind. Run --clear-leftovers with --host.";
    code = 1;
  }
  if (reason) console.error(`ui-session: ${reason}`);
  // Upgraded HMR sockets can keep the proxy alive after close().
  process.exit(code);
}

async function run() {
  if (process.argv.includes("--clear-leftovers")) {
    failure = "Expected --clear-leftovers --host matching DATABASE_URL";
    const { values } = parseArgs({ options: {
      "clear-leftovers": { type: "boolean" },
      host: { type: "string" },
    } });
    const url = URL.parse(DATABASE_URL ?? "");
    if (!values["clear-leftovers"] || !values.host || !url || !["postgres:", "postgresql:"].includes(url.protocol)
      || url.hostname !== values.host || [...url.searchParams.keys()].some(key => /^host(addr)?$/i.test(key))) {
      throw new Error();
    }
    failure = "Could not delete leftover ui-session accounts";
    const removed = await clearLeftovers(drizzle(neon(DATABASE_URL)));
    console.log(`Deleted ${removed} ui-session accounts`);
    return;
  }
  const { values } = parseArgs({
    options: {
      app: { type: "string" },
      port: { type: "string" },
      seed: { type: "string", default: "sample" },
      "seed-only": { type: "boolean" },
      "credentials-out": { type: "string" },
    },
  });
  const app = URL.parse(values.app ?? "");
  const port = Number(values.port);
  const credentialsOut = values["credentials-out"];
  if (!app || !["http:", "https:"].includes(app.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(app.hostname) || app.href !== `${app.origin}/` ||
      !seeds.includes(values.seed)) {
    throw new Error();
  }
  if (values["seed-only"] ? !credentialsOut || values.port !== undefined
    : credentialsOut !== undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error();
  }

  failure = "DATABASE_URL must point to the dev database for both seed modes";
  if (!DATABASE_URL) throw new Error();
  const { user, entries, titles, episodeTicks, seasonRatings } = createRequire(import.meta.url)("../lib/db/schema.ts");
  let sample = [];
  const withShows = values.seed === "shows" || values.seed === "stats";
  if (withShows) {
    failure = `TMDB_READ_ACCESS_TOKEN must be set for --seed ${values.seed}`;
    if (!process.env.TMDB_READ_ACCESS_TOKEN) throw new Error();
    sample = shows.map(({ tmdbId, status, sweepNewSeason = null, rating, take }) =>
      ({ mediaType: "tv", tmdbId, status, sweepNewSeason, rating, take }));
  }
  if (!["shows", "none"].includes(values.seed)) {
    failure = "Could not read the sample library";
    const { entries: library } = JSON.parse(await readFile(new URL("../fixtures/sample-library.json", import.meta.url), "utf8"));
    const seeded = (entry) => sample.some(({ mediaType, tmdbId }) => mediaType === entry.mediaType && tmdbId === entry.tmdbId);
    sample = [...sample, ...library.filter((entry) => !seeded(entry))];
  }
  if (values.seed === "many") sample = [...sample, ...moreEntries()];
  if (values.seed === "unrated") sample = sample.map((entry) => ({ ...entry, rating: null }));

  failure = "Could not sign up through the app";
  const name = `ui-${randomBytes(12).toString("hex")}`;
  email = `${name}@example.test`;
  const password = randomBytes(32).toString("base64url");
  // Let signup settle before deleting so a late insert cannot recreate the account.
  let signingUp = true;
  let interrupted = false;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (signingUp) {
        if (!interrupted) setTimeout(() => stop(1), 10_000).unref();
        interrupted = true;
      } else {
        void stop(server?.listening ? 0 : 1);
      }
    });
  }
  const signup = await postAuth("sign-up/email", { name, email, password });
  signingUp = false;
  if (interrupted) return stop(1);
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
    const inserted = await db.insert(entries).values(sample.map((entry) => ({ ...entry, userId })))
      .returning({ id: entries.id, tmdbId: entries.tmdbId });

    if (withShows) {
      failure = "Could not seed the shows' ticks from TMDB";
      const today = new Date().toISOString().slice(0, 10);
      const verifiedAt = new Date();
      for (const show of shows) {
        const entryId = inserted.find(({ tmdbId }) => tmdbId === show.tmdbId).id;
        const seasons = await tmdbSeasons(show.tmdbId);
        const ticks = seasons.flatMap((season) => season.episodes
          .filter(({ season_number: s, episode_number: e, air_date: aired }) => aired && aired <= today
            && (show.ticks === "all" || e <= (show.ticks[s] ?? 0)))
          .map(({ id, season_number: seasonNumber, episode_number: episodeNumber }) => ({
            entryId, userId, tmdbEpisodeId: id, seasonNumber, episodeNumber, verifiedAt,
            rating: show.episodeRatings?.[seasonNumber]?.[episodeNumber - 1] ?? null,
          })));
        if (ticks.length) await db.insert(episodeTicks).values(ticks);
        if (show.seasonRating) {
          const [seasonNumber, rating] = show.seasonRating;
          const season = seasons.find(({ season_number: number }) => number === seasonNumber);
          await db.insert(seasonRatings).values({ entryId, userId, tmdbSeasonId: season.id, seasonNumber, verifiedAt, rating });
        }
        const favourites = {};
        if (show.favouriteEpisode) {
          const [seasonNumber, episodeNumber] = show.favouriteEpisode;
          const episode = seasons.find(({ season_number: number }) => number === seasonNumber).episodes
            .find(({ episode_number: number }) => number === episodeNumber);
          Object.assign(favourites, {
            favouriteEpisodeTmdbId: episode.id, favouriteEpisodeSeason: seasonNumber, favouriteEpisodeNumber: episodeNumber,
            favouriteEpisodeName: episode.name || null, favouriteEpisodeVerifiedAt: verifiedAt, favouriteEpisodeObservedAt: verifiedAt,
          });
        }
        if (show.favouriteSeason) {
          const season = seasons.find(({ season_number: number }) => number === show.favouriteSeason);
          Object.assign(favourites, {
            favouriteSeasonTmdbId: season.id, favouriteSeasonNumber: show.favouriteSeason,
            favouriteSeasonVerifiedAt: verifiedAt, favouriteSeasonObservedAt: verifiedAt,
          });
        }
        if (Object.keys(favourites).length) await db.update(entries).set(favourites).where(eq(entries.id, entryId));
      }
    }

    // 60 titles can outrun a view's 2.5 s fill budget: views fill what's left after their reply, 8 at a time, so
    // load the library until none of this account's titles is missing or pending.
    if (["many", "stats", "unrated"].includes(values.seed)) {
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

  if (values["seed-only"]) {
    failure = credentialsWriteFailure;
    await writeCredentials(credentialsOut, { email, password, app: app.origin });
    if (stopping) return;
    const outputPath = credentialsOut.replaceAll("\n", "\\n").replaceAll("\r", "\\r");
    console.log(`Seeded ${values.seed} for ${email}; credentials written to ${outputPath}`);
    return;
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
  if (stopping) return;
  server = createServer((req, res) => {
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
  if (stopping) return;
  console.log(`ui-session ready: http://127.0.0.1:${port} (${sample.length} entries)`);
}

try {
  await run();
} catch {
  if (email) await stop(1, failure);
  else console.error(`ui-session: ${failure}`);
  process.exitCode = 1;
}
