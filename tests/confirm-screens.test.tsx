// F3b's confirm screens: /confirm-email (AC5–AC7 page side) and the notices it leads to on /library and /sign-in. The
// token comes from the URL fragment and is cleared at once; the page names the email from the token's public payload,
// asks for the password chosen at sign-up, warns before switching accounts, sends nothing until the click, and then
// loads the library or sign-in in full.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ConfirmEmailPage from "@/app/confirm-email/page";
import { LibraryScreen } from "@/app/library/library-screen";
import SignInPage from "@/app/sign-in/page";
import { confirmEmail, getLiveSession } from "@/lib/auth-client";
import { getSignedInEmail } from "@/lib/dal";
import { libraryView } from "./library-fixtures";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/auth-client", () => ({
  signUp: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), confirmEmail: vi.fn(), getLiveSession: vi.fn(),
}));
vi.mock("@/lib/dal", () => ({ getSignedInEmail: vi.fn() }));
vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));

const confirm = vi.mocked(confirmEmail);
const session = vi.mocked(getLiveSession);
const signedInAs = vi.mocked(getSignedInEmail);
const realLocation = window.location;
const load = vi.fn(); // window.location.replace: a full page load
const fetchSpy = vi.fn();

beforeEach(() => {
  for (const mock of [confirm, session, signedInAs, load, fetchSpy, router.replace, router.push]) mock.mockReset();
  // The page reads the real address bar; only a full page load is caught.
  vi.stubGlobal("location", {
    get href() { return realLocation.href; },
    get pathname() { return realLocation.pathname; },
    get search() { return realLocation.search; },
    get hash() { return realLocation.hash; },
    replace: load,
  });
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// A made-up token shaped like Better Auth's: base64url header, public payload and signature, signed by nothing.
const part = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const tokenFor = (payload: unknown) => `${part({ alg: "HS256", typ: "JWT" })}.${part(payload)}.${part("not a signature")}`;
const NEW = "new@example.com";
const TOKEN = tokenFor({ email: NEW, userId: "u1", exp: 4102444800 });
const BROKEN = "This link is broken or has expired";
const PASSWORD = " my sign-up password "; // spaces at the ends count: sent as typed
const WRONG = "That's not the password you signed up with.";

const refused = (status: number, code?: string) =>
  ({ data: null, error: { status, code, statusText: "", message: "Refused" } }) as never;
const answered = (status: "confirmed" | "already-confirmed") => ({ data: { status }, error: null }) as never;

const button = () => screen.getByRole("button", { name: "Confirm Email" }) as HTMLButtonElement;
const passwordField = () => screen.getByLabelText<HTMLInputElement>("Password");
const spinnerIn = (element: HTMLElement) => element.querySelector('[data-slot="spinner"]');
const textOf = (text: string) => (_: string, element: Element | null) =>
  element?.tagName === "P" && element.textContent === text;
const confirmLine = (email: string) => `Enter the password you signed up with to confirm ${email}.`;
const switchLine = (other: string, email: string) =>
  `You're signed in as ${other}. Confirming signs you in as ${email} instead.`;

/** Open /confirm-email the way the email's link does (or with `hash` instead), signed in as `other` or nobody. */
async function openLink(hash = `#token=${TOKEN}`, other: string | null = null) {
  signedInAs.mockResolvedValue(other);
  window.history.replaceState(null, "", `/confirm-email${hash}`);
  await act(async () => {
    render(<ConfirmEmailPage />);
  });
  return userEvent.setup();
}

/** A reply held until `answer` is called with what Better Auth's client resolves with. */
function held() {
  const reply: { answer: (value: never) => void } = { answer: () => {} };
  confirm.mockReturnValue(new Promise((resolve) => { reply.answer = resolve; }) as never);
  return reply;
}

function expectBroken() {
  const heading = screen.getByRole("heading", { level: 2, name: BROKEN });
  expect(document.activeElement).toBe(heading);
  const main = screen.getByRole("main");
  expect(within(main).getByText(textOf("Sign in to get a new one."))).toBeTruthy();
  expect(within(main).getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in");
  expect(within(main).getByRole("link", { name: "Forgot Password?" }).getAttribute("href")).toBe("/forgot-password");
  expect(screen.queryByRole("button", { name: "Confirm Email" })).toBeNull();
}

// ---- AC5: the link opens the page, nothing changes until the click ----

test("the page reads the token from the fragment, clears it at once, and names the email it confirms", async () => {
  const replaceState = vi.spyOn(window.history, "replaceState");
  await openLink(`#token=${TOKEN}`);

  expect(replaceState).toHaveBeenLastCalledWith(window.history.state, "", "/confirm-email");
  expect(realLocation.hash).toBe("");
  expect(realLocation.href).not.toContain(TOKEN);
  expect(document.documentElement.outerHTML).not.toContain(TOKEN);

  expect(screen.getByRole("heading", { level: 1, name: "Confirm Your Email" })).toBeTruthy();
  const line = screen.getByText(textOf(confirmLine(NEW)));
  expect(within(line).getByText(NEW).className).toContain("auth-done-email");
  expect(button().disabled).toBe(false);
  expect(screen.queryByText(/You're signed in as/)).toBeNull();
  expect(screen.queryByText(BROKEN)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("nothing is sent before the click: no auth request, no session read, nothing that touches the token", async () => {
  await openLink(`#token=${TOKEN}`, "other@example.com");

  expect(confirm).not.toHaveBeenCalled();
  expect(session).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
  expect(signedInAs).toHaveBeenCalledTimes(1); // the server's own session read, not a request from the browser
});

test("before the fragment is read (the server's HTML), the page shows the heading alone", async () => {
  signedInAs.mockResolvedValue("other@example.com");
  const stream = await renderToReadableStream(<ConfirmEmailPage />);
  await stream.allReady;
  const html = await new Response(stream).text();

  expect(html).toContain("Confirm Your Email");
  expect(html).not.toContain("Enter the password you signed up with");
  expect(html).not.toContain("signed in as");
  expect(html).not.toContain(BROKEN);
  expect(html).not.toContain("Confirm Email<");
});

test("signed in as another email, the page warns that confirming switches accounts", async () => {
  await openLink(`#token=${TOKEN}`, "other@example.com");

  expect(screen.getByText(textOf(confirmLine(NEW)))).toBeTruthy();
  const warning = screen.getByText(textOf(switchLine("other@example.com", NEW)));
  expect(warning.compareDocumentPosition(button()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test.each([["the same email", NEW], ["the same email in other case", "New@Example.COM"], ["nobody", null]])(
  "signed in as %s, there's no switch warning",
  async (_, other) => {
    await openLink(`#token=${TOKEN}`, other);

    expect(screen.getByText(textOf(confirmLine(NEW)))).toBeTruthy();
    expect(screen.queryByText(/You're signed in as/)).toBeNull();
  },
);

test("the click posts the token and the password as typed, and confirmed loads /library?verified=1 in full, busy until the page changes", async () => {
  confirm.mockResolvedValue(answered("confirmed"));
  const user = await openLink();

  await user.type(passwordField(), PASSWORD);
  await user.click(button());
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledWith({ token: TOKEN, password: PASSWORD });
  expect(load).toHaveBeenCalledWith("/library?verified=1");
  expect(router.replace).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(button().getAttribute("aria-busy")).toBe("true");
  expect(document.documentElement.outerHTML).not.toContain(TOKEN);
});

test("the library with ?verified=1 says the email is confirmed, under the top bar and above the page head", async () => {
  await act(async () => {
    render(<LibraryScreen library={libraryView()} search={{ verified: "1" }} />);
  });

  // The page head's announcer is a status too (F4, empty until a filter or sort changes).
  const notice = (await screen.findAllByRole("status")).find((status) => status.textContent)!;
  expect(notice.textContent).toBe("Email confirmed.");
  expect(screen.getByRole("banner").contains(notice)).toBe(false);
  const head = screen.getByRole("heading", { level: 1, name: "Library" });
  expect(notice.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("main").contains(notice)).toBe(true);
});

test("the library without ?verified=1 shows no notice, nor while its list loads", async () => {
  await act(async () => {
    render(<LibraryScreen library={null} search={{ verified: "0" }} />);
  });

  expect(screen.queryByText("Email confirmed.")).toBeNull();
  expect(screen.queryAllByRole("status").filter((status) => status.textContent)).toEqual([]);
});

// ---- AC6: a used link signs no one in ----

test("already-confirmed loads /sign-in?verified=1 in full", async () => {
  confirm.mockResolvedValue(answered("already-confirmed"));
  const user = await openLink();

  await user.type(passwordField(), PASSWORD);
  await user.click(button());
  expect(confirm).toHaveBeenCalledWith({ token: TOKEN, password: PASSWORD });
  expect(load).toHaveBeenCalledWith("/sign-in?verified=1");
  expect(button().getAttribute("aria-busy")).toBe("true");
});

const params = (values: Record<string, string>) => Promise.resolve(values);

async function show(page: ReactElement) {
  await act(async () => {
    render(page);
  });
}

test("sign-in with ?verified=1 says the email is confirmed, as a status above the form", async () => {
  await show(<SignInPage searchParams={params({ verified: "1" })} />);

  const notice = await screen.findByRole("status");
  expect(notice.textContent).toBe("Email confirmed. Sign in.");
  const form = document.querySelector("form")!;
  expect(notice.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("sign-in without ?verified=1 shows no notice", async () => {
  await show(<SignInPage searchParams={params({ verified: "yes" })} />);

  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText(/Email confirmed/)).toBeNull();
});

// ---- AC7: broken, expired and orphan links ----

test.each([
  ["401 TOKEN_EXPIRED", 401, "TOKEN_EXPIRED"],
  ["401 INVALID_TOKEN", 401, "INVALID_TOKEN"],
  ["401 USER_NOT_FOUND", 401, "USER_NOT_FOUND"],
  ["400 (a bad body)", 400, "VALIDATION_ERROR"],
])("a %s reply shows the broken state with its heading focused and both ways forward", async (_, status, code) => {
  confirm.mockResolvedValue(refused(status, code));
  const user = await openLink();

  await user.type(passwordField(), PASSWORD);
  await user.click(button());
  await screen.findByText(BROKEN);
  expectBroken();
  expect(load).not.toHaveBeenCalled();
});

test.each([
  ["no fragment", ""],
  ["a fragment without a token", "#other=1"],
  ["an empty token", "#token="],
  ["a token that isn't three parts", `#token=${part({ email: NEW })}.${part("x")}`],
  ["a payload that isn't JSON", `#token=${part({ alg: "HS256" })}.${part("not json")}.${part("x")}`],
  ["a payload that isn't base64url", `#token=${part({ alg: "HS256" })}.%%%.${part("x")}`],
  ["a payload without an email", `#token=${tokenFor({ userId: "u1", exp: 4102444800 })}`],
  ["a payload whose email isn't a string", `#token=${tokenFor({ email: 42, userId: "u1" })}`],
])("%s shows the broken state at once, focused, the fragment cleared and nothing posted", async (_, hash) => {
  await openLink(hash);

  expect(realLocation.hash).toBe("");
  expectBroken();
  expect(screen.queryByText(/Enter the password you signed up with/)).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
});

// ---- The button: busy with its label kept, one post per click, and the refusals that keep the page ----

test("Confirm email shows busy with its label kept, ignores a second click, and spins after 200 ms", async () => {
  confirm.mockReturnValue(new Promise(() => {}) as never);
  await openLink();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const submit = button();
  fireEvent.change(passwordField(), { target: { value: PASSWORD } });

  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled).toBe(true);
  expect(button()).toBe(submit);
  fireEvent.click(submit);
  fireEvent.submit(submit.closest("form")!);
  expect(confirm).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(199));
  expect(spinnerIn(submit)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(spinnerIn(submit)).not.toBeNull();
  expect(submit.textContent).toBe("Confirm Email");
});

test.each([
  ["a 429", () => confirm.mockResolvedValue(refused(429)), "Too many attempts. Wait a few seconds and try again."],
  ["a 500", () => confirm.mockResolvedValue(refused(500)), "Couldn't confirm your email. Check your connection and try again."],
  ["no answer", () => confirm.mockRejectedValue(new TypeError("Failed to fetch")), "Couldn't confirm your email. Check your connection and try again."],
])("%s says so with the button back, focusing the message, and a second click tries again", async (_, refuse, text) => {
  refuse();
  const user = await openLink();

  await user.type(passwordField(), PASSWORD);
  await user.click(button());
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(text);
  expect(document.activeElement).toBe(alert);
  expect(button().disabled).toBe(false);
  expect(button().getAttribute("aria-busy")).toBeNull();
  expect(screen.getByText(textOf(confirmLine(NEW)))).toBeTruthy();
  expect(passwordField().value).toBe(PASSWORD);
  expect(passwordField().getAttribute("aria-invalid")).toBeNull();
  expect(load).not.toHaveBeenCalled();

  confirm.mockResolvedValue(answered("confirmed"));
  await user.click(button());
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(load).toHaveBeenCalledWith("/library?verified=1");
});

// ---- The password chosen at sign-up ----

test("the page asks for the password, with a way to set a new one under the button", async () => {
  await openLink();

  const field = passwordField();
  expect(field.type).toBe("password");
  expect(field.name).toBe("password");
  expect(field.autocomplete).toBe("current-password");
  expect(field.closest("form")!.method).toBe("post");
  const line = screen.getByText(textOf("Didn't choose a password? Set a new one."));
  expect(within(line).getByRole("link", { name: "Set a new one." }).getAttribute("href")).toBe("/forgot-password");
  expect(button().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("an empty password says so on the field, focused, and sends nothing until it's filled", async () => {
  const user = await openLink();

  await user.click(button());
  const error = screen.getByRole("alert");
  expect(error.textContent).toBe("Enter your password");
  expect(document.activeElement).toBe(passwordField());
  expect(passwordField().getAttribute("aria-invalid")).toBe("true");
  expect(passwordField().getAttribute("aria-describedby")).toBe(error.id);
  expect(confirm).not.toHaveBeenCalled();

  await user.type(passwordField(), "a");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(passwordField().getAttribute("aria-invalid")).toBeNull();
});

test("a wrong password says so on the field, focused, and trying again sends the same link", async () => {
  confirm.mockResolvedValue(refused(400, "INVALID_PASSWORD"));
  const user = await openLink();

  await user.type(passwordField(), "not it");
  await user.click(button());
  const error = await screen.findByRole("alert");
  expect(error.textContent).toBe(WRONG);
  expect(passwordField().getAttribute("aria-describedby")).toBe(error.id);
  expect(passwordField().getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(passwordField());
  expect(passwordField().value).toBe("not it");
  expect(passwordField().readOnly).toBe(false);
  expect(button().disabled).toBe(false);
  expect(screen.getByText(textOf(confirmLine(NEW)))).toBeTruthy();
  expect(screen.queryByText(BROKEN)).toBeNull();

  await user.clear(passwordField());
  await user.type(passwordField(), PASSWORD);
  expect(screen.queryByRole("alert")).toBeNull();
  confirm.mockResolvedValue(answered("confirmed"));
  await user.click(button());
  expect(confirm).toHaveBeenLastCalledWith({ token: TOKEN, password: PASSWORD });
  expect(load).toHaveBeenCalledWith("/library?verified=1");
});

test("a 401 INVALID_PASSWORD is still the broken state: only a 400 is a wrong password", async () => {
  confirm.mockResolvedValue(refused(401, "INVALID_PASSWORD"));
  const user = await openLink();

  await user.type(passwordField(), PASSWORD);
  await user.click(button());
  await screen.findByText(BROKEN);
  expectBroken();
});

test("the password is read-only while the request runs", async () => {
  const reply = held();
  const user = await openLink();
  await user.type(passwordField(), PASSWORD);
  expect(passwordField().readOnly).toBe(false);

  await user.click(button());
  expect(passwordField().readOnly).toBe(true);
  expect(passwordField().value).toBe(PASSWORD);
  await act(async () => reply.answer(refused(500)));
  expect(passwordField().readOnly).toBe(false);
});

// ---- Another confirm link opened in the same tab: only the fragment differs, so the page stays (a hashchange) ----

async function openAnother(hash: string) {
  await act(async () => {
    const changed = new Promise((resolve) => window.addEventListener("hashchange", resolve, { once: true }));
    realLocation.hash = hash;
    await changed;
  });
}

test("a second link opened in the tab is read and cleared like the first, and takes over after a failed first reply", async () => {
  const second = tokenFor({ email: "second@example.com", userId: "u2", exp: 4102444800 });
  const reply = held();
  const user = await openLink();
  await user.type(passwordField(), PASSWORD);
  await user.click(button());
  expect(button().getAttribute("aria-busy")).toBe("true");

  await openAnother(`#token=${second}`);
  expect(realLocation.hash).toBe("");
  expect(realLocation.href).not.toContain(second);
  expect(button().getAttribute("aria-busy")).toBe("true");

  await act(async () => reply.answer(refused(401, "INVALID_TOKEN")));
  expect(screen.queryByText(BROKEN)).toBeNull();
  expect(screen.getByText(textOf(confirmLine("second@example.com")))).toBeTruthy();
  expect(button().getAttribute("aria-busy")).toBeNull();
  expect(load).not.toHaveBeenCalled();

  confirm.mockResolvedValue(answered("confirmed"));
  await user.type(passwordField(), "second password");
  await user.click(button());
  expect(confirm).toHaveBeenLastCalledWith({ token: second, password: "second password" });
  expect(load).toHaveBeenCalledWith("/library?verified=1");
});

test("a second link gives the broken state back to the confirm state", async () => {
  await openLink("");
  expect(screen.getByText(BROKEN)).toBeTruthy();

  await openAnother(`#token=${TOKEN}`);
  expect(screen.queryByText(BROKEN)).toBeNull();
  expect(screen.getByText(textOf(confirmLine(NEW)))).toBeTruthy();
});

test("a different link clears the typed password and its error", async () => {
  const second = tokenFor({ email: "second@example.com", userId: "u2", exp: 4102444800 });
  confirm.mockResolvedValue(refused(400, "INVALID_PASSWORD"));
  const user = await openLink();
  await user.type(passwordField(), "not it");
  await user.click(button());
  expect((await screen.findByRole("alert")).textContent).toBe(WRONG);

  await openAnother(`#token=${second}`);
  expect(screen.getByText(textOf(confirmLine("second@example.com")))).toBeTruthy();
  expect(passwordField().value).toBe("");
  expect(passwordField().getAttribute("aria-invalid")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a wrong password for the first link leaves no error on a link opened meanwhile", async () => {
  const second = tokenFor({ email: "second@example.com", userId: "u2", exp: 4102444800 });
  const reply = held();
  const user = await openLink();
  await user.type(passwordField(), "not it");
  await user.click(button());
  await openAnother(`#token=${second}`);

  await act(async () => reply.answer(refused(400, "INVALID_PASSWORD")));
  expect(screen.getByText(textOf(confirmLine("second@example.com")))).toBeTruthy();
  expect(passwordField().value).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
});
