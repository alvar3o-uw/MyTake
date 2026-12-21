// The demo's screens (demo-account plan, slice 4): Try the Demo and its terms on the landing (hero and closing) and
// sign-in only while DEMO_ENABLED is "true" (AC17, AC18); pressing it posts to the demo endpoint and opens its
// redirectTo, busy with the label kept and Sign In locked, or shows the endpoint's message (AC1's view); the banner
// on signed-in pages for a demo user only (AC13), its Sign Up signing out first (AC14); Account's greyed forms and
// "Demo account" email (AC13); and the landing's Open Graph metadata and image (AC15).
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Landing } from "@/app/_landing/landing";
import { demoSwitch } from "@/app/_site/demo-switch";
import { DemoStatusProvider } from "@/app/_site/demo";
import { AccountScreen } from "@/app/account/account-screen";
import { SignedInTop } from "@/app/library/signed-in-top";
import type { LibraryItem } from "@/app/library/types";
import SignInPage from "@/app/sign-in/page";
import { signIn, signOut } from "@/lib/auth-client";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/library" }));
vi.mock("@/lib/auth-client", () => ({ signIn: vi.fn(), signUp: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/dal", () => ({ listSampleEntries: vi.fn(async () => []) }));

const TERMS = "A private demo for 24 hours. Add up to 30 titles; deleting one doesn't give it back.";
const HOUR = 3_600_000;
const MINUTE = 60_000;
const fetchMock = vi.fn<typeof fetch>();
const load = vi.fn(); // window.location.replace: a full page load
const into = vi.mocked(signIn);
const out = vi.mocked(signOut);

beforeEach(() => {
  router.replace.mockReset();
  fetchMock.mockReset();
  into.mockReset();
  out.mockReset();
  load.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("location", { ...window.location, replace: load });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const demoButtons = () => screen.queryAllByRole("button", { name: "Try the Demo" }) as HTMLButtonElement[];
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function renderLanding(switchOn: string | undefined) {
  if (switchOn !== undefined) vi.stubEnv("DEMO_ENABLED", switchOn);
  await act(async () => {
    render(<Landing sample={new Promise<LibraryItem[]>(() => {})} demo={demoSwitch(Promise.resolve({}))} />);
  });
}

async function renderSignIn(switchOn: string | undefined) {
  if (switchOn !== undefined) vi.stubEnv("DEMO_ENABLED", switchOn);
  await act(async () => {
    render(<SignInPage searchParams={Promise.resolve({})} />);
  });
}

// ---- AC17, AC18: the button and its terms, only while the switch is on ----

test("with DEMO_ENABLED \"true\", the landing shows Try the Demo with its terms under it, in the hero and the closing section (AC18)", async () => {
  await renderLanding("true");

  const buttons = demoButtons();
  expect(buttons).toHaveLength(2);
  const hero = screen.getByRole("heading", { level: 1 }).parentElement!;
  const closing = screen.getByRole("heading", { level: 2, name: "Start your own library." }).parentElement!;
  for (const [section, demo] of [[hero, buttons[0]], [closing, buttons[1]]] as const) {
    expect(section.contains(demo)).toBe(true);
    const terms = within(section).getByText(TERMS);
    // Under the button, and read with it.
    expect(demo.compareDocumentPosition(terms) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(demo.getAttribute("aria-describedby")).toBe(terms.id);
    // Under the Sign Up / Sign In row.
    const signUp = within(section).getByRole("link", { name: "Sign Up" });
    expect(signUp.compareDocumentPosition(demo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});

test("with DEMO_ENABLED \"true\", sign-in shows Try the Demo and its terms under \"New to MyTake? Sign Up\" (AC18)", async () => {
  await renderSignIn("true");

  const [demo] = demoButtons();
  expect(demoButtons()).toHaveLength(1);
  const switchLine = screen.getByText(/New to MyTake\?/);
  expect(switchLine.compareDocumentPosition(demo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const terms = screen.getByText(TERMS);
  expect(demo.compareDocumentPosition(terms) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test.each([undefined, "false", "1", "TRUE"])("with DEMO_ENABLED %s, neither the landing nor sign-in shows the button or its terms (AC17)", async (value) => {
  vi.stubEnv("DEMO_ENABLED", value as string);
  await renderLanding(undefined);
  expect(demoButtons()).toHaveLength(0);
  expect(screen.queryByText(TERMS)).toBeNull();

  document.body.innerHTML = "";
  await renderSignIn(undefined);
  expect(demoButtons()).toHaveLength(0);
  expect(screen.queryByText(TERMS)).toBeNull();
  expect(button("Sign In").disabled).toBe(false);
});

// ---- AC1's view: posting, busy, error ----

test("pressing Try the Demo posts to /api/auth/demo and opens the redirectTo it answers (AC1)", async () => {
  fetchMock.mockResolvedValue(reply(200, { redirectTo: "/library" }));
  await renderLanding("true");

  await userEvent.setup().click(demoButtons()[0]);

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/auth/demo");
  expect(init?.method).toBe("POST");
  expect(load).toHaveBeenCalledWith("/library");
});

test("while the demo starts, Try the Demo is busy with its label kept and locked, and the Sign In form is locked too (AC1)", async () => {
  fetchMock.mockReturnValue(new Promise(() => {}));
  await renderSignIn("true");
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: "Email" }), "name@example.com");

  await user.click(demoButtons()[0]);

  const demo = button("Try the Demo");
  expect(demo.getAttribute("aria-busy")).toBe("true");
  expect(demo.disabled).toBe(true);
  expect(demo.textContent).toContain("Try the Demo");
  expect(button("Sign In").disabled).toBe(true);
  expect((screen.getByRole("textbox", { name: "Email" }) as HTMLInputElement).readOnly).toBe(true);
  // A second press sends nothing more.
  await user.click(demo);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(load).not.toHaveBeenCalled();
});

test("while Sign In submits, Try the Demo is locked", async () => {
  into.mockReturnValue(new Promise(() => {}) as never);
  await renderSignIn("true");
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: "Email" }), "name@example.com");
  await user.type(screen.getByLabelText("Password"), "a password");

  await user.click(button("Sign In"));

  expect(button("Try the Demo").disabled).toBe(true);
  await user.click(button("Try the Demo"));
  expect(fetchMock).not.toHaveBeenCalled();
});

test("a refused start shows the endpoint's message in an alert under the button, and both forms work again (AC1)", async () => {
  fetchMock.mockResolvedValue(reply(503, { message: "Demo is busy, try again later" }));
  await renderSignIn("true");

  await userEvent.setup().click(demoButtons()[0]);

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Demo is busy, try again later");
  const demo = button("Try the Demo");
  expect(demo.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.activeElement).toBe(alert);
  expect(demo.disabled).toBe(false);
  expect(demo.getAttribute("aria-busy")).toBeNull();
  expect(button("Sign In").disabled).toBe(false);
  expect(load).not.toHaveBeenCalled();
});

test("a 404 (the demo switched off while the page was open) says the demo is off, not the endpoint's \"Not Found\"", async () => {
  fetchMock.mockResolvedValue(reply(404, { message: "Not Found" }));
  await renderLanding("true");

  await userEvent.setup().click(demoButtons()[0]);

  expect((await screen.findByRole("alert")).textContent).toBe("The demo is off right now. Try again later.");
  expect(demoButtons()[0].disabled).toBe(false);
});

test("a start that never reaches the server says to check the connection", async () => {
  fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
  await renderLanding("true");

  await userEvent.setup().click(demoButtons()[1]);

  expect((await screen.findByRole("alert")).textContent).toBe("Couldn't start the demo. Check your connection and try again.");
  expect(demoButtons()[1].disabled).toBe(false);
});

// ---- AC13, AC14: the banner ----

async function renderTop(status: { endsAt: number; addsLeft: number } | null) {
  await act(async () => {
    render(
      <DemoStatusProvider status={Promise.resolve(status)}>
        <SignedInTop here="/account" />
      </DemoStatusProvider>,
    );
  });
}

const banner = () => screen.queryByRole("region", { name: "Demo account" });

test("a demo user's signed-in page opens with the banner: hours left, adds left and Sign Up (AC13)", async () => {
  await renderTop({ endsAt: Date.now() + 23 * HOUR + 40 * MINUTE, addsLeft: 30 });

  const bar = banner()!;
  expect(bar.textContent).toBe("Demo account. Private to you, ends in 23 h. 30 of 30 adds left.Sign Up");
  expect(within(bar).getByRole("button", { name: "Sign Up" })).toBeTruthy();
  // Above the top bar.
  expect(bar.compareDocumentPosition(screen.getByRole("banner")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("under an hour, the banner counts minutes; with every add used, 0 of 30 (AC13)", async () => {
  await renderTop({ endsAt: Date.now() + 45 * MINUTE + 20_000, addsLeft: 0 });

  expect(banner()!.textContent).toBe("Demo account. Private to you, ends in 45 min. 0 of 30 adds left.Sign Up");
});

test("a real user's pages have no banner (AC13)", async () => {
  await renderTop(null);

  expect(banner()).toBeNull();
  expect(screen.getByRole("banner")).toBeTruthy();
});

test("the banner's Sign Up signs out first, then goes to /sign-up (AC14)", async () => {
  let signedOut!: (value: unknown) => void;
  out.mockReturnValue(new Promise((resolve) => { signedOut = resolve; }) as never);
  await renderTop({ endsAt: Date.now() + 5 * HOUR, addsLeft: 12 });
  const user = userEvent.setup();

  await user.click(within(banner()!).getByRole("button", { name: "Sign Up" }));
  expect(out).toHaveBeenCalledTimes(1);
  expect(router.replace).not.toHaveBeenCalled();

  await act(async () => signedOut({ data: { success: true }, error: null }));
  expect(router.replace).toHaveBeenCalledWith("/sign-up");
});

// ---- AC13: Account ----

async function renderAccount(status: { endsAt: number; addsLeft: number } | null, email: string) {
  const demo = Promise.resolve(status);
  await act(async () => {
    render(
      <DemoStatusProvider status={demo}>
        <AccountScreen
          email={Promise.resolve(email)}
          demo={demo}
          stats={new Promise(() => {})}
          names={new Promise(() => {})}
        />
      </DemoStatusProvider>,
    );
  });
}

test("a demo's Account greys out Change Password and Delete Account with \"Not available in the demo\", and its email reads \"Demo account\" (AC13)", async () => {
  await renderAccount({ endsAt: Date.now() + 20 * HOUR, addsLeft: 30 }, "demo-0b1c@demo.invalid");

  const main = screen.getByRole("main");
  expect(within(main).queryByText("demo-0b1c@demo.invalid")).toBeNull();
  expect(within(main).getByText("Demo account").tagName).toBe("DD");
  for (const name of ["Change Password", "Delete Account"]) {
    const section = within(main).getByRole("region", { name });
    expect(within(section).getByText("Not available in the demo")).toBeTruthy();
    // Off however it's done (a disabled fieldset turns off what it holds without setting each one's attribute).
    expect(within(section).getByRole("button", { name }).matches(":disabled")).toBe(true);
    for (const field of section.querySelectorAll("input")) expect(field.matches(":disabled")).toBe(true);
  }
  expect(banner()).toBeTruthy();
});

test("a real user's Account keeps its email and both forms enabled, with no demo line (AC13)", async () => {
  await renderAccount(null, "name@example.com");

  const main = screen.getByRole("main");
  expect(within(main).getByText("name@example.com")).toBeTruthy();
  expect(within(main).queryByText("Not available in the demo")).toBeNull();
  expect(button("Change Password").matches(":disabled")).toBe(false);
  expect(button("Delete Account").matches(":disabled")).toBe(false);
  for (const field of main.querySelectorAll("input")) expect(field.matches(":disabled")).toBe(false);
  expect(banner()).toBeNull();
});

// ---- AC15: the landing's metadata and Open Graph image ----

test("/ serves an Open Graph title and description beside its image (AC15)", async () => {
  const { metadata } = await import("@/app/page");
  const og = metadata.openGraph as { title?: string; description?: string; type?: string };
  expect(og.title).toBe(metadata.title);
  expect(og.description).toBe(metadata.description);
  expect(og.title).toMatch(/MyTake/);
  expect(og.description).toBeTruthy();
  expect((metadata.twitter as { card?: string })?.card).toBe("summary_large_image");

  // The image itself (1200x630, its alt, drawn at build) is tests/og-image.test.ts's.
});
