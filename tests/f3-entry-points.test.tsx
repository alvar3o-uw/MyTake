// F3's ways in and out on screens that already exist: "Forgot password?" on sign-in (AC1), the sign-in notice after a
// reset (AC7), "Account" in the library's top bar (AC10) and the landing's notice after a delete (AC12).
import { act, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { expect, test, vi } from "vitest";
import { Landing } from "@/app/_landing/landing";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem } from "@/app/library/types";
import SignInPage from "@/app/sign-in/page";
import SignUpPage from "@/app/sign-up/page";
import { libraryView } from "./library-fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/auth-client", () => ({ signUp: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }));
vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));

const loading = new Promise<LibraryItem[]>(() => {});
const params = (values: Record<string, string>) => Promise.resolve(values);

async function show(page: ReactElement) {
  await act(async () => {
    render(page);
  });
}

// ---- AC1: Forgot password? ----

test("sign-in has Forgot password? on the Password label's row, opening /forgot-password", async () => {
  await show(<SignInPage />);

  const link = screen.getByRole("link", { name: "Forgot password?" });
  expect(link.getAttribute("href")).toBe("/forgot-password");
  const label = screen.getByText("Password", { selector: "label" });
  expect(link.parentElement).toBe(label.parentElement);
  // It comes after the label, before the field.
  expect(label.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(link.compareDocumentPosition(screen.getByLabelText("Password")) & Node.DOCUMENT_POSITION_FOLLOWING)
    .toBeTruthy();
});

test("sign-up has no Forgot password? link", async () => {
  await show(<SignUpPage />);

  expect(screen.queryByRole("link", { name: "Forgot password?" })).toBeNull();
});

// ---- AC7: the notice after a reset ----

test("sign-in with ?reset=done says the password changed, as a status above the form", async () => {
  await show(<SignInPage searchParams={params({ reset: "done" })} />);

  const notice = await screen.findByRole("status");
  expect(notice.textContent).toBe("Password changed. Sign in with your new password.");
  const form = document.querySelector("form")!;
  expect(notice.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("sign-in without ?reset=done shows no notice", async () => {
  await show(<SignInPage searchParams={params({ reset: "nope" })} />);

  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText(/Password changed/)).toBeNull();
});

// ---- AC10: Account in the library's top bar ----

test("the library's top bar has Account beside Sign out, opening /account", async () => {
  await show(<LibraryScreen library={libraryView()} />);

  const bar = screen.getByRole("banner");
  const account = within(bar).getByRole("link", { name: "Account" });
  expect(account.getAttribute("href")).toBe("/account");
  const signOut = within(bar).getByRole("button", { name: "Sign out" });
  expect(account.compareDocumentPosition(signOut) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(account.parentElement!.contains(signOut)).toBe(true);
});

// ---- AC12: the notice after a delete ----

test("the landing with ?account=deleted says the account was deleted, above the headline", async () => {
  await show(<Landing sample={loading} searchParams={params({ account: "deleted" })} />);

  const notice = await screen.findByRole("status");
  expect(notice.textContent).toBe("Your account was deleted.");
  const headline = screen.getByRole("heading", { level: 1, name: "Your take on what you watch." });
  expect(notice.compareDocumentPosition(headline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("banner").contains(notice)).toBe(false);
});

test("the landing without ?account=deleted shows no notice", async () => {
  await show(<Landing sample={loading} searchParams={params({})} />);

  expect(screen.queryByText("Your account was deleted.")).toBeNull();
});
