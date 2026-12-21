// Slice 4's review fixes (demo-account review, Part B 1–6 and Part A): the banner at and past the deadline (ended,
// Sign Up and Try Again, the page behind it off), one pending start across the landing's two buttons, the banner's
// wrapping phrases, the busy cue (stays at least 400 ms once shown, stationary after a keyboard press), Sign Up's
// pending cue, the confirm page's demo label, and one add limit for the enforcement and its display.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Landing } from "@/app/_landing/landing";
import { DemoStatusProvider } from "@/app/_site/demo";
import { demoSwitch } from "@/app/_site/demo-switch";
import ConfirmEmailPage from "@/app/confirm-email/page";
import { SignedInTop } from "@/app/library/signed-in-top";
import type { LibraryItem } from "@/app/library/types";
import { signOut } from "@/lib/auth-client";
import { getSignedInEmail } from "@/lib/dal";
import { DEMO_ADD_LIMIT } from "@/lib/demo-path";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/library" }));
vi.mock("@/lib/auth-client", () => ({
  signIn: vi.fn(), signUp: vi.fn(), signOut: vi.fn(), confirmEmail: vi.fn(), getLiveSession: vi.fn(),
}));
vi.mock("@/lib/dal", () => ({ getSignedInEmail: vi.fn() }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const fetchMock = vi.fn<typeof fetch>();
const load = vi.fn(); // window.location.replace: a full page load
const out = vi.mocked(signOut);

beforeEach(() => {
  router.replace.mockReset();
  fetchMock.mockReset();
  out.mockReset();
  load.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("location", { ...window.location, replace: load });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const banner = () => screen.getByRole("region", { name: "Demo account" });
const spinnerIn = (element: Element) => element.querySelector<SVGElement>('[data-slot="spinner"]');

async function renderTop(status: { endsAt: number; addsLeft: number }) {
  await act(async () => {
    render(
      <DemoStatusProvider status={Promise.resolve(status)}>
        <SignedInTop here="/library" />
        <main><button type="button">Save Changes</button></main>
      </DemoStatusProvider>,
    );
  });
}

// ---- B1: the banner at the deadline ----

test("at the deadline the banner says the demo has ended, with Sign Up and Try Again, never \"1 min\" (B1)", async () => {
  await renderTop({ endsAt: Date.now(), addsLeft: 12 });

  const bar = banner();
  expect(bar.textContent).toContain("Demo ended.");
  expect(bar.textContent).not.toMatch(/ends in|min/);
  expect(within(bar).getByRole("button", { name: "Sign Up" })).toBeTruthy();
  expect(within(bar).getByRole("button", { name: "Try Again" })).toBeTruthy();
  // The page behind it no longer offers its controls.
  expect(screen.getByRole("banner").hasAttribute("inert")).toBe(true);
  expect(screen.getByRole("main", { hidden: true }).hasAttribute("inert")).toBe(true);
});

test("the countdown ends on its own while the page is open (B1)", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  await renderTop({ endsAt: Date.now() + 30_000, addsLeft: 3 });
  expect(banner().textContent).toContain("ends in 1 min");

  await act(async () => { vi.advanceTimersByTime(31_000); });

  expect(banner().textContent).toContain("Demo ended.");
  expect(banner().textContent).not.toContain("1 min");
});

test("a tab coming back after the deadline rechecks the clock at once (B1)", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await renderTop({ endsAt: Date.now() + 5 * MINUTE, addsLeft: 3 });
  expect(banner().textContent).toContain("ends in 5 min");

  vi.setSystemTime(Date.now() + 10 * MINUTE); // hidden meanwhile: no interval ran
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });

  expect(banner().textContent).toContain("Demo ended.");
});

test("Try Again in the ended banner starts a fresh demo as the landing's button does (B1)", async () => {
  fetchMock.mockResolvedValue(reply(200, { redirectTo: "/library" }));
  await renderTop({ endsAt: Date.now() - HOUR, addsLeft: 0 });

  await userEvent.setup().click(within(banner()).getByRole("button", { name: "Try Again" }));

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0][0])).toBe("/api/auth/demo");
  expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
  expect(load).toHaveBeenCalledWith("/library");
});

// ---- B2: one pending start across the landing's two buttons ----

async function renderLanding() {
  vi.stubEnv("DEMO_ENABLED", "true");
  await act(async () => {
    render(<Landing sample={new Promise<LibraryItem[]>(() => {})} demo={demoSwitch(Promise.resolve({}))} />);
  });
}

