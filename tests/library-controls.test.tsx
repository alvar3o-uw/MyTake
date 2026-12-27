// F4 slice 4, the library screen's side of filtering, sorting and paging: the controls row and head (AC8), the pager
// (AC9), the filtered-empty state (AC10), entry links that keep the list keys (AC11), the after-add notice (AC12) and
// edits and deletes matching the refreshed server page (AC15).
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { startTransition } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  addEntryAction, deleteEntryAction, saveShowEditsAction, updateEntryAction,
} from "@/app/actions/entries";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem, LibraryView } from "@/app/library/types";
import type { LibrarySearchParams } from "@/lib/library-query";
import { addField, copperKite, kiteResult, paperMaze, quietHarbor, reply, stubSearch } from "./library-fixtures";
import { markWatched } from "./mark-watched";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
  saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const add = vi.mocked(addEntryAction);
const update = vi.mocked(updateEntryAction);
const remove = vi.mocked(deleteEntryAction);
const saveShow = vi.mocked(saveShowEditsAction);
const stamps = { userId: "u1", progressRevision: 0, headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: new Date(), updatedAt: new Date() };

// Two more made-up entries, so a page can lose one and keep others.
const harborWatching: LibraryItem = { ...quietHarbor, status: "watching" };
const harborRated: LibraryItem = { ...quietHarbor, status: "watched", rating: 85 };

beforeEach(() => {
  vi.unstubAllGlobals();
  for (const mock of [add, update, remove, saveShow, router.push, router.replace, router.refresh]) mock.mockReset();
  stubSearch(() => reply([kiteResult]));
});

afterEach(() => {
  vi.restoreAllMocks();
});

function view(items: LibraryItem[], { total = items.length, page = 1, pageCount = 1 } = {}): Promise<LibraryView> {
  return Promise.resolve({ items, total, page, pageCount, linkedEntry: null });
}

function urlFor(search: LibrarySearchParams) {
  const params = new URLSearchParams(search as Record<string, string>);
  return params.size ? `/library?${params}` : "/library";
}

/** Renders the screen at `search` (the URL says the same); `next` hands it a new view, as a navigation or the
 *  refresh after a save does. */
async function show(search: LibrarySearchParams, library: Promise<LibraryView>) {
  window.history.replaceState(null, "", urlFor(search));
  const user = userEvent.setup();
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(<LibraryScreen library={library} search={search} />);
  });
  const next = (nextSearch: LibrarySearchParams, nextLibrary: Promise<LibraryView>) => act(async () => {
    window.history.replaceState(null, "", urlFor(nextSearch));
    rendered.rerender(<LibraryScreen library={nextLibrary} search={nextSearch} />);
  });
  return { user, next, rendered };
}

/** The query of a URL as a plain object, so key order doesn't matter. */
const keysOf = (url: string | null | undefined) => {
  const [path, query = ""] = (url ?? "").split("?");
  return { path, ...Object.fromEntries(new URLSearchParams(query)) };
};
// A filter or sort change carries the list crossfade's transition type (F5b AC11g); page jumps don't.
const crossfade = { scroll: false, transitionTypes: ["library-list"] };
const pushed = () => router.push.mock.calls.map(([url, options]) => ({ ...keysOf(url), options }));
const group = (name: string) => screen.getByRole("group", { name });
const pressed = (element: HTMLElement) => element.getAttribute("aria-pressed");
const card = (name: string) => screen.queryByRole("link", { name: new RegExp(`^${name}`), hidden: true });
const cardNames = () => within(screen.getByRole("list", { name: "Your library", hidden: true }))
  .getAllByRole("link", { hidden: true }).map((link) => link.querySelector(".lib-title")?.textContent);
