import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

const migrationUrl = "postgresql://user:fixture-password@db.example.test/mytake";
const stagedUrl = "https://staged.example.test";
const projectLink = '{"projectId":"project_fixture","orgId":"org_fixture"}';

let temp: string;
let repo: string;
let bin: string;
let env: NodeJS.ProcessEnv;

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
}

function runDeploy(args: string[] = [], cwd = repo, executable = "./deploy") {
  const result = spawnSync(executable, args, { cwd, env, encoding: "utf8", timeout: 5_000 });
  expect(result.error).toBeUndefined();
  const output = result.stdout + result.stderr;
  expect(output).not.toContain("fixture-password");
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, output };
}

function calls() {
  const log = join(temp, "calls");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}

beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), "mytake-deploy-test-")));
  repo = join(temp, "repo");
  bin = join(temp, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  // The subprocess can only find these utilities and the fake service commands.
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
    DATABASE_URL_UNPOOLED: migrationUrl,
    DEPLOY_TEST_CALLS: join(temp, "calls"),
    DEPLOY_TEST_STAGE: join(temp, "stage"),
    DEPLOY_TEST_GMAIL_USER_TARGET: "Preview, Production",
    DEPLOY_TEST_GMAIL_APP_PASSWORD_TARGET: "Production",
    DEPLOY_TEST_CRON_SECRET_TARGET: "Production",
  };

  writeFileSync(join(bin, "npm"), `#!/usr/bin/env bash
printf '%s\\n' "npm $*" >> "$DEPLOY_TEST_CALLS"
if [[ "$MIGRATION_FAIL" == 1 ]]; then
  printf '%s\\n' "$DATABASE_URL_UNPOOLED" >&2
  exit 37
fi
`, { mode: 0o755 });
  writeFileSync(join(bin, "vercel"), `#!/usr/bin/env bash
set -e
printf '%s\\n' "vercel $*" >> "$DEPLOY_TEST_CALLS"
[[ -z "$DATABASE_URL_UNPOOLED" ]]
if [[ $1 == env ]]; then
  [[ $# == 3 && $2 == ls && $3 == production ]]
  printf ' %-32s %-24s %-10s %-24s %s\\n' \\
    name value type environments created \\
    GMAIL_USER fixture@example.test Config "$DEPLOY_TEST_GMAIL_USER_TARGET" '1d ago' \\
    GMAIL_APP_PASSWORD fixture-mail-value Config "$DEPLOY_TEST_GMAIL_APP_PASSWORD_TARGET" '1d ago' \\
    GMAIL_USER_EXTRA Hidden Secret Production '1d ago' \\
    GMAIL_APP_PASSWORD_EXTRA Hidden Secret Production '1d ago'
  if [[ -n "$DEPLOY_TEST_CRON_SECRET_TARGET" ]]; then
    printf ' %-32s %-24s %-10s %-24s %s\\n' CRON_SECRET Hidden Secret "$DEPLOY_TEST_CRON_SECRET_TARGET" '1d ago'
  fi
  for name in HEALTHCHECKS_PING_KEY SELF_TEST_EMAIL SELF_TEST_PASSWORD; do
    if [[ "$name" != "$DEPLOY_TEST_MISSING_ALERT" ]]; then
      printf ' %-32s %-24s %-10s %-24s %s\\n' "$name" Hidden Secret Production '1d ago'
    fi
  done
  if [[ "$DEPLOY_TEST_ENV_FAIL" == 1 ]]; then
    printf '%s\\n' 'fixture Vercel diagnostic' >&2
    exit 38
  fi
elif [[ $1 == deploy ]]; then
  printf '%s\\n' "$PWD" > "$DEPLOY_TEST_STAGE"
  [[ $(< tracked.txt) == tracked ]]
  [[ $(< .vercel/project.json) == '${projectLink}' ]]
  [[ ! -e .git && ! -e .env.local && ! -e .vercel/local-cache ]]
  [[ "$UPLOAD_FAIL" != 1 ]]
  printf '%s\\n' '${stagedUrl}'
elif [[ $1 == api ]]; then
  printf '%s\\n' '{"id":"dpl_fixture","projectId":"project_fixture","ownerId":"org_fixture","target":"production"}'
fi
`, { mode: 0o755 });

  git("init", "--quiet", "--template=");
  copyFileSync(new URL("../deploy", import.meta.url), join(repo, "deploy"));
  writeFileSync(join(repo, "tracked.txt"), "tracked\n");
  writeFileSync(join(repo, ".gitignore"), ".vercel/\n.env*\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "Deploy fixture");
  mkdirSync(join(repo, ".vercel"));
  writeFileSync(join(repo, ".vercel", "project.json"), projectLink);
});

