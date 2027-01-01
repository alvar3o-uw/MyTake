import { test as base, expect, type BrowserContext } from "playwright/test";

const port = Number(process.env.TEST_APP_PORT ?? 3310);
const controlPort = Number(process.env.TEST_APP_CONTROL_PORT ?? 3311);
const appOrigin = `http://127.0.0.1:${port}`;
const controlOrigin = `http://127.0.0.1:${controlPort}`;

const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type SeedEntry = {
  mediaType: "movie" | "tv";
  tmdbId: number;
  status: "watchlist" | "watching" | "watched";
  rating?: number | null;
};

export type SessionCookie = {
  name: string;
  value: string;
};

export type AccountResult = {
  email: string;
  password: string;
  cookie: SessionCookie;
};

type UnconfirmedAccount = {
  email: string;
  password: string;
  link: string;
};

type Fixtures = {
  createUnconfirmedAccount: () => Promise<UnconfirmedAccount>;
  createAccount: (entries?: SeedEntry[]) => Promise<AccountResult>;
  createDemo: () => Promise<{ cookie: SessionCookie }>;
  signInAs: (cookie: SessionCookie) => Promise<void>;
};

async function postControl<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${controlOrigin}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Control ${path} failed with ${response.status}`);
  }
  return response.json() as Promise<T>;
}

async function addSessionCookie(context: BrowserContext, cookie: SessionCookie) {
  await context.addCookies([
    {
      name: cookie.name,
      value: cookie.value,
      url: appOrigin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

export const test = base.extend<Fixtures>({
  createAccount: async ({}, provide) => {
    await provide((entries = []) => postControl<AccountResult>("/accounts", { entries }));
  },
  createUnconfirmedAccount: async ({}, provide) => {
    await provide(() => postControl<UnconfirmedAccount>("/unconfirmed-accounts", {}));
  },
  createDemo: async ({}, provide) => {
    await provide(() => postControl<{ cookie: SessionCookie }>("/demos", {}));
  },
  signInAs: async ({ context }, provide) => {
    await provide((cookie) => addSessionCookie(context, cookie));
  },
  page: async ({ context, page }, provide) => {
    const blockedRequests: string[] = [];
    const pageErrors: string[] = [];

    await context.route("**/*", async (route) => {
      const rawUrl = route.request().url();
      let allowed = false;
      try {
        const parsed = new URL(rawUrl);
        allowed =
          parsed.protocol === "data:" ||
          parsed.protocol === "blob:" ||
          parsed.protocol === "about:" ||
          localHosts.has(parsed.hostname);
      } catch {
        allowed = false;
      }
      if (allowed) {
        await route.continue();
      } else {
        blockedRequests.push(rawUrl);
        await route.abort("blockedbyclient");
      }
    });

    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });

    const beforeResponse = await fetch(`${controlOrigin}/problems`);
    expect(beforeResponse.ok, "Control /problems endpoint should answer before test").toBe(true);
    const before = (await beforeResponse.json()) as {
      unexpectedHosts: string[];
      relayErrors: string[];
    };

    await provide(page);

    const problemsResponse = await fetch(`${controlOrigin}/problems`);
    expect(problemsResponse.ok, "Control /problems endpoint should answer").toBe(true);
    const problems = (await problemsResponse.json()) as {
      unexpectedHosts: string[];
      relayErrors: string[];
    };
    expect(
      problems.unexpectedHosts.slice(before.unexpectedHosts.length),
      "Server contacted unexpected hosts during test",
    ).toEqual([]);
    expect(
      problems.relayErrors.slice(before.relayErrors.length),
      "Database relay reported errors during test",
    ).toEqual([]);
    expect(blockedRequests, "Browser attempted non-loopback requests").toEqual([]);
    expect(pageErrors, "Page threw uncaught errors").toEqual([]);
  },
});

export { expect };