const sortTrigger = () => screen.getByRole("combobox", { name: "Sort" });
const sortOptions = async () => within(await screen.findByRole("listbox")).getAllByRole("option");
/** Opens Sort and clicks an option, as a pointer does. */
async function pickSort(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(sortTrigger());
  await user.click(await screen.findByRole("option", { name }));
}
const pager = () => screen.queryByRole("navigation", { name: "Pages" });
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const armDelay = () => act(() => new Promise((resolve) => setTimeout(resolve, 450))); // "Yes, Delete" arms after 400 ms

// ---- AC8: the controls row and the head ----

test("AC8 the controls row holds the medium and status groups, Unrated and a labelled Sort, showing the URL's picks", async () => {
  const { user } = await show({ medium: "film", status: "watched", sort: "title" }, view([copperKite]));

  const medium = group("Medium");
  expect(within(medium).getAllByRole("button").map((button) => [button.textContent, pressed(button)])).toEqual([
    ["All", "false"], ["Film", "true"], ["TV", "false"], ["Anime", "false"],
  ]);
  const status = group("Status");
  expect(within(status).getAllByRole("button").map((button) => [button.textContent, pressed(button)])).toEqual([
    ["All", "false"], ["Watchlist", "false"], ["Watching", "false"], ["Watched", "true"],
  ]);
  expect(pressed(screen.getByRole("button", { name: "Unrated" }))).toBe("false");
  const sort = sortTrigger();
  expect(sort.querySelector("[data-slot=select-value]")?.textContent).toBe("Title A–Z"); // the shown value, not the chevron
  await user.click(sort);
  expect((await sortOptions()).map((option) => option.textContent)).toEqual(["Your Rating", "Title A–Z", "Recently Added"]);
  expect(screen.getByText("1 title · Title A–Z")).toBeTruthy();
});

test("AC8 the open Sort marks the URL's pick as the chosen option, with a check", async () => {
  const { user } = await show({ sort: "recent" }, view([copperKite]));

  await user.click(sortTrigger());
  const options = await sortOptions();
  expect(options.map((option) => [option.textContent, option.getAttribute("aria-selected")])).toEqual([
    ["Your Rating", "false"], ["Title A–Z", "false"], ["Recently Added", "true"],
  ]);
  expect(options.map((option) => option.querySelector("svg") !== null)).toEqual([false, false, true]);
});

test("AC8 Sort works from the keyboard: Tab reaches it, Enter, Space and ArrowDown open it, arrows move, Enter picks, Escape closes and focus returns", async () => {
  const { user } = await show({ medium: "tv" }, view([copperKite]));
  const sort = sortTrigger();

  screen.getByRole("button", { name: "Unrated" }).focus();
  await user.tab();
  expect(document.activeElement).toBe(sort);

  await user.keyboard("{Enter}");
  await sortOptions();
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Your Rating")); // opens on the chosen option
  await user.keyboard("{ArrowDown}");
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Title A–Z"));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  expect(pushed()).toEqual([{ path: "/library", medium: "tv", sort: "title", options: crossfade }]);
  await waitFor(() => expect(document.activeElement).toBe(sort));

  for (const key of ["{ }", "{ArrowDown}"]) {
    await user.keyboard(key);
    await sortOptions();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(sort));
  }
  expect(pushed()).toHaveLength(1);
});

test("AC8 the head counts every match, not just this page's, and names the sort", async () => {
  const { next } = await show({}, view([copperKite, paperMaze], { total: 30, pageCount: 2 }));
  expect(screen.getByText("30 titles · Your Rating")).toBeTruthy();

  await next({ sort: "recent" }, view([paperMaze, copperKite], { total: 30, pageCount: 2 }));
  // The visible head, not its announcement (AC8's next test).
  expect(screen.getByText("30 titles · Recently Added", { ignore: "script, style, [role=status]" })).toBeTruthy();
  expect(screen.queryByText("30 titles · Your Rating")).toBeNull(); // the head shown before
});

