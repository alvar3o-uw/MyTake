import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { ConfirmEmailForm } from "@/app/confirm-email/confirm-email-form";
import SignUpPage from "@/app/sign-up/page";
import { confirmEmail, signOut, signUp } from "@/lib/auth-client";

const router = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/auth-client", () => ({ confirmEmail: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), signUp: vi.fn() }));

const confirm = vi.mocked(confirmEmail);
const load = vi.fn();
const realLocation = window.location;
const firstEmail = "first@example.test";
const secondEmail = "second@example.test";
const otherEmail = "other@example.test";
const brokenHeading = "This link is broken or has expired";

const tokenFor = (email: string) => `header.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.signature`;
const refused = (status: number, code: string) => ({ data: null, error: { status, code, statusText: "", message: "Refused" } });
const confirmButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Confirm Email" });
const typePassword = (value: string) => fireEvent.change(screen.getByLabelText("Password"), { target: { value } });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("location", {
    get pathname() { return realLocation.pathname; },
    get search() { return realLocation.search; },
    get hash() { return realLocation.hash; },
    replace: load,
  });
});

afterEach(() => vi.unstubAllGlobals());

async function openConfirm(token?: string, email: string | null = null) {
  const signedInAs = Promise.resolve(email);
  window.history.replaceState(null, "", `/confirm-email${token ? `#token=${token}` : ""}`);
  await act(async () => {
    render(<Suspense><ConfirmEmailForm signedInAs={signedInAs} /></Suspense>);
  });
}

function openAnother(token: string) {
  window.history.replaceState(null, "", `/confirm-email#token=${token}`);
  fireEvent(window, new HashChangeEvent("hashchange"));
}

test.each(["missing", "rejected"])("a signed-in visitor can sign out to recover from a %s confirmation link", async (link) => {
  vi.mocked(signOut).mockResolvedValue({ data: { success: true }, error: null });
  confirm.mockResolvedValue(refused(401, "TOKEN_EXPIRED"));
  const user = userEvent.setup();
  await openConfirm(link === "rejected" ? tokenFor(firstEmail) : undefined, otherEmail);
  if (link === "rejected") {
    typePassword("a password");
    await user.click(confirmButton());
  }

  await screen.findByRole("heading", { name: brokenHeading });
  expect(screen.getByText(`You're signed in as ${otherEmail}. Sign out to sign in and get a new link.`)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Forgot Password?" }).getAttribute("href")).toBe("/forgot-password");
  expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Sign Out" }));
  expect(signOut).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledExactlyOnceWith("/sign-in");
});

test("another link keeps confirmation busy until the first POST succeeds and reloads the page", async () => {
  const reply = Promise.withResolvers<Awaited<ReturnType<typeof confirmEmail>>>();
  confirm.mockReturnValueOnce(reply.promise).mockResolvedValue(refused(500, "INTERNAL_SERVER_ERROR"));
  await openConfirm(tokenFor(firstEmail), otherEmail);
  typePassword("a password");
  fireEvent.click(confirmButton());

  openAnother(tokenFor(secondEmail));
  expect(realLocation.hash).toBe("");
  expect.soft(confirmButton().getAttribute("aria-busy")).toBe("true");
  expect.soft(confirmButton().disabled).toBe(true);
  fireEvent.submit(confirmButton().closest("form")!);
  expect.soft(confirm).toHaveBeenCalledTimes(1);

  await act(async () => reply.resolve({ data: { status: "confirmed" }, error: null }));
  expect(load).toHaveBeenCalledExactlyOnceWith("/library?verified=1");
});

test.each([400, 401, 429, 500, "network"])("a %s failure releases confirmation to the queued link", async (failure) => {
  const reply = Promise.withResolvers<Awaited<ReturnType<typeof confirmEmail>>>();
  confirm.mockReturnValueOnce(reply.promise);
  await openConfirm(tokenFor(firstEmail), otherEmail);
  typePassword("a password");
  fireEvent.click(confirmButton());

  const second = tokenFor(secondEmail);
  openAnother(second);
  expect.soft(confirmButton().disabled).toBe(true);
  await act(async () => {
    if (typeof failure === "number") reply.resolve(refused(failure, "REFUSED"));
    else reply.reject(new TypeError("Failed to fetch"));
  });

  expect(screen.getByText(`You're signed in as ${otherEmail}. Confirming signs you in as ${secondEmail} instead.`)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: brokenHeading })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(load).not.toHaveBeenCalled();
  expect(confirmButton().disabled).toBe(false);

  confirm.mockResolvedValue({ data: { status: "confirmed" }, error: null });
  typePassword("second password");
  fireEvent.click(confirmButton());
  expect(confirm).toHaveBeenLastCalledWith({ token: second, password: "second password" });
});

test("the two broken-link recovery hit areas have at least 8px vertical clearance", async () => {
  const tokens = readFileSync("app/tokens.css", "utf8");
  const spacing = new Map([...tokens.matchAll(/(--mt-space-\d+): (\d+px);/g)].map(([, name, value]) => [name, value]));
  const style = document.createElement("style");
  // jsdom can read the computed spacing but does not lay out the hit areas.
  style.textContent = readFileSync("app/_site/site.css", "utf8")
    .replace(/var\((--mt-space-\d+)\)/g, (written, name) => spacing.get(name) ?? written);
  document.head.append(style);
  onTestFinished(() => style.remove());
  await openConfirm();

  const signIn = screen.getByRole("link", { name: "Sign in" });
  const forgot = screen.getByRole("link", { name: "Forgot Password?" });
  const gap = parseFloat(getComputedStyle(forgot.closest(".auth-done")!).gap);
  const offset = parseFloat(getComputedStyle(forgot.parentElement!).marginTop);
  const clearance = gap + offset + parseFloat(getComputedStyle(signIn).marginBottom) + parseFloat(getComputedStyle(forgot).marginTop);
  expect(clearance).toBeGreaterThanOrEqual(8);
});

test("sign-up sends a 129-character password in full and shows the server's length error on the field", async () => {
  vi.mocked(signUp).mockResolvedValue(refused(400, "PASSWORD_TOO_LONG"));
  render(<SignUpPage />);
  const user = userEvent.setup();
  const email = "new@example.test";
  const password = "a".repeat(128) + "b";
  const field = screen.getByLabelText<HTMLInputElement>("Password");

  await user.type(screen.getByLabelText("Email"), email);
  await user.type(field, password);
  await user.click(screen.getByRole("button", { name: "Sign Up" }));

  expect(signUp).toHaveBeenCalledExactlyOnceWith({ email, password });
  const error = await screen.findByRole("alert");
  expect(error.textContent).toBe("Use at most 128 characters");
  expect(field.getAttribute("aria-describedby")).toBe(error.id);
  expect(field.getAttribute("aria-invalid")).toBe("true");
});
