import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { expect, test } from "vitest";
import { writeCredentials } from "../tools/ui-session-credentials.mjs";

const script = fileURLToPath(new URL("../tools/ui-session.mjs", import.meta.url));
const app = "http://127.0.0.1:3000";
const usage = "ui-session: Expected --app <loopback HTTP(S) origin> (--port <port> | --seed-only --credentials-out <path>) [--seed sample|many|none|shows|stats|unrated] with DATABASE_URL set\n";

test.each([
  ["--seed-only without --credentials-out", ["--seed-only"]],
  ["--credentials-out without --seed-only", ["--port", "3100", "--credentials-out", "credentials.json"]],
  ["--seed-only with --port", ["--seed-only", "--credentials-out", "credentials.json", "--port", "3100"]],
])("rejects %s with usage", (_description, flags) => {
  const result = spawnSync(process.execPath, [script, "--app", app, ...flags], {
    env: { NODE_ENV: "test" },
    encoding: "utf8",
    timeout: 5_000,
  });

  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(usage);
});

test("writes private JSON and refuses to overwrite it with a password-free error", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mytake-ui-session-"));
  const credentials = { email: "qa@example.test", password: "test-password", app };
  // A raw filesystem error would include this filename and expose the fixture password.
  const path = join(directory, `${credentials.password}.json`);
  const contents = `${JSON.stringify(credentials)}\n`;

  try {
    await writeCredentials(path, credentials);
    expect(await readFile(path, "utf8")).toBe(contents);
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    const failure = await writeCredentials(path, { ...credentials, email: "overwrite@example.test" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(inspect(failure)).not.toContain(credentials.password);
    expect(await readFile(path, "utf8")).toBe(contents);
    await expect(writeCredentials(join(directory, "missing", "credentials.json"), credentials))
      .rejects.toThrow("Could not write the credentials file");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