test("AC8 changing a filter or the sort goes to page 1, keeps the other keys and keeps focus on that control", async () => {
  const search = { sort: "title", page: "2", verified: "1" };
  const { user, next } = await show(search, view([copperKite, paperMaze], { total: 30, page: 2, pageCount: 2 }));

  const film = within(group("Medium")).getByRole("button", { name: "Film" });
  await user.click(film);
  expect(pushed()).toEqual([
    { path: "/library", sort: "title", verified: "1", medium: "film", options: crossfade },
  ]);
  expect(document.activeElement).toBe(film);
  await next({ sort: "title", verified: "1", medium: "film" }, view([copperKite]));
  expect(pressed(film)).toBe("true");
  expect(document.activeElement).toBe(film);

  const unrated = screen.getByRole("button", { name: "Unrated" });
  await user.click(unrated);
  expect(pushed()[1]).toEqual({
    path: "/library", sort: "title", verified: "1", medium: "film", unrated: "1", options: crossfade,
  });
  expect(document.activeElement).toBe(unrated);

  const watching = within(group("Status")).getByRole("button", { name: "Watching" });
  await user.click(watching);
  expect(pushed()[2]).toMatchObject({ status: "watching", medium: "film", sort: "title" });
  expect(document.activeElement).toBe(watching);

  const sort = sortTrigger();
  await pickSort(user, "Recently Added");
  expect(pushed()[3]).toEqual({ path: "/library", sort: "recent", verified: "1", medium: "film", options: crossfade });
  await waitFor(() => expect(document.activeElement).toBe(sort));
  expect(pushed().every((url) => !("page" in url))).toBe(true);
});

test("AC8 the head is announced once after a change, never on first load", async () => {
  const { user, next } = await show({}, view([copperKite, paperMaze]));
  const region = screen.getByRole("status");
  const said: string[] = [];
  const observer = new MutationObserver(() => said.push(region.textContent ?? ""));
  observer.observe(region, { childList: true, characterData: true, subtree: true });

  expect(region.textContent).toBe("");
  expect(screen.getByText("2 titles · Your Rating").closest("[role=status], [aria-live]")).toBeNull();

  await pickSort(user, "Title A–Z");
  await next({ sort: "title" }, view([copperKite, paperMaze]));
  expect(region.textContent).toBe("2 titles · Title A–Z");
  await next({ sort: "title" }, view([copperKite, paperMaze])); // the same view again, as after a save
  observer.disconnect();

  expect(said.filter(Boolean)).toEqual(["2 titles · Title A–Z"]);
  expect(screen.getAllByRole("status").filter((status) => status.textContent?.includes("titles"))).toHaveLength(1);
});

// ---- The orange on the controls row and the pager (fix/themed-sort-and-accents) ----

/** The library's stylesheet with the tokens written in (as reset-screens.test.tsx does: jsdom can't resolve var()). */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
function addStyles() {
  const tokens = new Map([...read("../app/tokens.css").matchAll(/(--mt-[\w-]+):\s*([^;]+);/g)]
    .map(([, name, value]) => [name, value.trim()]));
  const style = document.createElement("style");
  style.textContent = read("../app/library/library.css")
    .replace(/var\((--mt-[\w-]+)\)/g, (written, name) => tokens.get(name) ?? written);
  document.head.append(style);
  onTestFinished(() => style.remove());
}
const accent = "rgb(255, 138, 61)";
const look = (element: Element) => {
  const style = getComputedStyle(element);
  return { color: style.color, fill: style.backgroundColor, ring: `${style.boxShadow} ${style.borderColor}` };
};

test("picks wear the orange tint: the Medium and Status picks, Unrated when on and this page; the rest stay neutral", async () => {
  addStyles();
  await show({ medium: "film", unrated: "1", page: "2" }, view([copperKite], { total: 60, page: 2, pageCount: 3 }));

  const picks = [
    within(group("Medium")).getByRole("button", { name: "Film" }),
    within(group("Status")).getByRole("button", { name: "All" }),
    screen.getByRole("button", { name: "Unrated" }),
    within(pager()!).getByRole("link", { name: "Page 2" }),
  ];
  for (const pick of picks) {
    expect(look(pick)).toMatchObject({ color: accent, fill: "rgba(255, 138, 61, 0.14)", ring: expect.stringContaining("rgba(255, 138, 61, 0.5)") });
  }
  for (const other of [within(group("Medium")).getByRole("button", { name: "TV" }), within(pager()!).getByRole("link", { name: "Page 3" })]) {
    expect(look(other).color).not.toBe(accent);
    expect(look(other).ring).not.toContain("255, 138, 61");
  }
});