afterEach(() => rmSync(temp, { recursive: true, force: true }));

test.each([
  ["dirty tree", () => writeFileSync(join(repo, "tracked.txt"), "changed"), /working tree.*clean/i],
  ["untracked file", () => writeFileSync(join(repo, "local.txt"), "local"), /working tree.*clean/i],
  ["unset migration URL", () => { delete env.DATABASE_URL_UNPOOLED; }, /DATABASE_URL_UNPOOLED.*set/i],
  ["empty migration URL", () => { env.DATABASE_URL_UNPOOLED = ""; }, /DATABASE_URL_UNPOOLED.*set/i],
  ["pooled migration URL", () => { env.DATABASE_URL_UNPOOLED = migrationUrl.replace("@db", "@db-pooler"); }, /-pooler/],
  ["missing Vercel CLI", () => rmSync(join(bin, "vercel")), /vercel.*PATH/i],
  ["missing project link", () => rmSync(join(repo, ".vercel", "project.json")), /vercel link/i],
] as const)("AC5 rejects %s before migration or upload", (_name, prepare, error) => {
  prepare();

  for (const args of [[], ["--dry-run"]]) {
    const result = runDeploy(args);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(error);
  }
  expect(calls()).toEqual([]);
});

test("AC5 dry-run prints the exact commit and plan without calling either service", () => {
  const sha = git("rev-parse", "HEAD");
  const result = runDeploy(["--dry-run"], join(repo, ".vercel"), "../deploy");

  expect(result.status, result.output).toBe(0);
  expect(result.stdout).toContain(sha);
  expect(result.stdout).toContain(`git archive ${sha}`);
  expect(result.stdout).toContain("npm run db:migrate");
  expect(result.stdout).toContain(`vercel deploy --prod --skip-domain --yes -m "gitCommitSha=${sha}"`);
  expect(calls()).toEqual([]);
});

test.each([
  ["GMAIL_USER", "Preview (Production)"],
  ["GMAIL_APP_PASSWORD", "Development"],
])("AC14 blocks migration and deployment when Production lacks %s", (name, targets) => {
  env["DEPLOY_TEST_" + name + "_TARGET"] = targets;

  const result = runDeploy();

  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/missing.*Production|Production.*missing/i);
  expect(result.stderr).toContain(name);
  expect(calls()).toEqual(["vercel env ls production"]);
});

test("AC13 blocks migration and deployment when CRON_SECRET is missing", () => {
  delete env.DEPLOY_TEST_CRON_SECRET_TARGET;

  const result = runDeploy();

  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("CRON_SECRET");
  expect(calls()).toEqual(["vercel env ls production"]);
});

test.each(["HEALTHCHECKS_PING_KEY", "SELF_TEST_EMAIL", "SELF_TEST_PASSWORD"])(
  "AC9 blocks migration and deployment when Production lacks %s",
  (name) => {
    env.DEPLOY_TEST_MISSING_ALERT = name;

    const result = runDeploy();

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(name);
    expect(calls()).toEqual(["vercel env ls production"]);
  },
);

