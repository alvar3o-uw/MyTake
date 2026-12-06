// Sign-up and sign-in (AC2, AC3): the checks before sending, Better Auth's errors with their exact text, busy with
// the label kept and the fields locked, the input kept on an error, focus moved to the fix, and where success goes.
// F3b: sign-up's 200 gives way to "Check your email" (AC1), its 400 codes land on their fields (AC3), its 503 says to
// try later (AC13), and an unconfirmed sign-in (403) says to confirm first (AC4).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import SignInPage from "@/app/sign-in/page";
import SignUpPage from "@/app/sign-up/page";
import { signIn, signUp } from "@/lib/auth-client";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/auth-client", () => ({ signUp: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }));

const up = vi.mocked(signUp);
const into = vi.mocked(signIn);

beforeEach(() => {
  up.mockReset();
  into.mockReset();
  router.replace.mockReset();
  router.push.mockReset();
});

// What Better Auth's client resolves with: an error carries the HTTP status and, from Better Auth, a code.
const refused = (status: number, code?: string) =>
  ({ data: null, error: { status, code, statusText: "", message: "Refused" } }) as never;
const accepted = { data: { user: { id: "u1" } }, error: null } as never;
const signedUp = { data: { status: true }, error: null } as never; // the same 200 for every valid email (AC1, AC2)

const email = () => screen.getByRole("textbox", { name: "Email" }) as HTMLInputElement;
const password = () => screen.getByLabelText("Password") as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const description = (element: HTMLElement) => (element.getAttribute("aria-describedby") ?? "").split(" ")
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const spinnerIn = (element: HTMLElement) => element.querySelector('[data-slot="spinner"]');

async function fillIn(mail: string, pass: string) {
  const user = userEvent.setup();
  if (mail) await user.type(email(), mail);
  if (pass) await user.type(password(), pass);
  return user;
}

// ---- Sign up ----