test("Sort's chevron is orange, its trigger rings orange while open, and the chosen option's check is orange", async () => {
  addStyles();
  const { user } = await show({ sort: "title" }, view([copperKite]));
  const sort = sortTrigger();

  expect(getComputedStyle(sort.querySelector("svg")!).color).toBe(accent);
  expect(look(sort).ring).not.toContain("255, 138, 61");
  await user.click(sort);
  const options = await sortOptions();
  expect(look(sort).ring).toContain("rgba(255, 138, 61, 0.5)");

  // shadcn's SelectItem colours everything inside a focused item (its layered utility, written out here as Tailwind
  // builds it); the chosen option is focused on open, and its check must still paint orange itself.
  expect(read("../components/ui/select.tsx")).toContain("not-data-[variant=destructive]:focus:**:text-accent-foreground");
  const utility = document.createElement("style");
  utility.textContent = "@layer utilities { [data-slot=select-item]:not([data-variant=destructive]):focus * { color: rgb(243, 239, 233); } }";
  document.head.append(utility);
  onTestFinished(() => utility.remove());
  await waitFor(() => expect(document.activeElement).toBe(options[1]));
  // Lucide strokes with currentColor, which each path resolves against its own colour: the paths paint the check.
  const strokes = [...options[1].querySelectorAll("svg path")];
  expect(strokes.length).toBeGreaterThan(0);
  expect(strokes.map((path) => getComputedStyle(path).color)).toEqual(strokes.map(() => accent));
});

// ---- AC9: the pager ----

test("AC9 the pager has Previous, numbered links with this page marked, and Next, all keeping the filters and sort", async () => {
  await show({ medium: "tv", sort: "title", page: "2" }, view([paperMaze], { total: 60, page: 2, pageCount: 3 }));

  const nav = pager()!;
  const links = within(nav).getAllByRole("link");
  expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
    "Go to previous page", "Page 1", "Page 2", "Page 3", "Go to next page",
  ]);
  expect(links.map((link) => link.getAttribute("aria-current"))).toEqual([null, null, "page", null, null]);
  expect(links.map((link) => keysOf(link.getAttribute("href")))).toEqual([
    { path: "/library", medium: "tv", sort: "title" },
    { path: "/library", medium: "tv", sort: "title" },
    { path: "/library", medium: "tv", sort: "title", page: "2" },
    { path: "/library", medium: "tv", sort: "title", page: "3" },
    { path: "/library", medium: "tv", sort: "title", page: "3" },
  ]);
});

test("AC9 long ranges show ellipses, and the first and last pages drop Previous and Next", async () => {
  const numbers = () => within(pager()!).getAllByRole("link").map((link) => link.getAttribute("aria-label"));
  const gaps = () => pager()!.querySelectorAll('[data-slot="pagination-ellipsis"]').length;
  const { next } = await show({ page: "5" }, view([copperKite], { total: 240, page: 5, pageCount: 10 }));

  expect(numbers()).toEqual(["Go to previous page", "Page 1", "Page 4", "Page 5", "Page 6", "Page 10", "Go to next page"]);
  expect(gaps()).toBe(2);

  await next({}, view([copperKite], { total: 240, page: 1, pageCount: 10 }));
  expect(numbers()).toEqual(["Page 1", "Page 2", "Page 3", "Page 4", "Page 5", "Page 10", "Go to next page"]);
  expect(gaps()).toBe(1);

  await next({ page: "10" }, view([copperKite], { total: 240, page: 10, pageCount: 10 }));
  expect(numbers()).toEqual(["Go to previous page", "Page 1", "Page 6", "Page 7", "Page 8", "Page 9", "Page 10"]);
});