test("while one landing button's start is pending, the other is locked and sends nothing (B2)", async () => {
  fetchMock.mockReturnValue(new Promise(() => {}));
  await renderLanding();
  const [hero, closing] = screen.getAllByRole("button", { name: "Try the Demo" }) as HTMLButtonElement[];
  const user = userEvent.setup();

  await user.click(hero);

  expect(hero.getAttribute("aria-busy")).toBe("true");
  expect(closing.disabled).toBe(true);
  expect(closing.getAttribute("aria-busy")).toBeNull();
  await user.click(closing);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("a refused start's message shows beside the button that was pressed, and both work again (B2)", async () => {
  fetchMock.mockResolvedValue(reply(503, { message: "Demo is busy, try again later" }));
  await renderLanding();
  const [hero, closing] = screen.getAllByRole("button", { name: "Try the Demo" }) as HTMLButtonElement[];

  await userEvent.setup().click(closing);

  const alert = await screen.findByRole("alert");
  expect(closing.closest(".demo-try")!.contains(alert)).toBe(true);
  expect(hero.closest(".demo-try")!.contains(alert)).toBe(false);
  expect(hero.disabled).toBe(false);
  expect(closing.disabled).toBe(false);
});

// ---- B4: phrases that don't split ----

test("the banner keeps its time phrase and its add count each in one unbreakable piece (B4)", async () => {
  await renderTop({ endsAt: Date.now() + 23 * HOUR + 10 * MINUTE, addsLeft: 30 });

  for (const phrase of ["ends in 23 h", `30 of ${DEMO_ADD_LIMIT} adds left`]) {
    const piece = within(banner()).getByText(phrase);
    expect(piece.classList.contains("demo-keep")).toBe(true);
  }
});

// ---- B5: the busy cue ----

test("once the spinner shows it stays at least 400 ms, the button busy with its label, even if the reply comes first (B5)", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  fetchMock.mockImplementation(() => new Promise((resolve) => {
    setTimeout(() => resolve(reply(503, { message: "Demo is busy, try again later" })), 250);
  }));
  await renderLanding();
  const [hero] = screen.getAllByRole("button", { name: "Try the Demo" });

  await act(async () => { fireEvent.click(hero, { detail: 1 }); });
  await act(async () => { vi.advanceTimersByTime(210); });
  expect(spinnerIn(hero)).not.toBeNull();
  expect(hero.textContent).toContain("Try the Demo");

  await act(async () => { vi.advanceTimersByTime(100); }); // the reply is in (250 ms)
  expect(spinnerIn(hero)).not.toBeNull();
  expect(hero.getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByRole("alert")).toBeNull();

  await act(async () => { vi.advanceTimersByTime(400); }); // shown at 200 ms, so gone after 600 ms
  await act(async () => { vi.advanceTimersByTime(50); });
  expect(spinnerIn(hero)).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe("Demo is busy, try again later");
});

test("after a keyboard press the busy cue stands still; after a pointer press it spins (B5)", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  fetchMock.mockReturnValue(new Promise(() => {}));
  await renderLanding();
  const [hero, closing] = screen.getAllByRole("button", { name: "Try the Demo" });

  // A key press on a button fires its click with detail 0.
  await act(async () => { fireEvent.click(hero, { detail: 0 }); });
  await act(async () => { vi.advanceTimersByTime(250); });
  expect(spinnerIn(hero)!.style.animation).toBe("none");
  expect(spinnerIn(closing)).toBeNull();
});

test("a pointer press keeps the spinning cue", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  fetchMock.mockReturnValue(new Promise(() => {}));
  await renderLanding();
  const [hero] = screen.getAllByRole("button", { name: "Try the Demo" });

  await act(async () => { fireEvent.click(hero, { detail: 1 }); });
  await act(async () => { vi.advanceTimersByTime(250); });
  expect(spinnerIn(hero)!.style.animation).toBe("");
});

// ---- B6: Sign Up while signing out ----

test("while signing out, the banner's Sign Up is disabled with a stationary busy cue, its label kept (B6)", async () => {
  out.mockReturnValue(new Promise(() => {}) as never);
  await renderTop({ endsAt: Date.now() + 5 * HOUR, addsLeft: 12 });
  const signUp = within(banner()).getByRole("button", { name: "Sign Up" }) as HTMLButtonElement;

  await userEvent.setup().click(signUp);

  expect(signUp.disabled).toBe(true);
  expect(signUp.getAttribute("aria-busy")).toBe("true");
  expect(signUp.textContent).toContain("Sign Up");
  expect(spinnerIn(signUp)!.style.animation).toBe("none");
});

test("a failed sign-out from the banner shows the inline retry message and Sign Up works again (B6)", async () => {
  out.mockResolvedValue({ data: null, error: { status: 500, message: "Failed" } } as never);
  await renderTop({ endsAt: Date.now() + 5 * HOUR, addsLeft: 12 });
  const signUp = within(banner()).getByRole("button", { name: "Sign Up" }) as HTMLButtonElement;

  await userEvent.setup().click(signUp);

  expect((await screen.findByRole("alert")).textContent).toBe("Couldn't sign out. Try again.");
  expect(signUp.disabled).toBe(false);
  expect(spinnerIn(signUp)).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();
});

// ---- Part A: the confirm page names a demo by its label ----

const part = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const TOKEN = `${part({ alg: "HS256", typ: "JWT" })}.${part({ email: "new@example.com", userId: "u1", exp: 4102444800 })}.${part("x")}`;

test("signed in as a demo, the confirm page's notice says \"Demo account\", never the @demo.invalid address", async () => {
  vi.mocked(getSignedInEmail).mockResolvedValue("demo-0b1c@demo.invalid");
  window.history.replaceState(null, "", `/confirm-email#token=${TOKEN}`);
  await act(async () => {
    render(<ConfirmEmailPage />);
  });

  expect(screen.getByText(/You're signed in as Demo account\./)).toBeTruthy();
  expect(document.body.innerHTML).not.toContain("demo.invalid");
});

// ---- Part A: one add limit ----

test("the banner and the terms show the one exported add limit", async () => {
  expect(DEMO_ADD_LIMIT).toBe(30);
  await renderTop({ endsAt: Date.now() + 2 * HOUR, addsLeft: 7 });
  expect(banner().textContent).toContain(`7 of ${DEMO_ADD_LIMIT} adds left.`);
});
