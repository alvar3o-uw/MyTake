// About (AC10): TMDB's logo with its alt and link, and its notice word for word; the footer's About link on every
// page (AC10, "Given any page"), with Sign in and Sign up on the signed-out pages only; the top bar of the forms and
// About.
import { act, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { expect, test, vi } from "vitest";
import { Landing } from "@/app/_landing/landing";
import AboutPage from "@/app/about/page";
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

const NOTICE = "This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.";
const loading = new Promise<LibraryItem[]>(() => {});

async function show(page: ReactElement) {
  await act(async () => {
    render(page);
  });
}

const linkNames = (region: HTMLElement) => within(region).queryAllByRole("link").map((link) => link.textContent);
const href = (region: HTMLElement, name: string) => within(region).getByRole("link", { name }).getAttribute("href");

test("About says what MyTake is and credits TMDB with its logo, a link to TMDB and its notice word for word", async () => {
  await show(<AboutPage />);

  const main = screen.getByRole("main");
  expect(within(main).getByRole("heading", { level: 1, name: "About MyTake" })).toBeTruthy();
  expect(within(main).getByText(/log films, TV and anime/)).toBeTruthy();
  expect(within(main).getByText("Titles, posters and stills come from TMDB.")).toBeTruthy();
  const logo = within(main).getByRole("img", { name: "TMDB" });
  expect(logo.getAttribute("src")).toBe("/tmdb-logo.svg");
  expect(logo.closest("a")?.getAttribute("href")).toBe("https://www.themoviedb.org");
  expect(within(main).getByText(NOTICE)).toBeTruthy();
});

test.each([
  ["the landing", <Landing key="landing" sample={loading} />],
  ["sign-in", <SignInPage key="sign-in" />],
  ["sign-up", <SignUpPage key="sign-up" />],
  ["About", <AboutPage key="about" />],
])("the footer on %s has MyTake., About, Sign in and Sign up", async (_, page) => {
  await show(page);

  const footer = screen.getByRole("contentinfo");
  expect(linkNames(footer)).toEqual(["MyTake.", "About", "Sign in", "Sign up"]);
  expect(href(footer, "MyTake, home")).toBe("/");
  expect(href(footer, "About")).toBe("/about");
  expect(href(footer, "Sign in")).toBe("/sign-in");
  expect(href(footer, "Sign up")).toBe("/sign-up");
});

test("the footer on the library has MyTake. and About, after the list", async () => {
  await show(<LibraryScreen library={libraryView()} />);

  const footer = screen.getByRole("contentinfo");
  expect(linkNames(footer)).toEqual(["MyTake.", "About"]);
  expect(href(footer, "About")).toBe("/about");
  expect(screen.getByRole("main").compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test.each([
  ["sign-in", <SignInPage key="sign-in" />, ["Sign up"]],
  ["sign-up", <SignUpPage key="sign-up" />, ["Sign in"]],
  ["About", <AboutPage key="about" />, ["Sign in", "Sign up"]],
  ["the landing", <Landing key="landing" sample={loading} />, ["Sign in", "Sign up"]],
])("the top bar on %s links MyTake. home, then the account pages but the one you're on", async (_, page, account) => {
  await show(page);

  const bar = screen.getByRole("banner");
  expect(linkNames(bar)).toEqual(["MyTake.", ...account]);
  expect(href(bar, "MyTake, home")).toBe("/");
  for (const name of account) expect(href(bar, name)).toBe(name === "Sign in" ? "/sign-in" : "/sign-up");
});