test("AC9 one page shows no pager", async () => {
  await show({ sort: "title" }, view([copperKite, paperMaze, quietHarbor]));
  expect(screen.getByRole("list", { name: "Your library" })).toBeTruthy();
  expect(pager()).toBeNull();
});

test("AC9 after a page jump, focus goes to the start of the list and its top comes into view", async () => {
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
  const { user, next } = await show({ status: "watched" }, view([copperKite], { total: 30, pageCount: 2 }));

  await user.click(within(pager()!).getByRole("link", { name: "Page 2" }));
  expect(pushed()).toEqual([{ path: "/library", status: "watched", page: "2", options: { scroll: false } }]);
  await next({ status: "watched", page: "2" }, view([harborRated], { total: 30, page: 2, pageCount: 2 }));

  const list = screen.getByRole("list", { name: "Your library" });
  expect(cardNames()).toEqual(["Shizuka Minato"]);
  expect(document.activeElement).toBe(list);
  expect(scrolled.mock.contexts.at(-1)).toBe(list);
  expect(scrolled.mock.calls.at(-1)?.[0]).toMatchObject({ block: "start" });
});

// ---- AC10: filters that match nothing ----

test("AC10 filters that match nothing say so, and Clear filters goes back to /library keeping the sort", async () => {
  const { user } = await show({ medium: "anime", status: "watchlist", sort: "recent" }, view([]));

  expect(screen.getByText("No titles match these filters")).toBeTruthy();
  expect(screen.queryByText("Your library is empty")).toBeNull();
  expect(screen.getByText("0 titles · Recently Added")).toBeTruthy();
  expect(group("Medium")).toBeTruthy(); // the controls stay, to change the filters

  await user.click(screen.getByRole("button", { name: "Clear Filters" }));
  expect(pushed()).toEqual([{ path: "/library", sort: "recent", options: crossfade }]);
});

