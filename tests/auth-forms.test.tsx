// Sign-up and sign-in (AC2, AC3): the checks before sending, Better Auth's errors with their exact text, busy with
// the label kept and the fields locked, the input kept on an error, focus moved to the fix, and success to /library.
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

// What Better Auth's client resolves with: an error carries the HTTP status.
const refused = (status: number) => ({ data: null, error: { status, statusText: "", message: "Refused" } }) as never;
const accepted = { data: { user: { id: "u1" } }, error: null } as never;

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

test("sign-up with an email already in use says so with a Sign in link, keeps the input and focuses the error", async () => {
  up.mockResolvedValue(refused(422));
  render(<SignUpPage />);
  const user = await fillIn("taken@example.com", "long enough");

  await user.click(button("Sign up"));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("An account with this email already exists.");
  expect(within(alert).getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in");
  expect(document.activeElement).toBe(alert);
  expect(email().value).toBe("taken@example.com");
  expect(password().value).toBe("long enough");
  expect(up).toHaveBeenCalledWith({ email: "taken@example.com", password: "long enough" });
  expect(router.replace).not.toHaveBeenCalled();
});

test("sign-up refused as too many attempts (429) says to wait", async () => {
  up.mockResolvedValue(refused(429));
  render(<SignUpPage />);
  const user = await fillIn("name@example.com", "long enough");

  await user.click(button("Sign up"));
  expect((await screen.findByRole("alert")).textContent).toBe("Too many attempts. Wait a few seconds and try again.");
  expect(email().value).toBe("name@example.com");
});

test("sign-up that fails any other way, or can't reach the server, says to check the connection", async () => {
  up.mockResolvedValueOnce(refused(500)).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  render(<SignUpPage />);
  const user = await fillIn("name@example.com", "long enough");
  const message = "Couldn't sign you up. Check your connection and try again.";

  await user.click(button("Sign up"));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  await user.click(button("Sign up"));
  expect(up).toHaveBeenCalledTimes(2);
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

test("a successful sign-up goes to the library", async () => {
  up.mockResolvedValue(accepted);
  render(<SignUpPage />);
  const user = await fillIn("  new@example.com ", "long enough");

  await user.click(button("Sign up"));
  expect(up).toHaveBeenCalledWith({ email: "new@example.com", password: "long enough" });
  expect(router.replace).toHaveBeenCalledWith("/library");
  expect(screen.queryByRole("alert")).toBeNull();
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