test("sign-up asks for an email and a password of at least 8 characters, with a way to sign in instead", () => {
  render(<SignUpPage />);

  expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  expect(email().type).toBe("email");
  expect(password().type).toBe("password");
  expect(description(password())).toContain("At least 8 characters");
  expect(button("Sign up").disabled).toBe(false);
  const main = screen.getByRole("main");
  expect(within(main).getByText(/Have an account\?/)).toBeTruthy();
  expect(within(main).getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in");
});

test("sign-up refuses an email that isn't an address before sending, and focuses the field", async () => {
  render(<SignUpPage />);
  const user = await fillIn("name@", "long enough");

  await user.click(button("Sign up"));
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toBe("Enter an email like name@example.com");
  expect(email().getAttribute("aria-invalid")).toBe("true");
  expect(description(email())).toContain("Enter an email like name@example.com");
  expect(document.activeElement).toBe(email());
  expect(up).not.toHaveBeenCalled();
});

test("sign-up refuses a password under 8 characters before sending, and focuses the field", async () => {
  render(<SignUpPage />);
  const user = await fillIn("name@example.com", "seven77");

  await user.click(button("Sign up"));
  expect(screen.getByRole("alert").textContent).toBe("Use at least 8 characters");
  expect(password().getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(password());
  expect(up).not.toHaveBeenCalled();
});

test.each([
  ["INVALID_EMAIL", "email", "Enter an email like name@example.com"],
  ["PASSWORD_TOO_SHORT", "password", "Use at least 8 characters"],
  ["PASSWORD_TOO_LONG", "password", "Use at most 128 characters"],
])("a 400 %s from the server shows on the %s field, keeps the input and focuses that field (AC3)", async (code, field, message) => {
  up.mockResolvedValue(refused(400, code));
  render(<SignUpPage />);
  const user = await fillIn("name@example.com", "long enough");

  await user.click(button("Sign up"));
  const input = field === "email" ? email() : password();
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(screen.getAllByRole("alert")).toHaveLength(1); // on the field, not in the form's box
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(description(input)).toBe(message);
  expect(document.activeElement).toBe(input);
  expect(email().value).toBe("name@example.com");
  expect(password().value).toBe("long enough");
  expect(screen.queryByText("Check your email")).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();
});

test("sign-up refused as unavailable (503) says to try later, keeps the input and focuses the message (AC13)", async () => {
  up.mockResolvedValue(refused(503));
  render(<SignUpPage />);
  const user = await fillIn("name@example.com", "long enough");

  await user.click(button("Sign up"));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Sign-up is unavailable right now. Try again later.");
  expect(document.activeElement).toBe(alert);
  expect(email().value).toBe("name@example.com");
  expect(password().value).toBe("long enough");
});

test("sign-up refused as too many attempts (429) says to wait", async () => {
  up.mockResolvedValue(refused(429));
  render(<SignUpPage />);
  const user = await fillIn("name@example.com", "long enough");

  await user.click(button("Sign up"));
  expect((await screen.findByRole("alert")).textContent).toBe("Too many attempts. Wait a few seconds and try again.");
  expect(email().value).toBe("name@example.com");
});

test("sign-up that fails any other way (another 400 included), or can't reach the server, says to check the connection", async () => {
  up.mockResolvedValueOnce(refused(500)).mockResolvedValueOnce(refused(400, "INVALID_PASSWORD"))
    .mockRejectedValueOnce(new TypeError("Failed to fetch"));
  render(<SignUpPage />);
  const user = await fillIn("name@example.com", "long enough");
  const message = "Couldn't sign you up. Check your connection and try again.";

  await user.click(button("Sign up"));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  await user.click(button("Sign up"));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(password().getAttribute("aria-invalid")).toBeNull();
  await user.click(button("Sign up"));
  expect(up).toHaveBeenCalledTimes(3);
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(email().value).toBe("name@example.com");
  expect(password().value).toBe("long enough");
});

test("Sign up stays enabled until the request starts, then shows busy with its label kept and the fields locked", async () => {
  let finish: (value: never) => void = () => {};
  up.mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
  render(<SignUpPage />);
  await fillIn("name@example.com", "long enough");
  const submit = button("Sign up");

  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled).toBe(true);
  expect(button("Sign up")).toBe(submit);
  expect(email().readOnly).toBe(true);
  expect(password().readOnly).toBe(true);

  await act(async () => finish(refused(500)));
  expect(submit.getAttribute("aria-busy")).toBeNull();
  expect(submit.disabled).toBe(false);
  expect(email().readOnly).toBe(false);
});

test("the sign-up spinner waits 200 ms before showing, while the busy state is immediate", async () => {
  up.mockReturnValue(new Promise(() => {}) as never);
  render(<SignUpPage />);
  await fillIn("name@example.com", "long enough");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const submit = button("Sign up");

  fireEvent.click(submit);
  expect(submit.getAttribute("aria-busy")).toBe("true");
  await act(() => vi.advanceTimersByTimeAsync(199));
  expect(spinnerIn(submit)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(spinnerIn(submit)).not.toBeNull();
  expect(submit.textContent).toBe("Sign up");
});

const checkEmail = (address: string) => `We've sent an email to ${address}. Open the link in it to finish signing up. ` +
  "It works for 1 hour. Check your spam folder too.";

test("a 200 sign-up gives way to Check your email naming the address as typed, trimmed, focused, and stays on the page (AC1)", async () => {
  up.mockResolvedValue(signedUp);
  render(<SignUpPage />);
  const user = await fillIn("  new@example.com ", "long enough");

  await user.click(button("Sign up"));
  expect(up).toHaveBeenCalledWith({ email: "new@example.com", password: "long enough" });
  const head = await screen.findByRole("heading", { level: 2, name: "Check your email" });
  const line = screen.getByText((_, element) => element?.tagName === "P" && element.textContent === checkEmail("new@example.com"));
  expect(within(line).getByText("new@example.com").className).toContain("auth-done-email");
  expect(head.closest("[tabindex='-1']")).toBe(document.activeElement); // focus moves to the panel
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign up" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  // The page's heading and its way to sign in stay; nothing navigates (there's no session to open the library with).
  expect(screen.getByRole("heading", { level: 1, name: "Sign up for MyTake" })).toBeTruthy();
  const main = screen.getByRole("main");
  expect(within(main).getByText(/Have an account\?/)).toBeTruthy();
  expect(within(main).getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in");
  expect(router.replace).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
});

// ---- Sign in ----

test("sign-in asks for an email and a password, with a way to sign up instead", () => {
  render(<SignInPage />);

  expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  expect(email().type).toBe("email");
  expect(password().type).toBe("password");
  expect(button("Sign in").disabled).toBe(false);
  const main = screen.getByRole("main");
  expect(within(main).getByText(/New to MyTake\?/)).toBeTruthy();
  expect(within(main).getByRole("link", { name: "Sign up" }).getAttribute("href")).toBe("/sign-up");
});

test("sign-in checks the email and that a password is there before sending", async () => {
  render(<SignInPage />);
  const user = await fillIn("not-an-email", "");

  await user.click(button("Sign in"));
  const alerts = screen.getAllByRole("alert").map((alert) => alert.textContent);
  expect(alerts).toEqual(["Enter an email like name@example.com", "Enter your password"]);
  expect(document.activeElement).toBe(email());
  expect(into).not.toHaveBeenCalled();
});

test("a wrong password and an unknown email get the same error, with the input kept and focus on the error", async () => {
  into.mockResolvedValue(refused(401));
  render(<SignInPage />);
  const user = await fillIn("known@example.com", "wrong password");

  await user.click(button("Sign in"));
  const wrong = await screen.findByRole("alert");
  expect(wrong.textContent).toBe("Email or password is wrong");
  expect(document.activeElement).toBe(wrong);
  expect(email().value).toBe("known@example.com");
  expect(password().value).toBe("wrong password");

  await user.clear(email());
  await user.type(email(), "nobody@example.com");
  await user.click(button("Sign in"));
  expect((await screen.findByRole("alert")).textContent).toBe("Email or password is wrong");
  expect(into).toHaveBeenLastCalledWith({ email: "nobody@example.com", password: "wrong password" });
  expect(router.replace).not.toHaveBeenCalled();
});

test("an unconfirmed account's sign-in (403) says to confirm first, naming the trimmed address the link went to (AC4)", async () => {
  into.mockResolvedValue(refused(403, "EMAIL_NOT_VERIFIED"));
  render(<SignInPage />);
  const user = await fillIn("  New@Example.com ", "a password");

  await user.click(button("Sign in"));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Confirm your email first. We've sent a new link to New@Example.com. It works for 1 hour.");
  expect(document.activeElement).toBe(alert);
  expect(email().value).toBe("New@Example.com"); // an email input trims its own value
  expect(password().value).toBe("a password");
  expect(into).toHaveBeenCalledWith({ email: "New@Example.com", password: "a password" });
  expect(router.replace).not.toHaveBeenCalled();
});

test("sign-in refused as too many attempts (429) says to wait", async () => {
  into.mockResolvedValue(refused(429));
  render(<SignInPage />);
  const user = await fillIn("name@example.com", "a password");

  await user.click(button("Sign in"));
  expect((await screen.findByRole("alert")).textContent).toBe("Too many attempts. Wait a few seconds and try again.");
});

test("sign-in that fails any other way, or can't reach the server, says to check the connection", async () => {
  into.mockResolvedValueOnce(refused(500)).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  render(<SignInPage />);
  const user = await fillIn("name@example.com", "a password");
  const message = "Couldn't sign you in. Check your connection and try again.";

  await user.click(button("Sign in"));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  await user.click(button("Sign in"));
  expect(into).toHaveBeenCalledTimes(2);
  expect((await screen.findByRole("alert")).textContent).toBe(message);
});

test("Sign in stays enabled until the request starts, then shows busy with its label kept and the fields locked", async () => {
  let finish: (value: never) => void = () => {};
  into.mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
  render(<SignInPage />);
  await fillIn("name@example.com", "a password");
  const submit = button("Sign in");

  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled).toBe(true);
  expect(button("Sign in")).toBe(submit);
  expect(email().readOnly).toBe(true);
  expect(password().readOnly).toBe(true);

  await act(async () => finish(refused(401)));
  expect(submit.getAttribute("aria-busy")).toBeNull();
  expect(password().readOnly).toBe(false);
});

test("a successful sign-in goes to the library", async () => {
  into.mockResolvedValue(accepted);
  render(<SignInPage />);
  const user = await fillIn("name@example.com", "a password");

  await user.click(button("Sign in"));
  expect(into).toHaveBeenCalledWith({ email: "name@example.com", password: "a password" });
  expect(router.replace).toHaveBeenCalledWith("/library");
});

// ---- Fix round 1 (Codex screen review of 81238b1) ----

test("while the password has an error, the error replaces its hint and is what the field describes", async () => {
  render(<SignUpPage />);
  const user = await fillIn("name@example.com", "seven77");

  await user.click(button("Sign up"));
  expect(screen.queryByText("At least 8 characters")).toBeNull();
  expect(description(password())).toBe("Use at least 8 characters");
});

test("a flagged sign-up field clears its error and invalid state as soon as it's corrected, before any submit", async () => {
  render(<SignUpPage />);
  const user = await fillIn("name@", "seven77");

  await user.click(button("Sign up"));
  expect(screen.getAllByRole("alert").map((alert) => alert.textContent))
    .toEqual(["Enter an email like name@example.com", "Use at least 8 characters"]);

  await user.type(email(), "example");
  expect(screen.getByText("Enter an email like name@example.com")).toBeTruthy(); // still not an address
  expect(email().getAttribute("aria-invalid")).toBe("true");
  await user.type(email(), ".com");
  expect(screen.queryByText("Enter an email like name@example.com")).toBeNull();
  expect(email().getAttribute("aria-invalid")).toBeNull();
  expect(email().getAttribute("aria-describedby")).toBeNull();

  await user.type(password(), "7");
  expect(screen.queryByText("Use at least 8 characters")).toBeNull();
  expect(password().getAttribute("aria-invalid")).toBeNull();
  expect(description(password())).toBe("At least 8 characters"); // the hint is back
  expect(up).not.toHaveBeenCalled();
});

test("a flagged sign-in password clears its error once something is typed", async () => {
  render(<SignInPage />);
  const user = await fillIn("name@example.com", "");

  await user.click(button("Sign in"));
  expect(screen.getByRole("alert").textContent).toBe("Enter your password");
  await user.type(password(), "a");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(password().getAttribute("aria-invalid")).toBeNull();
});
