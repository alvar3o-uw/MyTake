// The password reset screens: /forgot-password (AC2 page side, AC9's message) and /reset-password (AC5–AC8 page side):
// the checks before sending, Better Auth's refusals with their exact text, busy with the label kept and the fields
// locked, the token read from the URL fragment and never shown, and where a finished reset goes.
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import ForgotPasswordPage from "@/app/forgot-password/page";
import ResetPasswordPage from "@/app/reset-password/page";
import { getLiveSession, requestPasswordReset, resetPassword, signOut } from "@/lib/auth-client";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/auth-client", () => ({
  signUp: vi.fn(), signIn: vi.fn(), signOut: vi.fn(),
  requestPasswordReset: vi.fn(), resetPassword: vi.fn(), getLiveSession: vi.fn(),
}));

const request = vi.mocked(requestPasswordReset);
const reset = vi.mocked(resetPassword);
const session = vi.mocked(getLiveSession);
const out = vi.mocked(signOut);

const TOKEN = "Tk9fakeResetToken24chars";

beforeEach(() => {
  for (const mock of [request, reset, session, out, router.replace]) mock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// What Better Auth's client resolves with: an error carries the HTTP status and, from Better Auth, a code.
const refused = (status: number, code?: string) =>
  ({ data: null, error: { status, code, statusText: "", message: "Refused" } }) as never;
const ok = (data: unknown = { status: true }) => ({ data, error: null }) as never;
const someoneElse = { session: { id: "s2", userId: "u2" }, user: { id: "u2", email: "other@example.com" } };

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const description = (element: HTMLElement) => (element.getAttribute("aria-describedby") ?? "").split(" ")
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const spinnerIn = (element: HTMLElement) => element.querySelector('[data-slot="spinner"]');

// ---- /forgot-password (AC2) ----

const email = () => screen.getByRole("textbox", { name: "Email" }) as HTMLInputElement;
const sendLink = () => button("Send Reset Link");

async function askFor(address: string) {
  const user = userEvent.setup();
  render(<ForgotPasswordPage />);
  if (address) await user.type(email(), address);
  return user;
}

const sent = (address: string) =>
  `If an account uses ${address}, we've sent a link to set a new password. It works for 1 hour. Check your spam folder too.`;

test("forgot-password asks for the account's email, says what happens, and links back to sign in", () => {
  render(<ForgotPasswordPage />);

  expect(screen.getByRole("heading", { level: 1, name: "Reset Your Password" })).toBeTruthy();
  expect(screen.getByText(/we'll send you a link to set a new password/)).toBeTruthy();
  expect(email().type).toBe("email");
  expect(email().autocomplete).toBe("email");
  expect(sendLink().disabled).toBe(false);
  const main = screen.getByRole("main");
  expect(within(main).getByText(/Remembered it\?/)).toBeTruthy();
  expect(within(main).getByRole("link", { name: "Sign In" }).getAttribute("href")).toBe("/sign-in");
});

test("forgot-password refuses an email that isn't an address before sending, and focuses the field", async () => {
  const user = await askFor("name@");

  await user.click(sendLink());
  expect(screen.getByRole("alert").textContent).toBe("Enter an email like name@example.com");
  expect(email().getAttribute("aria-invalid")).toBe("true");
  expect(description(email())).toBe("Enter an email like name@example.com");
  expect(document.activeElement).toBe(email());
  expect(request).not.toHaveBeenCalled();
});

// The same words for every address: the server gives a known and an unknown address the same 200 (the PGlite route
// test in password-reset.test.ts), and this message holds nothing but the address as typed.
test("after a 200, the form gives way to Check your email: the same words for every address, as typed, trimmed", async () => {
  request.mockResolvedValue(ok());
  const user = await askFor("  someone@example.com ");

  await user.click(sendLink());
  expect(request).toHaveBeenCalledWith({ email: "someone@example.com" });
  const done = await screen.findByRole("heading", { name: "Check Your Email" });
  expect(screen.getByText((_, element) => element?.tagName === "P" && element.textContent === sent("someone@example.com")))
    .toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Send Reset Link" })).toBeNull();
  expect(done.closest("[tabindex='-1']")).toBe(document.activeElement); // focus moves to the message
  expect(within(screen.getByRole("main")).getByRole("link", { name: "Sign In" })).toBeTruthy();
});

test.each([
  [429, "Too many attempts. Wait a few seconds and try again."],
  [503, "Reset is unavailable right now. Try again later."],
  [500, "Couldn't send the link. Check your connection and try again."],
])("a %i refusal says so, keeps the input and focuses the message", async (status, message) => {
  request.mockResolvedValue(refused(status));
  const user = await askFor("someone@example.com");

  await user.click(sendLink());
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(message);
  expect(document.activeElement).toBe(alert);
  expect(email().value).toBe("someone@example.com");
  expect(screen.queryByText("Check Your Email")).toBeNull();
});

test("forgot-password that can't reach the server says to check the connection", async () => {
  request.mockRejectedValue(new TypeError("Failed to fetch"));
  const user = await askFor("someone@example.com");

  await user.click(sendLink());
  expect((await screen.findByRole("alert")).textContent)
    .toBe("Couldn't send the link. Check your connection and try again.");
});

test("Send reset link shows busy with its label kept and the field locked, ignores a second submit, and spins after 200 ms", async () => {
  request.mockReturnValue(new Promise(() => {}) as never);
  await askFor("someone@example.com");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const submit = sendLink();

  fireEvent.click(submit);
  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled).toBe(true);
  expect(sendLink()).toBe(submit);
  expect(email().readOnly).toBe(true);
  fireEvent.submit(submit.closest("form")!);
  expect(request).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(199));
  expect(spinnerIn(submit)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(spinnerIn(submit)).not.toBeNull();
  expect(submit.textContent).toBe("Send Reset Link");
});

/** A reply held until `answer` is called with what Better Auth's client resolves with. */
function held(mock: typeof request | typeof reset) {
  const reply: { answer: (value: never) => void } = { answer: () => {} };
  mock.mockReturnValue(new Promise((resolve) => { reply.answer = resolve; }) as never);
  return reply;
}

/** The click was at 0 ms; the spinner shows at 200 and, once shown, stays 300. Answer at `at` ms and expect `panel`
 *  to replace the form at `swap` ms, with the busy button and its spinner kept until then. */
async function answerAt(at: number, swap: number, answer: () => void, busyButton: () => HTMLButtonElement,
  panel: () => HTMLElement | null) {
  await act(() => vi.advanceTimersByTimeAsync(at));
  await act(async () => answer());
  if (swap > at) {
    await act(() => vi.advanceTimersByTimeAsync(swap - at - 1));
    expect(panel()).toBeNull();
    expect(busyButton().getAttribute("aria-busy")).toBe("true");
    expect(spinnerIn(busyButton())).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
  } else {
    await act(() => vi.advanceTimersByTimeAsync(0));
  }
  expect(panel()).not.toBeNull();
}

test.each([
  ["after the spinner shows, Check your email waits out its 300 ms", 250, 500],
  ["before the spinner shows, Check your email replaces the form at once", 150, 150],
])("a 200 %s", async (_, at, swap) => {
  const reply = held(request);
  await askFor("someone@example.com");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

  fireEvent.click(sendLink());
  await answerAt(at, swap, () => reply.answer(ok()), sendLink,
    () => screen.queryByRole("heading", { name: "Check Your Email" }));
});

// ---- /reset-password (AC5–AC8) ----

const newPassword = () => screen.getByLabelText("New Password") as HTMLInputElement;
const confirm = () => screen.getByLabelText("Confirm New Password") as HTMLInputElement;
const save = () => button("Save New Password");
const BROKEN = "This link is broken or has expired";

/** Open /reset-password the way the email's link does (or with `hash` instead), and return a user. */
async function openLink(hash = `#token=${TOKEN}`, search = "") {
  window.history.replaceState(null, "", `/reset-password${search}${hash}`);
  await act(async () => {
    render(<ResetPasswordPage />);
  });
  return userEvent.setup();
}

async function fillIn(user: ReturnType<typeof userEvent.setup>, first: string, second: string) {
  if (first) await user.type(newPassword(), first);
  if (second) await user.type(confirm(), second);
}

test("reset-password reads the token from the URL fragment, clears the fragment at once, and never shows the token", async () => {
  const replaceState = vi.spyOn(window.history, "replaceState");
  const user = await openLink(`#token=${TOKEN}`, "?from=mail");

  expect(replaceState).toHaveBeenCalledWith(window.history.state, "", "/reset-password?from=mail");
  expect(window.location.hash).toBe("");
  expect(window.location.href).not.toContain(TOKEN);
  expect(document.documentElement.outerHTML).not.toContain(TOKEN);

  expect(screen.getByRole("heading", { level: 1, name: "Set a New Password" })).toBeTruthy();
  expect(newPassword().type).toBe("password");
  expect(newPassword().autocomplete).toBe("new-password");
  expect(description(newPassword())).toBe("At least 8 characters");
  expect(confirm().type).toBe("password");
  expect(confirm().autocomplete).toBe("new-password");
  expect(save().disabled).toBe(false);

  reset.mockReturnValue(new Promise(() => {}) as never);
  await fillIn(user, "long enough", "long enough");
  await user.click(save());
  expect(reset).toHaveBeenCalledWith({ newPassword: "long enough", token: TOKEN });
  expect(window.location.href).not.toContain(TOKEN);
  expect(document.documentElement.outerHTML).not.toContain(TOKEN);
});

test("before the fragment is read (the server's HTML), the page shows neither the form's fields nor the broken state", () => {
  const html = renderToString(<ResetPasswordPage />);

  expect(html).toContain("Set a New Password");
  expect(html).not.toContain(BROKEN);
  expect(html).not.toContain("Get a New Link");
});

test("a link without a token shows the broken state with Get a new link", async () => {
  await openLink("");

  expect(screen.getByText(BROKEN)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Get a New Link" }).getAttribute("href")).toBe("/forgot-password");
  expect(screen.queryByLabelText("New Password")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save New Password" })).toBeNull();
});

test("a fragment without a token is cleared and shows the broken state", async () => {
  await openLink("#other=1");

  expect(window.location.hash).toBe("");
  expect(screen.getByText(BROKEN)).toBeTruthy();
});

test("an empty token counts as no token: the fragment is cleared and the broken state shows, not the form", async () => {
  await openLink("#token=");

  expect(window.location.hash).toBe("");
  expect(screen.getByText(BROKEN)).toBeTruthy();
  expect(screen.queryByLabelText("New Password")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save New Password" })).toBeNull();
});

test.each([["no fragment", ""], ["a fragment without a token", "#other=1"], ["an empty token", "#token="]])(
  "arriving with %s focuses the broken state's heading",
  async (_, hash) => {
    await openLink(hash);

    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: BROKEN }));
  },
);

test("a new password under 8 characters is refused on its field before sending, replacing the hint", async () => {
  const user = await openLink();
  await fillIn(user, "seven77", "seven77");

  await user.click(save());
  expect(screen.getByRole("alert").textContent).toBe("Use at least 8 characters");
  expect(newPassword().getAttribute("aria-invalid")).toBe("true");
  expect(description(newPassword())).toBe("Use at least 8 characters");
  expect(screen.queryByText("At least 8 characters")).toBeNull();
  expect(document.activeElement).toBe(newPassword());
  expect(reset).not.toHaveBeenCalled();
});

test("a confirmation that differs is refused on its field before sending", async () => {
  const user = await openLink();
  await fillIn(user, "long enough", "long enougH");

  await user.click(save());
  expect(screen.getByRole("alert").textContent).toBe("Passwords don't match");
  expect(confirm().getAttribute("aria-invalid")).toBe("true");
  expect(description(confirm())).toBe("Passwords don't match");
  expect(newPassword().getAttribute("aria-invalid")).toBeNull();
  expect(document.activeElement).toBe(confirm());
  expect(reset).not.toHaveBeenCalled();
});

test("both problems show on their fields, focus goes to the first, and each clears once corrected", async () => {
  const user = await openLink();
  await fillIn(user, "short", "other");

  await user.click(save());
  expect(screen.getAllByRole("alert").map((alert) => alert.textContent))
    .toEqual(["Use at least 8 characters", "Passwords don't match"]);
  expect(document.activeElement).toBe(newPassword());

  await user.type(newPassword(), " enough");
  expect(screen.queryByText("Use at least 8 characters")).toBeNull();
  expect(newPassword().getAttribute("aria-invalid")).toBeNull();
  expect(description(newPassword())).toBe("At least 8 characters"); // the hint is back
  expect(screen.getByText("Passwords don't match")).toBeTruthy();

  await user.clear(confirm());
  await user.type(confirm(), "short enough");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(confirm().getAttribute("aria-invalid")).toBeNull();
  expect(reset).not.toHaveBeenCalled();
});

test("after a reset with nobody signed in, it reads the live session and goes to /sign-in?reset=done, busy until it lands", async () => {
  reset.mockResolvedValue(ok());
  session.mockResolvedValue(ok(null));
  const user = await openLink();
  await fillIn(user, "long enough", "long enough");

  await user.click(save());
  expect(session).toHaveBeenCalledTimes(1);
  expect(reset.mock.invocationCallOrder[0]).toBeLessThan(session.mock.invocationCallOrder[0]);
  expect(router.replace).toHaveBeenCalledWith("/sign-in?reset=done");
  expect(save().getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("after a reset with another account still signed in, it stays and says to sign out, with a Sign out that leads to sign-in", async () => {
  reset.mockResolvedValue(ok());
  session.mockResolvedValue(ok(someoneElse));
  out.mockResolvedValue(ok({ success: true }));
  const user = await openLink();
  await fillIn(user, "long enough", "long enough");

  await user.click(save());
  const notice = await screen.findByRole("status");
  expect(notice.textContent).toBe("Password changed. Sign out to sign in with the new password.");
  expect(router.replace).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("New Password")).toBeNull();

  const load = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace: load });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  await user.click(button("Sign Out"));
  expect(out).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledWith("/sign-in?reset=done");
});

test("after a reset whose session read fails, it says the password changed with a Sign in link", async () => {
  reset.mockResolvedValue(ok());
  session.mockRejectedValue(new TypeError("Failed to fetch"));
  const user = await openLink();
  await fillIn(user, "long enough", "long enough");

  await user.click(save());
  expect((await screen.findByRole("status")).textContent).toBe("Password changed. Sign in with your new password.");
  expect(within(screen.getByRole("main")).getByRole("link", { name: "Sign In" }).getAttribute("href")).toBe("/sign-in");
  expect(router.replace).not.toHaveBeenCalled();
});

test("a used or expired token (400 INVALID_TOKEN) shows the broken state with focus on it", async () => {
  reset.mockResolvedValue(refused(400, "INVALID_TOKEN"));
  const user = await openLink();
  await fillIn(user, "long enough", "long enough");

  await user.click(save());
  const message = await screen.findByText(BROKEN);
  expect(document.activeElement).toBe(message);
  expect(screen.getByRole("link", { name: "Get a New Link" }).getAttribute("href")).toBe("/forgot-password");
  expect(screen.queryByLabelText("New Password")).toBeNull();
  expect(session).not.toHaveBeenCalled();
});

test.each([
  ["a 429", () => reset.mockResolvedValue(refused(429)), "Too many attempts. Wait a few seconds and try again."],
  ["any other refusal", () => reset.mockResolvedValue(refused(500)), "Couldn't set your password. Check your connection and try again."],
  ["no answer", () => reset.mockRejectedValue(new TypeError("Failed to fetch")), "Couldn't set your password. Check your connection and try again."],
])("%s says so, keeps the input and focuses the message", async (_, refuse, text) => {
  refuse();
  const user = await openLink();
  await fillIn(user, "long enough", "long enough");

  await user.click(save());
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(text);
  expect(document.activeElement).toBe(alert);
  expect(newPassword().value).toBe("long enough");
  expect(confirm().value).toBe("long enough");
});

test("Save new password stays enabled until the request starts, then shows busy with its label kept and the fields locked", async () => {
  let finish: (value: never) => void = () => {};
  reset.mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
  const user = await openLink();
  await fillIn(user, "long enough", "long enough");
  const submit = save();

  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled).toBe(true);
  expect(save()).toBe(submit);
  expect(newPassword().readOnly).toBe(true);
  expect(confirm().readOnly).toBe(true);
  fireEvent.submit(submit.closest("form")!);
  expect(reset).toHaveBeenCalledTimes(1);

  await act(async () => finish(refused(500)));
  expect(submit.getAttribute("aria-busy")).toBeNull();
  expect(newPassword().readOnly).toBe(false);
});

// ---- Another reset link opened in the same tab: only the fragment differs, so the page stays (a hashchange) ----

const another = (n: number) => `Tk9anotherResetToken000${n}`;

async function openAnother(hash: string) {
  await act(async () => {
    const changed = new Promise((resolve) => window.addEventListener("hashchange", resolve, { once: true }));
    window.location.hash = hash;
    await changed;
  });
}

test("a second link opened in the tab is read and cleared like the first, and the form starts over for its token", async () => {
  const replaceState = vi.spyOn(window.history, "replaceState");
  const user = await openLink();
  await fillIn(user, "short", "other");
  await user.click(save());
  expect(screen.getAllByRole("alert")).toHaveLength(2);

  await openAnother(`#token=${another(2)}`);
  expect(replaceState).toHaveBeenLastCalledWith(window.history.state, "", "/reset-password");
  expect(window.location.hash).toBe("");
  expect(window.location.href).not.toContain(another(2));
  expect(newPassword().value).toBe("");
  expect(confirm().value).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(description(newPassword())).toBe("At least 8 characters");

  reset.mockReturnValue(new Promise(() => {}) as never);
  await fillIn(user, "long enough", "long enough");
  await user.click(save());
  expect(reset).toHaveBeenCalledWith({ newPassword: "long enough", token: another(2) });
});

test("a second link gives the broken or done panel back to the form, and a late reply for the first link is dropped", async () => {
  reset.mockResolvedValueOnce(refused(400, "INVALID_TOKEN"));
  const user = await openLink();
  await fillIn(user, "long enough", "long enough");
  await user.click(save());
  await screen.findByText(BROKEN);

  await openAnother(`#token=${another(2)}`);
  expect(screen.queryByText(BROKEN)).toBeNull();
  reset.mockResolvedValueOnce(ok());
  session.mockResolvedValue(ok(someoneElse));
  await fillIn(user, "long enough", "long enough");
  await user.click(save());
  await screen.findByRole("status");

  await openAnother(`#token=${another(3)}`);
  expect(screen.queryByRole("status")).toBeNull();
  const reply = held(reset);
  await fillIn(user, "long enough", "long enough");
  await user.click(save());
  expect(reset).toHaveBeenLastCalledWith({ newPassword: "long enough", token: another(3) });

  await openAnother(`#token=${another(4)}`); // while the third link's save is still out
  expect(save().getAttribute("aria-busy")).toBeNull();
  await act(async () => reply.answer(refused(400, "INVALID_TOKEN")));
  expect(screen.queryByText(BROKEN)).toBeNull();
  expect(newPassword().value).toBe("");
  expect(newPassword().readOnly).toBe(false);
});

// ---- The panels that replace the form keep a spinner that has shown for its minimum ----

test.each([
  ["the done panel, after the spinner shows, waits out its 300 ms", "done", 250, 500],
  ["the done panel, before the spinner shows, replaces the form at once", "done", 150, 150],
  ["the broken panel, after the spinner shows, waits out its 300 ms", "broken", 250, 500],
  ["the broken panel, before the spinner shows, replaces the form at once", "broken", 150, 150],
])("%s", async (_, panel, at, swap) => {
  const reply = held(reset);
  session.mockResolvedValue(ok(someoneElse));
  const user = await openLink();
  await fillIn(user, "long enough", "long enough");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

  fireEvent.click(save());
  await answerAt(at, swap, () => reply.answer(panel === "done" ? ok() : refused(400, "INVALID_TOKEN")), save,
    () => panel === "done" ? screen.queryByRole("status") : screen.queryByText(BROKEN));
});

// ---- The reset page's Sign out failure is body text ----

/** The library's and the site's stylesheets with the tokens written in: jsdom can't expand a `font` shorthand that
 *  holds a var(), and next/font's family variable only exists in the built app. */
function addStyles() {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const tokens = new Map([...read("../app/tokens.css").matchAll(/(--mt-[\w-]+):\s*([^;]+);/g)]
    .map(([, name, value]) => [name, value.trim().replace(/var\(--font-[\w-]+\),\s*/g, "")]));
  const style = document.createElement("style");
  style.textContent = ["../app/library/library.css", "../app/_site/site.css"].map(read).join("\n")
    .replace(/var\((--mt-[\w-]+)\)/g, (written, name) => tokens.get(name) ?? written);
  document.head.append(style);
  onTestFinished(() => style.remove());
}

test("Couldn't sign out under the reset page's notice is 16px body text, as the panel's fixes are", async () => {
  addStyles();
  reset.mockResolvedValue(ok());
  session.mockResolvedValue(ok(someoneElse));
  out.mockResolvedValue(refused(500));
  const user = await openLink();
  await fillIn(user, "long enough", "long enough");
  await user.click(save());
  await screen.findByRole("status");

  await user.click(button("Sign Out"));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Couldn't sign out. Try again.");
  expect(getComputedStyle(alert).fontSize).toBe("16px");
});
