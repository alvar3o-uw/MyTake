import "./helpers/no-smtp";
import { createSignedInAccount } from "./helpers/session";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import * as authRoute from "../app/api/auth/[...all]/route";
import { GET as search } from "../app/api/search/route";
import { searchTitles } from "../lib/tmdb";

vi.hoisted(() => vi.stubEnv("NODE_ENV", "production"));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("../lib/tmdb", { spy: true });

const pg = new PGlite();
const db = drizzle(pg);
const origin = "https://mytake.example.test";
let requestHeaders: Headers;

describe("auth and search with Postgres", () => {
  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_URL", origin);
    vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
    vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
    vi.stubEnv("GMAIL_USER", "mailer@example.test");
    vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
    await migrate(db, { migrationsFolder: "drizzle" });
  });

  afterAll(async () => {
    if (!pg.closed) await pg.close();
    vi.unstubAllEnvs();
  });

  test("unknown GET and POST auth paths return 404 without creating rate-limit rows", async () => {
    const rowCount = () => pg.query("SELECT count(*)::int AS count FROM rate_limit");
    await expect(rowCount()).resolves.toMatchObject({ rows: [{ count: 0 }] });

    for (const method of ["GET", "POST"] as const) {
      const response = await authRoute[method](new Request(`${origin}/api/auth/does-not-exist`, {
        method,
        headers: { origin, "x-forwarded-for": "192.0.2.10" },
      }));
      expect(response.status).toBe(404);
      await expect.soft(rowCount()).resolves.toMatchObject({ rows: [{ count: 0 }] });
    }
  });

  test("search returns 401 when signed out and a private 503 when the session store is closed", async () => {
    const tmdb = vi.mocked(searchTitles).mockResolvedValue([]);
    const searchUrl = `${origin}/api/search?q=kite`;
    const signedOut = new Request(searchUrl);
    requestHeaders = signedOut.headers;
    expect((await search(signedOut)).status).toBe(401);

    const { cookie } = await createSignedInAccount(authRoute.POST, origin, db, {
      email: "search@example.test",
      headers: { "x-forwarded-for": "192.0.2.11" },
    });
    const signedIn = new Request(searchUrl, { headers: { cookie } });
    requestHeaders = signedIn.headers;
    const session = await authRoute.GET(new Request(`${origin}/api/auth/get-session`, { headers: requestHeaders }));
    expect(await session.json()).toMatchObject({ user: { email: "search@example.test" } });

    await pg.close();
    const response = await search(signedIn);
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "Search is down, try again" });
    expect(tmdb).not.toHaveBeenCalled();
  });
});