test("checks the required Production names before migrating and deploying without printing values", () => {
  const result = runDeploy();

  expect(result.status, result.output).toBe(0);
  expect(calls()).toEqual([
    "vercel env ls production",
    "npm run db:migrate",
    expect.stringMatching(/^vercel deploy /),
  ]);
  expect(result.output).not.toContain("fixture@example.test");
  expect(result.output).not.toContain("fixture-mail-value");
});

test("AC14 blocks migration and deployment when the Production listing fails", () => {
  env.DEPLOY_TEST_ENV_FAIL = "1";

  const result = runDeploy();

  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/vercel env ls production.*failed/i);
  expect(result.output).not.toContain("fixture Vercel diagnostic");
  expect(result.output).not.toContain("fixture-mail-value");
  expect(calls()).toEqual(["vercel env ls production"]);
});

test("a failed migration stops deployment and keeps migration diagnostics private", () => {
  env.MIGRATION_FAIL = "1";

  const result = runDeploy();

  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/migration failed/i);
  expect(calls()).toEqual(["vercel env ls production", "npm run db:migrate"]);
});

test("a successful migration uploads the commit archive, then cleans up the staging directory", () => {
  const sha = git("rev-parse", "HEAD");
  writeFileSync(join(repo, ".env.local"), "fixture only\n");
  writeFileSync(join(repo, ".vercel", "local-cache"), "fixture only\n");

  const result = runDeploy();

  expect(result.status, result.output).toBe(0);
  expect(calls()).toEqual([
    "vercel env ls production",
    "npm run db:migrate",
    `vercel deploy --prod --skip-domain --yes -m gitCommitSha=${sha}`,
  ]);
  const stage = readFileSync(join(temp, "stage"), "utf8").trim();
  expect(stage).not.toBe(repo);
  expect(existsSync(stage)).toBe(false);
  expect(result.stdout).toContain(`Staged deployment: ${stagedUrl}`);
  expect(result.stdout).toContain(`./deploy --promote ${stagedUrl}`);
});

test("a failed upload cleans up staging without printing a promotion command", () => {
  env.UPLOAD_FAIL = "1";

  const result = runDeploy();

  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/deploy.*failed/i);
  const stage = readFileSync(join(temp, "stage"), "utf8").trim();
  expect(existsSync(stage)).toBe(false);
  expect(result.stdout).not.toContain("--promote");
});

test.each([true, false])("promotion checks the project and CLI without migrating (dry-run: %s)", (dryRun) => {
  writeFileSync(join(repo, "tracked.txt"), "changed");
  delete env.DATABASE_URL_UNPOOLED;

  const args = [...(dryRun ? ["--dry-run"] : []), "--promote", stagedUrl];
  const result = runDeploy(args);

  expect(result.status, result.output).toBe(0);
  if (dryRun) expect(result.stdout).toContain(`vercel promote ${stagedUrl}`);
  expect(calls()).toEqual(dryRun ? [] : ["vercel api /v13/deployments/staged.example.test --raw", "vercel promote dpl_fixture"]);
});

test.each([
  ["missing Vercel CLI", "bin/vercel", /vercel.*PATH/i],
  ["missing project link", "repo/.vercel/project.json", /vercel link/i],
] as const)("promotion dry-run rejects %s", (_name, path, error) => {
  rmSync(join(temp, path));

  const result = runDeploy(["--dry-run", "--promote", stagedUrl]);

  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(error);
  expect(calls()).toEqual([]);
});

test.each([["--promote"], ["--promote", "--dry-run"], ["--unknown"]].map((args) => ({ args })))(
  "rejects malformed arguments $args without calling either service", ({ args }) => {
    const result = runDeploy(args);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Usage:");
    expect(calls()).toEqual([]);
  },
);

test(".vercelignore excludes environment files and local artifacts", () => {
  const patterns = readFileSync(new URL("../.vercelignore", import.meta.url), "utf8").split("\n");
  expect(patterns).toEqual(expect.arrayContaining([".env*", ".next", "node_modules", "coverage", "ui-check"]));
});
