// F7 Account extras, slice 3 (the screen): the stats (AC9–AC14), Change Password (AC3–AC5, AC7) and the page order
// (AC15). Stats are integer tenths, as getAccountStats returns them; episode names arrive separately and may never.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AccountScreen } from "@/app/account/account-screen";
import { changePassword } from "@/lib/auth-client";
import type { AccountStats } from "@/lib/dal";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn(), deleteUser: vi.fn(), changePassword: vi.fn() }));

const change = vi.mocked(changePassword);
const leave = vi.fn();

beforeEach(() => {
  change.mockReset();
  leave.mockReset();
  vi.stubGlobal("location", { ...window.location, replace: leave, assign: leave });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

type View = AccountStats["views"]["all"];
type Title = View["topTitles"][number];
type Episode = View["topEpisodes"][number];
type EpisodeName = { entryId: string; tmdbEpisodeId: number; name: string | null; stillUrl: string | null };

const view = (fields: Partial<View> = {}): View => ({
  count: 0, averageRating: null, histogram: Array(11).fill(0), topTitles: [], topEpisodes: [], ...fields,
});
const title = (entryId: string, mediaType: Title["mediaType"], name: string, rating: number): Title =>
  ({ entryId, mediaType, name, rating });
const episode = (entryId: string, tmdbEpisodeId: number, showName: string, seasonNumber: number, episodeNumber: number,
  rating: number): Episode => ({ entryId, tmdbId: 1000 + tmdbEpisodeId, tmdbEpisodeId, showName, seasonNumber, episodeNumber, rating });

const madMax = title("e-madmax", "movie", "Mad Max: Fury Road", 100);
const frieren = title("e-frieren", "tv", "Frieren: Beyond Journey's End", 94);
const severance = title("e-severance", "tv", "Severance", 92);
const toyStory = title("e-toystory", "movie", "Toy Story", 91);
const arcane = title("e-arcane", "tv", "Arcane", 90);
const ozymandias = episode("e-bb", 1, "Breaking Bad", 5, 14, 100);
const weWeAre = episode("e-severance", 2, "Severance", 1, 9, 98);
const mage = episode("e-frieren", 3, "Frieren: Beyond Journey's End", 1, 10, 92);

const full: AccountStats = {
  statusCounts: { watchlist: 11, watching: 12, watched: 37 },
  episodeRatings: { count: 42, averageRating: 84 },
  views: {
    all: view({
      count: 60, averageRating: 73, histogram: [0, 0, 0, 0, 4, 7, 7, 7, 9, 6, 1],
      topTitles: [madMax, frieren, severance, toyStory, arcane], topEpisodes: [ozymandias, weWeAre, mage],
    }),
    film: view({ count: 20, averageRating: 71, histogram: [0, 0, 0, 0, 2, 3, 3, 2, 3, 2, 1], topTitles: [madMax, toyStory] }),
    tv: view({
      count: 19, averageRating: 72, histogram: [0, 0, 0, 0, 0, 2, 2, 3, 4, 2, 0],
      topTitles: [severance, arcane], topEpisodes: [ozymandias, weWeAre],
    }),
    anime: view({ count: 21, averageRating: 77, histogram: [0, 0, 0, 0, 2, 2, 2, 2, 2, 2, 0], topTitles: [frieren], topEpisodes: [mage] }),
  },
};
const fullNames: EpisodeName[] = [
  { entryId: "e-bb", tmdbEpisodeId: 1, name: "Ozymandias", stillUrl: "https://image.tmdb.org/t/p/w300/oz.jpg" },
  { entryId: "e-severance", tmdbEpisodeId: 2, name: "The We We Are", stillUrl: null },
  { entryId: "e-frieren", tmdbEpisodeId: 3, name: null, stillUrl: null },
];
const empty: AccountStats = {
  statusCounts: { watchlist: 0, watching: 0, watched: 0 },
  episodeRatings: { count: 0, averageRating: null },
  views: { all: view(), film: view(), tv: view(), anime: view() },
};
const unrated: AccountStats = {
  statusCounts: { watchlist: 3, watching: 2, watched: 1 },
  episodeRatings: { count: 0, averageRating: null },
  views: { all: view({ count: 6 }), film: view({ count: 2 }), tv: view({ count: 3 }), anime: view({ count: 1 }) },
};

async function openAccount({ stats = full, names = Promise.resolve(fullNames) }: {
  stats?: AccountStats | Promise<AccountStats>; names?: Promise<EpisodeName[]>;
} = {}) {
  await act(async () => {
    render(<AccountScreen email={Promise.resolve("name@example.com")} stats={Promise.resolve(stats)} names={names} />);
  });
  return userEvent.setup();
}

const statsRegion = () => screen.getByRole("region", { name: "Stats" });
const tab = (name: string) => screen.getByRole("tab", { name });
const card = (name: string) => screen.getByRole("heading", { level: 3, name }).closest("section") as HTMLElement;
const queryCard = (name: string) => screen.queryByRole("heading", { level: 3, name });
const rows = (name: string) => within(within(card(name)).getByRole("list")).getAllByRole("listitem");

// ---- AC15: page order ----

test("the page reads Stats, then Email, then Change Password, then Delete Account", async () => {
  await openAccount();
  const main = screen.getByRole("main");
  const order = [
    within(main).getByRole("heading", { level: 2, name: "Stats" }),
    within(main).getByText("Email"),
    within(main).getByRole("heading", { level: 2, name: "Change Password" }),
    within(main).getByRole("heading", { level: 2, name: "Delete Account" }),
  ];
  for (let i = 1; i < order.length; i++) {
    expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});

// ---- AC9: counts per status and per medium ----

test("the stats show the status counts, one row per medium with count and average, and the episode row", async () => {
  await openAccount();
  const status = within(statsRegion()).getByRole("list", { name: "Titles by status" });
  expect(within(status).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["11Watchlist", "12Watching", "37Watched"]);

  const table = within(statsRegion()).getByRole("table");
  const row = (name: string) => within(table).getByRole("rowheader", { name }).closest("tr") as HTMLElement;
  expect(within(row("Film")).getByText("20 titles")).toBeTruthy();
  expect(within(row("Film")).getByText("7.1")).toBeTruthy();
  expect(within(row("Anime")).getByText("7.7")).toBeTruthy();
  expect(within(row("TV")).getByText("19 titles")).toBeTruthy();
  expect(within(row("TV")).getByText("7.2")).toBeTruthy();
  expect(within(row("Episodes")).getByText("42 rated")).toBeTruthy();
  expect(within(row("Episodes")).getByText("8.4")).toBeTruthy();
});

test("with no rated episodes the Episodes row reads None rated", async () => {
  await openAccount({ stats: { ...full, episodeRatings: { count: 0, averageRating: null } } });
  const row = within(statsRegion()).getByRole("rowheader", { name: "Episodes" }).closest("tr") as HTMLElement;
  expect(within(row).getByText("None rated")).toBeTruthy();
});

// ---- AC10: the chart ----

test("the chart has 11 bars, one per whole number, each with its accessible count", async () => {
  await openAccount();
  const chart = within(card("Your Ratings")).getByRole("list", { name: "Titles by your rating" });
  const bars = within(chart).getAllByRole("listitem");
  expect(bars).toHaveLength(11);
  expect(within(card("Your Ratings")).getByText("41 rated titles")).toBeTruthy();
  expect(within(bars[0]).getByText("0.0 to 0.9: 0 titles")).toBeTruthy();
  expect(within(bars[4]).getByText("4.0 to 4.9: 4 titles")).toBeTruthy();
  expect(within(bars[8]).getByText("8.0 to 8.9: 9 titles")).toBeTruthy();
  expect(within(bars[10]).getByText("10.0: 1 title")).toBeTruthy();
  // Each bar wears its band's colour.
  expect(bars.map((bar) => bar.querySelector("[data-band]")?.getAttribute("data-band") ?? null))
    .toEqual([null, null, null, null, "1", "2", "2", "3", "4", "5", "5"]);
});

// ---- AC11: top 5 titles ----

test("the top 5 titles list in order with their rating; shows link to their page, films don't", async () => {
  await openAccount();
  const items = rows("Top 5 Titles");
  expect(items.map((item) => within(item).getByText(/^\d+\.\d$/).textContent)).toEqual(["10.0", "9.4", "9.2", "9.1", "9.0"]);
  expect(within(items[0]).queryByRole("link")).toBeNull();
  expect(within(items[0]).getByText("Mad Max: Fury Road")).toBeTruthy();
  expect(within(items[0]).getByText("Film")).toBeTruthy();
  expect(within(items[1]).getByRole("link", { name: "Frieren: Beyond Journey's End" }).getAttribute("href")).toBe("/shows/e-frieren");
  expect(within(items[1]).getByText("Anime")).toBeTruthy();
  expect(within(items[2]).getByText("TV")).toBeTruthy();
  expect(within(items[3]).queryByRole("link")).toBeNull();
});

// ---- AC12: top 5 episodes ----

test("the top 5 episodes show the show (linked), the episode code, its name when known, and the rating", async () => {
  await openAccount();
  const items = rows("Top 5 Episodes");
  expect(items).toHaveLength(3);
  expect(within(items[0]).getByRole("link", { name: "Breaking Bad" }).getAttribute("href")).toBe("/shows/e-bb");
  expect(within(items[0]).getByText("S5E14")).toBeTruthy();
  expect(items[0].textContent).toContain("Ozymandias");
  expect(within(items[0]).getByText("10.0")).toBeTruthy();
  expect(items[0].querySelector("img")?.getAttribute("src")).toBe("https://image.tmdb.org/t/p/w300/oz.jpg");
  // No still: a plain tile of the same size.
  expect(items[1].querySelector("img")).toBeNull();
  expect(items[1].querySelector(".acct-still")).toBeTruthy();
  expect(items[1].textContent).toContain("The We We Are");
  // No name: the code alone.
  expect(within(items[2]).getByText("S1E10")).toBeTruthy();
  expect(items[2].textContent).not.toContain("·");
});

test("while episode names are on their way (TMDB slow), the rest of the stats and the rows show without names", async () => {
  await openAccount({ names: new Promise(() => {}) });
  expect(within(statsRegion()).getByRole("table")).toBeTruthy();
  const items = rows("Top 5 Episodes");
  expect(items).toHaveLength(3);
  expect(within(items[0]).getByRole("link", { name: "Breaking Bad" })).toBeTruthy();
  expect(within(items[0]).getByText("S5E14")).toBeTruthy();
  expect(items[0].textContent).not.toContain("Ozymandias");
  expect(items[0].querySelector("img")).toBeNull();
  expect(items[0].querySelector(".acct-still")).toBeTruthy();
});

// ---- AC13: the switch ----

test("All is the default; Film shows only films and hides the episodes; TV shows its own titles and episodes", async () => {
  const user = await openAccount();
  expect(within(screen.getByRole("tablist", { name: "Ratings for" })).getAllByRole("tab").map((item) => item.textContent))
    .toEqual(["All", "Film", "TV", "Anime"]);
  expect(tab("All").getAttribute("aria-selected")).toBe("true");

  await user.click(tab("Film"));
  expect(tab("Film").getAttribute("aria-selected")).toBe("true");
  expect(within(card("Your Ratings")).getByText("16 rated titles")).toBeTruthy();
  expect(rows("Top 5 Titles").map((item) => within(item).getByText(/^\d+\.\d$/).textContent)).toEqual(["10.0", "9.1"]);
  expect(queryCard("Top 5 Episodes")).toBeNull();
  // The counts above the switch never change with it.
  expect(within(statsRegion()).getByText("37")).toBeTruthy();

  await user.click(tab("TV"));
  expect(within(card("Your Ratings")).getByText("13 rated titles")).toBeTruthy();
  expect(rows("Top 5 Titles")).toHaveLength(2);
  expect(rows("Top 5 Episodes")).toHaveLength(2);
});

test("arrow keys move between the switch's tabs", async () => {
  const user = await openAccount();
  act(() => tab("All").focus());
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(tab("Film"));
  expect(tab("Film").getAttribute("aria-selected")).toBe("true");
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(tab("TV"));
});

test("a medium with no ratings says so in the chart and the lists", async () => {
  const user = await openAccount({
    stats: { ...full, views: { ...full.views, anime: view({ count: 4 }) } },
  });
  const row = within(statsRegion()).getByRole("rowheader", { name: "Anime" }).closest("tr") as HTMLElement;
  expect(within(row).getByText("4 titles")).toBeTruthy();
  expect(within(row).getByText("–")).toBeTruthy();
  await user.click(tab("Anime"));
  expect(within(card("Your Ratings")).getByText("No ratings yet.")).toBeTruthy();
  expect(within(card("Your Ratings")).queryByRole("list")).toBeNull();
  expect(within(card("Top 5 Titles")).getByText("No rated titles yet.")).toBeTruthy();
  expect(within(card("Top 5 Episodes")).getByText("No rated episodes yet.")).toBeTruthy();
});

// ---- AC14: empty and no-ratings ----

test("with no entries the stats area shows one line in place of the stats", async () => {
  await openAccount({ stats: empty, names: Promise.resolve([]) });
  const region = statsRegion();
  expect(region.querySelector(".acct-line")?.textContent).toBe("Add a title to see your stats.");
  expect(within(region).getByRole("link", { name: "Add a title" }).getAttribute("href")).toBe("/library");
  expect(within(region).queryByRole("table")).toBeNull();
  expect(within(region).queryByRole("tablist")).toBeNull();
  expect(within(region).queryByRole("list")).toBeNull();
});

// ---- Review fixes (B4, B5) ----

test("a failed stats read says so with one Try Again in their place, and the rest of Account still works", async () => {
  const refresh = vi.fn();
  const failed = Promise.reject(new Error("read failed"));
  failed.catch(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => {
    render(
      <AppRouterContext.Provider value={{ refresh } as never}>
        <AccountScreen email={Promise.resolve("a@example.com")} stats={failed} names={Promise.resolve([])} />
      </AppRouterContext.Provider>,
    );
  });
  const region = statsRegion();
  expect(within(region).getByRole("alert").textContent).toBe("Couldn't load your stats. Check your connection and try again.");
  expect(within(region).getAllByRole("button").map((button) => button.textContent)).toEqual(["Try Again"]);
  expect(within(region).queryByRole("table")).toBeNull();
  expect(screen.getByText("a@example.com")).toBeTruthy();
  expect((screen.getByLabelText("Current Password") as HTMLInputElement).readOnly).toBe(false);
  expect(screen.getByRole("button", { name: "Delete Account" })).toBeTruthy();

  await act(async () => fireEvent.click(within(region).getByRole("button", { name: "Try Again" })));
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("each ranked show row has one link to its show, which covers the row; film rows have none", async () => {
  await openAccount();
  for (const item of [...rows("Top 5 Titles"), ...rows("Top 5 Episodes")]) {
    const links = within(item).queryAllByRole("link");
    const film = item.textContent!.includes("Mad Max") || item.textContent!.includes("Toy Story");
    expect(links).toHaveLength(film ? 0 : 1);
    // The row is the link's positioned box: its ::after spans the row (site.css), measured in the browser tests.
    if (!film) expect(links[0].closest(".acct-name")?.closest("li")).toBe(item);
  }
});

test("with entries but no ratings the counts show, and the chart and top 5s say there are no ratings yet", async () => {
  await openAccount({ stats: unrated, names: Promise.resolve([]) });
  const status = within(statsRegion()).getByRole("list", { name: "Titles by status" });
  expect(within(status).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["3Watchlist", "2Watching", "1Watched"]);
  expect(within(card("Your Ratings")).getByText("No ratings yet.")).toBeTruthy();
  expect(within(card("Top 5 Titles")).getByText("No rated titles yet.")).toBeTruthy();
  expect(within(card("Top 5 Episodes")).getByText("No rated episodes yet.")).toBeTruthy();
});

test("while the stats are read, the stats area shows its loading shapes", async () => {
  await act(async () => {
    render(<AccountScreen email={Promise.resolve("a@example.com")} stats={new Promise(() => {})} names={new Promise(() => {})} />);
  });
  const region = statsRegion();
  expect(region.querySelector('[aria-busy="true"] [data-slot="skeleton"]')).toBeTruthy();
  expect(within(region).getByText("Loading your stats")).toBeTruthy();
  // The rest of the page doesn't wait.
  expect(screen.getByRole("heading", { level: 2, name: "Change Password" })).toBeTruthy();
});

// ---- Change Password: AC3–AC5, AC7 ----

const current = () => screen.getByLabelText("Current Password") as HTMLInputElement;
const fresh = () => screen.getByLabelText("New Password") as HTMLInputElement;
const confirm = () => screen.getByLabelText("Confirm New Password") as HTMLInputElement;
const changeButton = () => screen.getByRole("button", { name: "Change Password" }) as HTMLButtonElement;
const description = (element: HTMLElement) => (element.getAttribute("aria-describedby") ?? "").split(" ")
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const refused = (status: number, code?: string) =>
  ({ data: null, error: { status, code, statusText: "", message: "Refused" } }) as never;

async function fill(user: ReturnType<typeof userEvent.setup>, now: string, next: string, again = next) {
  if (now) await user.type(current(), now);
  if (next) await user.type(fresh(), next);
  if (again) await user.type(confirm(), again);
}

test("Change Password has its three fields, the hint and the line, and posts with method post", async () => {
  await openAccount();
  const section = screen.getByRole("region", { name: "Change Password" });
  expect(within(section).getByText("Signs you out on your other devices.")).toBeTruthy();
  expect(current().autocomplete).toBe("current-password");
  expect(fresh().autocomplete).toBe("new-password");
  expect(confirm().autocomplete).toBe("new-password");
  expect(description(fresh())).toBe("At least 8 characters");
  expect(changeButton().closest("form")!.getAttribute("method")).toBe("post");
});

test("an empty current password, a short new one or a mismatch are refused on their fields before sending", async () => {
  const user = await openAccount();

  await user.click(changeButton());
  expect(description(current())).toBe("Enter your current password");
  expect(current().getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(current());

  await fill(user, "old password", "short");
  await user.click(changeButton());
  expect(description(fresh())).toBe("Use at least 8 characters");
  expect(fresh().getAttribute("aria-invalid")).toBe("true");
  expect(current().getAttribute("aria-invalid")).toBeNull();
  expect(document.activeElement).toBe(fresh());

  await user.clear(fresh());
  await user.clear(confirm());
  await user.type(fresh(), "a long new password");
  await user.type(confirm(), "another new password");
  await user.click(changeButton());
  expect(description(confirm())).toBe("Passwords don't match");
  expect(confirm().getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(confirm());
  expect(change).not.toHaveBeenCalled();
});

test("a wrong current password (400 INVALID_PASSWORD) says so on that field and focuses it (AC3)", async () => {
  change.mockResolvedValue(refused(400, "INVALID_PASSWORD"));
  const user = await openAccount();
  await fill(user, "not it", "a long new password");

  await user.click(changeButton());
  expect(change).toHaveBeenCalledWith({
    currentPassword: "not it", newPassword: "a long new password", revokeOtherSessions: true,
  });
  await screen.findByText("That's not your current password.");
  expect(description(current())).toBe("That's not your current password.");
  expect(current().getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(current());
  expect(current().value).toBe("not it");
});

test("a pasted new password over 128 characters is kept whole and refused on its field before sending (A4)", async () => {
  const user = await openAccount();
  const long = "x".repeat(129);
  await user.type(current(), "old password");
  await user.click(fresh());
  await user.paste(long);
  await user.click(confirm());
  await user.paste(long);
  expect(fresh().value).toHaveLength(129);
  expect(fresh().maxLength).toBe(-1);

  await user.click(changeButton());
  expect(description(fresh())).toBe("Use at most 128 characters");
  expect(document.activeElement).toBe(fresh());
  expect(change).not.toHaveBeenCalled();
});

test("a 401 (the session ended) says so with a link to sign in and clears the fields (B3)", async () => {
  change.mockResolvedValue(refused(401, "UNAUTHORIZED"));
  const user = await openAccount();
  await fill(user, "old password", "a long new password");

  await user.click(changeButton());
  const alert = await screen.findByText(/Your session ended\./);
  expect(alert.getAttribute("role")).toBe("alert");
  expect(alert.textContent).toBe("Your session ended. Sign In to change your password.");
  expect(within(alert).getByRole("link", { name: "Sign In" }).getAttribute("href")).toBe("/sign-in");
  expect(document.activeElement).toBe(alert);
  expect([current(), fresh(), confirm()].map((field) => field.value)).toEqual(["", "", ""]);
  expect(alert.textContent).not.toContain("connection");
});

test.each([
  ["PASSWORD_TOO_SHORT", "Use at least 8 characters"],
  ["PASSWORD_TOO_LONG", "Use at most 128 characters"],
])("the server's %s goes on the new-password field (AC4)", async (code, text) => {
  change.mockResolvedValue(refused(400, code));
  const user = await openAccount();
  await fill(user, "old password", "a long new password");

  await user.click(changeButton());
  await screen.findByText(text);
  expect(description(fresh())).toBe(text);
  expect(document.activeElement).toBe(fresh());
});

test.each([
  ["a 429", () => change.mockResolvedValue(refused(429)), "Too many attempts. Wait a few seconds and try again."],
  ["any other refusal", () => change.mockResolvedValue(refused(500)), "Couldn't change your password. Check your connection and try again."],
  ["no answer", () => change.mockRejectedValue(new TypeError("Failed to fetch")), "Couldn't change your password. Check your connection and try again."],
])("%s shows its alert and keeps the fields (AC5)", async (_, refuse, text) => {
  refuse();
  const user = await openAccount();
  await fill(user, "old password", "a long new password");

  await user.click(changeButton());
  const alert = await screen.findByText(text);
  expect(alert.getAttribute("role")).toBe("alert");
  expect(document.activeElement).toBe(alert);
  expect(current().value).toBe("old password");
});

test("a change in progress keeps its label, locks the fields and ignores a second submit", async () => {
  let finish: (value: never) => void = () => {};
  change.mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
  const user = await openAccount();
  await fill(user, "old password", "a long new password");
  const submit = changeButton();

  fireEvent.click(submit);
  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled).toBe(true);
  expect(submit.textContent).toBe("Change Password");
  expect([current(), fresh(), confirm()].every((field) => field.readOnly)).toBe(true);
  fireEvent.submit(submit.closest("form")!);
  expect(change).toHaveBeenCalledTimes(1);

  await act(async () => finish(refused(500)));
  expect(submit.getAttribute("aria-busy")).toBeNull();
  expect(current().readOnly).toBe(false);
});

test("a change that succeeds clears all three fields, says so in a status region and stays on Account (AC7)", async () => {
  change.mockResolvedValue({ data: { token: "t", user: {} }, error: null } as never);
  const user = await openAccount();
  await fill(user, "old password", "a long new password");

  await user.click(changeButton());
  const status = await screen.findByRole("status");
  expect(status.textContent).toBe("Password changed. Other devices are signed out.");
  expect([current(), fresh(), confirm()].map((field) => field.value)).toEqual(["", "", ""]);
  expect(changeButton().getAttribute("aria-busy")).toBeNull();
  expect(leave).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();

  // The notice goes once a field is edited again.
  await user.type(current(), "x");
  expect(screen.queryByRole("status")).toBeNull();
});
