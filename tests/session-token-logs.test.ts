import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { formatWithOptions, inspect } from "node:util";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { getSignedInEmail, verifySession } from "../lib/dal";
import { getDb } from "../lib/db";
import { databaseErrorCode } from "../lib/db/errors";
import { proxy } from "../proxy";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));

const origin = "http://localhost:3000";
const secret = randomBytes(32).toString("hex");
const requestHeaders = new Headers();
const inspection = { depth: Infinity, showHidden: true, customInspect: false };

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://fixture@session-test.invalid/fixture");
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", secret);
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
});

afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await getDb().$client.end();
  vi.unstubAllEnvs();
});

test.each([
  ["DAL session", verifySession],
  ["DAL signed-in email", getSignedInEmail],
  ["proxy session", () => proxy(new NextRequest(origin, { headers: requestHeaders }))],
])("%s keeps failed query values out of errors and console output", async (_path, run) => {
  const token = randomUUID();
  const detail = randomUUID();
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  requestHeaders.set("cookie", `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`);

  const driverError = Object.assign(new Error(`Synthetic driver error ${detail}`, {
    cause: new Error(`Nested driver error ${detail}`),
  }), { code: "08006", detail });
  const query = vi.spyOn(getDb().$client, "query").mockRejectedValue(driverError);
  const consoleOutput: string[] = [];
  for (const method of Object.keys(console) as (keyof Console)[]) {
    if (method !== "Console" && typeof console[method] === "function") {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleOutput.push(formatWithOptions(inspection, ...args));
      });
    }
  }

  const failure = await run().then(() => null, (error: unknown) => error);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0].some((arg) => Array.isArray(arg) && arg.includes(token))).toBe(true);

  const output: [string, string][] = [["console", consoleOutput.join("\n")]];
  for (let error = failure, level = 0; error instanceof Error; error = error.cause, level++) {
    output.push(
      [`message at cause depth ${level}`, error.message],
      [`stack at cause depth ${level}`, error.stack ?? ""],
      [`own enumerable properties at cause depth ${level}`, inspect({ ...error }, inspection)],
      [`inspected error at cause depth ${level}`, inspect(error, inspection)],
    );
  }
  const leaks = output.filter(([, value]) => value.includes(token) || value.includes(detail));
  expect(leaks.map(([surface]) => surface)).toEqual([]);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).toMatchObject({ status: "INTERNAL_SERVER_ERROR", body: { code: "FAILED_TO_GET_SESSION" } });
  expect(databaseErrorCode((failure as Error).cause)).toBe("08006");
});