test("AC10 an empty library still says so, with nothing to filter", async () => {
  await show({}, view([]));

  expect(screen.getByText("Your library is empty")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add a Title" })).toBeTruthy();
  expect(screen.queryByText("No titles match these filters")).toBeNull();
  expect(screen.queryByRole("group", { name: "Medium" })).toBeNull();
});

// ---- AC11: entry links keep the list keys ----

test("AC11 card links and the open entry keep the list keys, and closing the panel leaves them", async () => {
  const { user } = await show({ sort: "title", page: "2" }, view([copperKite, paperMaze], { total: 26, page: 2, pageCount: 2 }));

  expect(keysOf(card("Copper Kite")!.getAttribute("href")))
    .toEqual({ path: "/library", entry: copperKite.id, sort: "title", page: "2" });

  await user.click(card("Copper Kite")!);
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  expect(keysOf(window.location.pathname + window.location.search))
    .toEqual({ path: "/library", sort: "title", page: "2", entry: copperKite.id });

  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await closed();
  expect(keysOf(window.location.pathname + window.location.search)).toEqual({ path: "/library", sort: "title", page: "2" });
  expect(router.push).not.toHaveBeenCalled();
});

// ---- AC12: the after-add notice ----

async function addKite(search: LibrarySearchParams, placement: { hidden: boolean; page: number }) {
  add.mockResolvedValue({ ok: true, entry: { ...copperKite, ...stamps, take: null }, placement });
  const shown = await show(search, view([paperMaze], { total: 30, pageCount: 2 }));
  await shown.user.type(addField(), "kite");
  await shown.user.click(await screen.findByRole("option", { name: /Copper Kite/ }));
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  await shown.user.click(within(dialog).getByRole("button", { name: "Add to Library" }));
  await closed();
  return shown;
}

const notice = () => screen.queryAllByRole("status").find((status) => status.textContent?.startsWith("Added"));

test("AC12 after an add the person stays on their page and the notice links to the title's page", async () => {
  await addKite({ sort: "title" }, { hidden: false, page: 2 });

  expect(add.mock.calls[0][1]).toEqual({ sort: "title" });
  expect(notice()?.textContent).toBe("Added Copper Kite · page 2");
  const link = within(notice()!).getByRole("link", { name: "page 2" });
  expect(keysOf(link.getAttribute("href"))).toEqual({ path: "/library", sort: "title", page: "2" });
  expect(router.push).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  expect(cardNames()).toEqual(["Paper Maze"]);
});

test("AC12 when the filters hide the new title, the notice links to its page among all titles under the same sort", async () => {
  const { user } = await addKite({ status: "watching", sort: "title" }, { hidden: true, page: 3 });

  expect(notice()?.textContent).toBe("Added Copper Kite · page 3 of all titles");
  const link = within(notice()!).getByRole("link", { name: "page 3" });
  expect(keysOf(link.getAttribute("href"))).toEqual({ path: "/library", sort: "title", page: "3" });

  await user.click(link);
  expect(pushed()).toEqual([{ path: "/library", sort: "title", page: "3", options: crossfade }]);
});

test("AC12 the notice stays through the refresh and goes with the next list change", async () => {
  const { user, next } = await addKite({ sort: "title" }, { hidden: false, page: 2 });

  await next({ sort: "title" }, view([paperMaze], { total: 31, pageCount: 2 })); // the refresh after the add
  expect(notice()?.textContent).toBe("Added Copper Kite · page 2");

  await user.click(within(group("Medium")).getByRole("button", { name: "TV" }));
  await next({ sort: "title", medium: "tv" }, view([paperMaze]));
  expect(notice()).toBeUndefined();
});

// ---- AC15: edits and deletes match the refreshed server page ----

test("AC15 an edit that takes the entry out of the filter removes its card at once; the refreshed page matches", async () => {
  saveShow.mockResolvedValue({ ok: true, entry: { ...paperMaze, ...stamps, status: "watched" } });
  const search = { status: "watching" };
  const { user, next } = await show(search, view([paperMaze, harborWatching]));

  await user.click(card("Paper Maze")!);
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  await user.click(within(dialog).getByRole("button", { name: "Watched" }));
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  await markWatched(user);
  await closed();
  expect(card("Paper Maze")).toBeNull();
  expect(cardNames()).toEqual(["Shizuka Minato"]);

  await next(search, view([harborWatching]));
  expect(cardNames()).toEqual(["Shizuka Minato"]);
  expect(screen.getByText("1 title · Your Rating")).toBeTruthy();
});

test("AC15 a rating change that can move the entry to another page removes its card at once; a take change doesn't", async () => {
  const page1 = { total: 26, page: 1, pageCount: 2 };
  const { user, next } = await show({}, view([copperKite, harborRated], page1));

  saveShow.mockResolvedValueOnce({ ok: true, entry: { ...harborRated, ...stamps, take: "Slow and lovely." } });
  await user.click(card("Shizuka Minato")!);
  let dialog = await screen.findByRole("dialog", { name: "Shizuka Minato" });
  await user.clear(within(dialog).getByRole("textbox", { name: "Your Take" }));
  await user.type(within(dialog).getByRole("textbox", { name: "Your Take" }), "Slow and lovely.");
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  await closed();
  expect(cardNames()).toEqual(["Copper Kite", "Shizuka Minato"]);

  update.mockResolvedValueOnce({ ok: true, entry: { ...copperKite, ...stamps, rating: 10 } });
  card("Copper Kite")!.focus();
  await user.keyboard("{Enter}"); // keyboard opens skip the card guard after a close
  dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  await user.clear(within(dialog).getByRole("textbox", { name: "Rating" }));
  await user.type(within(dialog).getByRole("textbox", { name: "Rating" }), "1.0");
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  await closed();
  expect(card("Copper Kite")).toBeNull();

  await next({}, view([{ ...harborRated, take: "Slow and lovely." }, paperMaze], page1));
  expect(cardNames()).toEqual(["Shizuka Minato", "Paper Maze"]);
  expect(within(pager()!).getAllByRole("link").map((link) => link.getAttribute("aria-label")))
    .toEqual(["Page 1", "Page 2", "Go to next page"]);
});

test("AC15 deleting the only entry on the last page shows the previous page and brings the URL's page in line", async () => {
  remove.mockResolvedValue({ ok: true, entry: { ...quietHarbor, ...stamps } });
  const search = { sort: "title", page: "2" };
  const { user, next } = await show(search, view([quietHarbor], { total: 25, page: 2, pageCount: 2 }));

  await user.click(card("Shizuka Minato")!);
  const dialog = await screen.findByRole("dialog", { name: "Shizuka Minato" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Hold to Delete" })); // as a key press: a mouse holds
  await armDelay();
  await user.click(within(dialog).getByRole("button", { name: "Yes, Delete" }));
  await closed();
  expect(card("Shizuka Minato")).toBeNull();

  // The refresh keeps the URL's page=2; the server clamps it to page 1.
  await next(search, view([copperKite, paperMaze], { total: 24, page: 1, pageCount: 1 }));
  expect(router.replace).toHaveBeenCalledWith("/library?sort=title", { scroll: false });
  expect(cardNames()).toEqual(["Copper Kite", "Paper Maze"]);
  expect(screen.getByText("24 titles · Title A–Z")).toBeTruthy();
  expect(pager()).toBeNull();
});

test("AC15 the card leaves as the panel closes, even while the refreshed page is still on its way", async () => {
  let refreshed!: (view: LibraryView) => void;
  const refreshing = new Promise<LibraryView>((resolve) => { refreshed = resolve; });
  const search = { status: "watching" };
  const { user, rendered } = await show(search, view([paperMaze, harborWatching]));
  // As in Next.js: the action's reply brings the refreshed page in a transition, and that page is still streaming.
  saveShow.mockImplementation(async () => {
    startTransition(() => rendered.rerender(<LibraryScreen library={refreshing} search={search} />));
    return { ok: true, entry: { ...paperMaze, ...stamps, status: "watched" } };
  });

  await user.click(card("Paper Maze")!);
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  await user.click(within(dialog).getByRole("button", { name: "Watched" }));
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  await markWatched(user);
  await waitFor(() => expect(screen.getByRole("main").hasAttribute("inert")).toBe(false));
  expect(card("Paper Maze")).toBeNull();

  await act(async () => refreshed({ items: [harborWatching], total: 1, page: 1, pageCount: 1, linkedEntry: null }));
  expect(cardNames()).toEqual(["Shizuka Minato"]);
  expect(screen.getByText("1 title · Your Rating")).toBeTruthy();
});

test("AC15 a deleted entry's card leaves as the panel closes, even while the refreshed page is still on its way", async () => {
  let refreshed!: (view: LibraryView) => void;
  const refreshing = new Promise<LibraryView>((resolve) => { refreshed = resolve; });
  const search = { sort: "title" };
  const { user, rendered } = await show(search, view([copperKite, paperMaze]));
  remove.mockImplementation(async () => {
    startTransition(() => rendered.rerender(<LibraryScreen library={refreshing} search={search} />));
    return { ok: true, entry: { ...paperMaze, ...stamps } };
  });

  await user.click(card("Paper Maze")!);
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Hold to Delete" })); // as a key press: a mouse holds
  await armDelay();
  await user.click(within(dialog).getByRole("button", { name: "Yes, Delete" }));
  await waitFor(() => expect(screen.getByRole("main").hasAttribute("inert")).toBe(false));
  expect(card("Paper Maze")).toBeNull();

  await act(async () => refreshed({ items: [copperKite], total: 1, page: 1, pageCount: 1, linkedEntry: null }));
  expect(cardNames()).toEqual(["Copper Kite"]);
});