describe("deployment safeguards", () => {
  const stagedUrl = "https://staged.example.test";
  const unpooledUrl = "postgresql://user:fixture-password@db.example.test/mytake";
  const project = { projectId: "project_fixture", orgId: "team_fixture" };
  const deployment = { id: "dpl_fixture", projectId: project.projectId, ownerId: project.orgId, target: "production" };
  let temp: string;
  let repo: string;
  let env: NodeJS.ProcessEnv;

  function git(...args: string[]) {
    return execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  }

  function deploy(...args: string[]) {
    const result = spawnSync("./deploy", args, { cwd: repo, env, encoding: "utf8", timeout: 5_000 });
    expect(result.error).toBeUndefined();
    const output = result.stdout + result.stderr;
    expect(output).not.toContain("fixture-password");
    const calls = readFileSync(join(temp, "calls"), "utf8").trim();
    return { status: result.status, output, stdout: result.stdout, calls: calls ? calls.split("\n") : [] };
  }

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), "mytake-f2-"));
    repo = join(temp, "repo");
    const bin = join(temp, "bin");
    mkdirSync(join(repo, ".vercel"), { recursive: true });
    mkdirSync(bin);
    for (const command of ["bash", "cp", "dirname", "git", "mkdir", "mktemp", "rm", "tar"]) {
      const path = execFileSync("/bin/sh", ["-c", 'command -v "$1"', "sh", command], { encoding: "utf8" }).trim();
      symlinkSync(path, join(bin, command));
    }
    symlinkSync(process.execPath, join(bin, "node"));
    env = {
      NODE_ENV: "test",
      PATH: bin,
      TMPDIR: temp,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Deploy Test",
      GIT_AUTHOR_EMAIL: "deploy@example.test",
      GIT_COMMITTER_NAME: "Deploy Test",
      GIT_COMMITTER_EMAIL: "deploy@example.test",
      DATABASE_URL_UNPOOLED: unpooledUrl,
      DEPLOY_CALLS: join(temp, "calls"),
      DEPLOY_OUTPUT: stagedUrl,
      DEPLOY_INSPECTION: JSON.stringify(deployment),
    };
    writeFileSync(env.DEPLOY_CALLS!, "");
    writeFileSync(join(bin, "npm"), '#!/bin/bash\nprintf "%s\\n" "npm $*" >> "$DEPLOY_CALLS"\n', { mode: 0o755 });
    writeFileSync(join(bin, "vercel"), `#!/bin/bash
printf '%s\\n' "vercel $*" >> "$DEPLOY_CALLS"
case "$1" in
  api) printf '%s\\n' "$DEPLOY_INSPECTION" ;;
  deploy) printf '%s\\n' "$DEPLOY_OUTPUT" ;;
  env)
    [[ $# == 3 && $2 == ls && $3 == production ]] || exit 1
    printf ' %-24s    %-8s    %-8s    %-14s    %s\\n' \\
      name value type environments created \\
      GMAIL_USER Hidden Secret Production '1d ago' \\
      GMAIL_APP_PASSWORD Hidden Secret Production '1d ago' \\
      CRON_SECRET Hidden Secret Production '1d ago' \\
      HEALTHCHECKS_PING_KEY Hidden Secret Production '1d ago' \\
      SELF_TEST_EMAIL Hidden Secret Production '1d ago' \\
      SELF_TEST_PASSWORD Hidden Secret Production '1d ago'
    ;;
  promote) ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    copyFileSync(new URL("../deploy", import.meta.url), join(repo, "deploy"));
    copyFileSync(new URL("../.vercelignore", import.meta.url), join(repo, ".vercelignore"));
    writeFileSync(join(repo, ".gitignore"), ".vercel/\n");
    writeFileSync(join(repo, ".vercel", "project.json"), JSON.stringify(project));
    git("init", "--quiet", "--template=");
    git("add", ".");
    git("commit", "--quiet", "-m", "Deploy fixture");
  });

  afterEach(() => rmSync(temp, { recursive: true, force: true }));

  test.each(["VERCEL_ORG_ID", "VERCEL_PROJECT_ID"])("rejects conflicting %s before migration", (key) => {
    env[key] = "different";
    const result = deploy();
    expect(result.calls).toEqual([]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(key);
  });

  test.each([
    ['{"orgId":"team_fixture"}'],
    ['{"projectId":"project_fixture","orgId":""}'],
    ['not JSON'],
  ])("rejects an invalid project link (%s) before migration", (link) => {
    writeFileSync(join(repo, ".vercel", "project.json"), link);
    const result = deploy();
    expect(result.calls).toEqual([]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(".vercel/project.json");
  });

  test.each([
    { projectId: "project_other" },
    { ownerId: "team_other" },
    { target: "preview" },
    { ownerId: undefined },
  ])("refuses to promote after inspecting a deployment with %j", (override) => {
    env.DEPLOY_INSPECTION = JSON.stringify({ ...deployment, ...override });
    const result = deploy("--promote", stagedUrl);
    expect(result.calls).toEqual(["vercel api /v13/deployments/staged.example.test --raw --scope team_fixture"]);
    expect(result.status).not.toBe(0);
  });

  test("promotes the inspected production deployment by its ID", () => {
    const result = deploy("--promote", stagedUrl);
    expect(result.status, result.output).toBe(0);
    expect(result.calls).toEqual([
      "vercel api /v13/deployments/staged.example.test --raw --scope team_fixture",
      "vercel promote dpl_fixture --scope team_fixture",
    ]);
  });

  test.each([".env", ".env.local", ".env-backup", "fixtures/.env-backup"])(".vercelignore excludes %s", (path) => {
    expect(git("-c", "core.excludesFile=.vercelignore", "check-ignore", "--no-index", "--non-matching", "-v", "--", path))
      .toMatch(/^\.vercelignore:\d+:[^\t]+\t/);
  });

  test.each([
    '{ "url": "staged.example.test" }',
    '{ "url": "https://staged.example.test" }',
    '{ "deployment": { "url": "https://staged.example.test" } }',
    stagedUrl,
  ])("prints the staged HTTPS URL and promotion command for %s", (output) => {
    env.DEPLOY_OUTPUT = output;
    const result = deploy();
    expect(result.status, result.output).toBe(0);
    expect(result.stdout).toContain(`Staged deployment: ${stagedUrl}\n`);
    expect(result.stdout).toContain(`Promote with ./deploy --promote ${stagedUrl}\n`);
  });

  test.each([
    "deployment complete", "https://", '{ "url": "invalid" }', '{ "message": "https://staged.example.test" }',
    '{ "url": "http://staged.example.test" }',
  ])("rejects invalid deployment output %s", (output) => {
    env.DEPLOY_OUTPUT = output;
    const result = deploy();
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("deployment URL");
    expect(result.stdout).not.toContain("--promote");
  });

  test.each([
    ["database name", `${unpooledUrl}-pooler`, 0],
    ["hostname", unpooledUrl.replace("@db", "@db-pooler"), 1],
    ["invalid URL", "not-a-url:fixture-password", 1],
  ] as const)("dry-run checks the direct host with -pooler in the %s", (_name, url, status) => {
    env.DATABASE_URL_UNPOOLED = url;
    const result = deploy("--dry-run");
    expect(result.status, result.output).toBe(status);
    expect(result.calls).toEqual([]);
  });
});
