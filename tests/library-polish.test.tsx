// F5b slice U3, the library's polish: the 40% panel and thinner handle (AC11a), the filter and sort crossfade
// (AC11g), drafts kept across Watchlist (AC11h), labels on cards (AC11i), no panel flash on coming back (AC12) and
// Tab reaching every card past a closed panel (AC14).
import { readFileSync } from "node:fs";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { updateEntryAction } from "@/app/actions/entries";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem, LibraryView } from "@/app/library/types";
import type { LibrarySearchParams } from "@/lib/library-query";
import { copperKite, kiteResult, libraryView, paperMaze, quietHarbor, reply, stubSearch } from "./library-fixtures";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const update = vi.mocked(updateEntryAction);
const saved = { userId: "u1", progressRevision: 0, headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: new Date(), updatedAt: new Date() };

beforeEach(() => {
  vi.unstubAllGlobals();
  for (const mock of [update, router.push, router.replace, router.refresh]) mock.mockReset();
  stubSearch(() => reply([kiteResult]));
});

afterEach(() => {
  vi.restoreAllMocks();
});

const card = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`), hidden: true });
const field = (dialog: HTMLElement, name: string) => within(dialog).getByRole("textbox", { name }) as HTMLInputElement;
const inPanel = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name });
const popup = () => document.querySelector('[data-slot="drawer-popup"]');
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

async function openEdit(items: LibraryItem[] = [copperKite, paperMaze], name = "Copper Kite") {
  const user = userEvent.setup();
  await act(async () => {
    render(<LibraryScreen library={libraryView(items)} />);
  });
  await user.click(card(name));
  return { user, dialog: await screen.findByRole("dialog", { name }) };
}

/** Matches reduced motion (or not) for the screen's own checks. */
function motion(reduced: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reduced : query.includes("min-width"),
    media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }));
}

// ---- AC11h: drafts across a Watchlist toggle ----

test("AC11h Watchlist and back keeps a typed rating and take until saved", async () => {
  const { user, dialog } = await openEdit();

  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), "7.5");
  await user.clear(field(dialog, "Your Take"));
  await user.type(field(dialog, "Your Take"), "Better the second time.");
  await user.click(inPanel(dialog, "Watchlist"));
  expect(within(dialog).queryByRole("textbox", { name: "Rating" })).toBeNull();
  await user.click(inPanel(dialog, "Watching"));

  expect(field(dialog, "Rating").value).toBe("7.5");
  expect(field(dialog, "Your Take").value).toBe("Better the second time.");
});

test("AC11h Watchlist and back keeps the saved rating and take, and a save then sends them", async () => {
  update.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved, status: "watching" } });
  const { user, dialog } = await openEdit();

  await user.click(inPanel(dialog, "Watchlist"));
  await user.click(inPanel(dialog, "Watching"));
  expect(field(dialog, "Rating").value).toBe("9.0");
  expect(field(dialog, "Your Take").value).toBe(copperKite.take);

  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(Object.fromEntries(update.mock.calls[0][0])).toEqual({
    id: copperKite.id, status: "watching", rating: "9.0", take: copperKite.take,
  });
});

test("AC11h a Watchlist save still sends no rating or take, with a rating typed before", async () => {
  update.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved, status: "watchlist", rating: null, take: null } });
  const { user, dialog } = await openEdit();

  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), "12"); // a bad rating, hidden on Watchlist, doesn't stop the save
  await user.click(inPanel(dialog, "Watchlist"));
  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(Object.fromEntries(update.mock.calls[0][0])).toEqual({ id: copperKite.id, status: "watchlist" });
});

// ---- AC11i: labels on library cards, from listLibrary's progressLabel ----

const caughtUpShow: LibraryItem = { ...paperMaze, status: "watched", progress: null, progressLabel: "Caught up" };
const newEpisodeShow: LibraryItem = {
  ...copperKite, id: "0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0a05", mediaType: "tv", status: "watching", progress: "S2E5",
  progressLabel: "New episode", title: { ...copperKite.title!, mediaType: "tv", name: "Glass Orchard", medium: "TV" },
};
const newSeasonShow: LibraryItem = {
  ...quietHarbor, status: "watching", progress: "S1E9", progressLabel: "New season",
};

test("AC11i library cards show Caught Up, New Episode and New Season under the meta and progress", async () => {
  await act(async () => {
    render(<LibraryScreen library={libraryView([caughtUpShow, newEpisodeShow, newSeasonShow, copperKite])} />);
  });

  const label = (name: string) => card(name).querySelector(".lib-details .lib-card-label");
  expect(label("Paper Maze")?.textContent).toBe("Caught Up");
  expect(label("Paper Maze")?.classList.contains("lib-card-label-calm")).toBe(true);
  expect(label("Paper Maze")?.querySelector(".lib-card-label-dot svg")).toBeTruthy();
  expect(label("Glass Orchard")?.textContent).toBe("New Episode");
  expect(label("Glass Orchard")?.classList.contains("lib-card-label-new")).toBe(true);
  expect(label("Shizuka Minato")?.textContent).toBe("New Season");
  expect(label("Shizuka Minato")?.classList.contains("lib-card-label-new")).toBe(true);
  expect(label("Copper Kite")).toBeNull();

  // The label follows the meta and the "Watched up to" line, before the status chip.
  const details = card("Glass Orchard").querySelector(".lib-details")!;
  expect(Array.from(details.children).map((child) => child.className.split(" ")[0]))
    .toEqual(["lib-meta", "lib-progress", "lib-card-label", "lib-badges"]);
  // On load it's simply there: no fade-in.
  expect(label("Glass Orchard")?.hasAttribute("data-enter")).toBe(false);
});

test("AC11i a card's label fades out when a save changes the status, and a new label fades in", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<LibraryScreen library={libraryView([newEpisodeShow])} />);
  });
  await act(async () => {
    view.rerender(<LibraryScreen library={libraryView([{ ...newEpisodeShow, status: "watched", progressLabel: null }])} />);
  });
  const leaving = card("Glass Orchard").querySelector(".lib-card-label");
  expect(leaving?.hasAttribute("data-leaving")).toBe(true);
  expect(leaving?.getAttribute("aria-hidden")).toBe("true");
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(card("Glass Orchard").querySelector(".lib-card-label")).toBeNull();

  await act(async () => {
    view.rerender(<LibraryScreen library={libraryView([{ ...newEpisodeShow, status: "watched", progressLabel: "Caught up" }])} />);
  });
  expect(card("Glass Orchard").querySelector(".lib-card-label")?.hasAttribute("data-enter")).toBe(true);
});

test("AC11i the card labels fade over 200ms and not under reduced motion", () => {
  const css = read("../app/library/library.css");
  expect(css).toMatch(/\.lib-card-label\s*\{[^}]*transition:\s*opacity var\(--mt-hover\)/);
  expect(css).toMatch(/@starting-style\s*\{\s*\.lib-card-label\[data-enter\]\s*\{\s*opacity:\s*0/);
  const reduced = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  expect(reduced).toMatch(/\.lib-card-label[^{]*\{[^}]*transition:\s*none/);
});

// ---- AC11g: filters and sort crossfade the list ----

function urlFor(search: LibrarySearchParams) {
  const params = new URLSearchParams(search as Record<string, string>);
  return params.size ? `/library?${params}` : "/library";
}

async function showAt(search: LibrarySearchParams, library: Promise<LibraryView>) {
  window.history.replaceState(null, "", urlFor(search));
  const user = userEvent.setup();
  await act(async () => {
    render(<LibraryScreen library={library} search={search} />);
  });
  return user;
}

test("AC11g a filter or sort change navigates with the list crossfade's transition type", async () => {
  motion(false);
  const user = await showAt({}, libraryView([copperKite, paperMaze]));

  await user.click(within(screen.getByRole("group", { name: "Medium" })).getByRole("button", { name: "Film" }));
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push.mock.calls[0][1]).toEqual({ scroll: false, transitionTypes: ["library-list"] });
});

test("AC11g a page jump doesn't crossfade", async () => {
  motion(false);
  const user = await showAt({}, Promise.resolve({
    items: [copperKite, paperMaze], total: 30, page: 1, pageCount: 2, linkedEntry: null,
  }));

  await user.click(within(screen.getByRole("navigation", { name: "Pages" })).getByRole("link", { name: /2/ }));
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push.mock.calls[0][1]).toEqual({ scroll: false });
});

test("AC11g under reduced motion a filter change has no crossfade", async () => {
  motion(true);
  const user = await showAt({}, libraryView([copperKite, paperMaze]));

  await user.click(within(screen.getByRole("group", { name: "Medium" })).getByRole("button", { name: "Film" }));
  expect(router.push.mock.calls[0][1]).toEqual({ scroll: false });
});

test("AC11g the crossfade runs 150ms on the contract's easing, and never under reduced motion", () => {
  const css = read("../app/library/library.css");
  expect(css).toMatch(
    /::view-transition-group\(\.lib-crossfade\),\s*::view-transition-old\(\.lib-crossfade\),\s*::view-transition-new\(\.lib-crossfade\)\s*\{[^}]*animation-duration:\s*150ms;[^}]*animation-timing-function:\s*cubic-bezier\(0?\.2,\s*0,\s*0,\s*1\)/,
  );
  const reduced = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  expect(reduced).toMatch(/::view-transition-group\(\.lib-crossfade\),\s*::view-transition-old\(\.lib-crossfade\),\s*::view-transition-new\(\.lib-crossfade\)\s*\{[^}]*animation:\s*none/);
});

// ---- AC11a: the 40% panel and the thinner handle ----

test("AC11a the panel is 40% wide from 768px, never under 440px (full width below), and the handle is thinner with more gap", async () => {
  await openEdit([copperKite, paperMaze], "Paper Maze");

  const classes = popup()?.className ?? "";
  expect(classes).toContain("data-[swipe-axis=x]:md:[--drawer-content-width:var(--mt-panel)]");
  expect(read("../app/tokens.css")).toMatch(/--mt-panel:\s*max\(40%, 440px\);/); // 576px at 1440; 440px at 768 (its fields fit)
  const css = read("../app/library/library.css");
  expect(css).toMatch(/\.lib-handle\s*\{[^}]*width:\s*45px;/);
  // The fields keep their width: the handle gave up 15px and the gap took 16px of it.
  expect(css).toMatch(/\.lib-panel\[data-handle\]\s*\{\s*padding-right:\s*calc\(45px \+ var\(--mt-space-3\) \+ var\(--mt-space-3\) \+ 16px\);/);
});

test("below 768px Open Show is a bar pinned along the panel's bottom and the status buttons are smaller; the side handle stays from 768px", () => {
  const css = read("../app/library/library.css");
  const start = css.indexOf("/* ---------- The entry panel on phones ---------- */");
  const phone = css.slice(start, css.indexOf("\n}\n", start));
  expect(phone).toContain("@media (max-width: 767px)");
  expect(phone).toMatch(/\.lib-panel\[data-handle\]\s*\{[^}]*padding-right:\s*var\(--mt-space-6\);/);
  expect(phone).toMatch(/\.lib-handle-dock\s*\{[^}]*position:\s*sticky;\s*bottom:\s*0;/); // always in view
  expect(phone).toMatch(/\.lib-handle\s*\{[^}]*position:\s*static;[^}]*flex-direction:\s*row;[^}]*width:\s*100%;/);
  expect(phone).toMatch(/\.lib-handle-label\s*\{[^}]*writing-mode:\s*horizontal-tb;/);
  // 36px to look at, 44px to touch.
  expect(phone).toMatch(/\.lib-segment\s*\{[^}]*height:\s*36px;/);
  expect(phone).toMatch(/\.lib-segment::before\s*\{[^}]*inset:\s*calc\(-1 \* var\(--mt-space-1\)\) 0;/);
});

// ---- AC12: the panel never shows when coming back to /library ----

/** The library inside Next's <Activity>, as the router keeps a route that's left. */
async function inActivity(items: LibraryItem[]) {
  const user = userEvent.setup();
  const library = libraryView(items);
  let view!: ReturnType<typeof render>;
  const at = (mode: "visible" | "hidden") => (
    <Activity mode={mode}><LibraryScreen library={library} /></Activity>
  );
  await act(async () => {
    view = render(at("visible"));
  });
  const leave = (url: string) => act(async () => {
    window.history.pushState(null, "", url);
    view.rerender(at("hidden"));
  });
  const comeBack = (url: string) => act(async () => {
    window.history.pushState(null, "", url);
    view.rerender(at("visible"));
  });
  return { user, leave, comeBack };
}

/** Whether a panel is drawn: a popup that's mounted and not marked away (library.css hides `[data-away]`). */
const drawn = () => {
  const element = popup();
  return element !== null && !element.hasAttribute("data-away");
};

test("AC12 leaving /library with the panel open hides it, so ← Library never shows it open or closing", async () => {
  const { user, leave, comeBack } = await inActivity([copperKite, paperMaze]);
  await user.click(card("Paper Maze"));
  await screen.findByRole("dialog", { name: "Paper Maze" });

  await leave(`/shows/${paperMaze.id}`);
  expect(drawn()).toBe(false);

  await comeBack("/library");
  // Checked in the same commit as the route showing again: no frame with the panel drawn.
  expect(drawn()).toBe(false);
  expect(document.querySelector("main")?.hasAttribute("inert")).toBe(false);
  await waitFor(() => expect(popup()).toBeNull());

  // Once closed it's drawn again on its next open, even one from the URL (Back or Forward to an entry).
  await act(async () => {
    window.history.replaceState(null, "", `/library?entry=${copperKite.id}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await screen.findByRole("dialog", { name: "Copper Kite" });
  expect(drawn()).toBe(true);
});

test("AC12 an add panel left open is gone when the route shows again", async () => {
  const { user, leave, comeBack } = await inActivity([paperMaze]);
  await user.type(screen.getByRole("combobox", { name: /add a title/i }), "kite");
  await user.click(await screen.findByRole("option", { name: /Copper Kite/ }));
  await screen.findByRole("dialog", { name: "Copper Kite" });

  await leave("/account");
  await comeBack("/library");
  expect(drawn()).toBe(false);
  await waitFor(() => expect(popup()).toBeNull());
});

test("AC12 browser Back to the panel's URL shows it again at once, keeping what was typed", async () => {
  const { user, leave, comeBack } = await inActivity([copperKite, paperMaze]);
  await user.click(card("Paper Maze"));
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  await user.type(field(dialog, "Your Take"), "Half-way thoughts");

  await leave(`/shows/${paperMaze.id}`);
  await comeBack(`/library?entry=${paperMaze.id}`);
  const back = screen.getByRole("dialog", { name: "Paper Maze" });
  expect(drawn()).toBe(true);
  expect(back.hasAttribute("data-instant")).toBe(true);
  expect(field(back, "Your Take").value).toBe("Half-way thoughts");
});

test("AC12 the away panel isn't drawn: library.css hides it and its backdrop", () => {
  const css = read("../app/library/library.css");
  expect(css).toMatch(/\[data-slot="drawer-popup"\]\[data-away\],\s*\[data-slot="drawer-overlay"\]:has\(~ \[data-slot="drawer-viewport"\] \[data-away\]\)\s*\{\s*display:\s*none;/);
});

// ---- AC14: Tab reaches every card; a closed panel takes no focus ----

async function tabToCards(user: ReturnType<typeof userEvent.setup>, names: string[]) {
  const reached: string[] = [];
  const inDrawer: Element[] = [];
  for (let step = 0; step < 60 && reached.length < names.length; step++) {
    await user.tab();
    const active = document.activeElement;
    if (active?.closest('[data-slot="drawer-popup"], [data-slot="drawer-viewport"]')) inDrawer.push(active);
    if (active?.matches('[data-slot="entry-card"]')) reached.push(active.querySelector(".lib-title")?.textContent ?? "");
  }
  return { reached, inDrawer };
}

test("AC14 Tab reaches every library card in order, and nothing in a panel that never opened", async () => {
  const user = userEvent.setup();
  await act(async () => {
    render(<LibraryScreen library={libraryView([copperKite, paperMaze, quietHarbor])} />);
  });
  const { reached, inDrawer } = await tabToCards(user, ["Copper Kite", "Paper Maze", "Shizuka Minato"]);
  expect(reached).toEqual(["Copper Kite", "Paper Maze", "Shizuka Minato"]);
  expect(inDrawer).toEqual([]);
});

test("AC14 a closed panel, closed by leaving the route and coming back, takes no focus", async () => {
  const { user, leave, comeBack } = await inActivity([copperKite, paperMaze, quietHarbor]);
  await user.click(card("Paper Maze"));
  await screen.findByRole("dialog", { name: "Paper Maze" });
  await leave(`/shows/${paperMaze.id}`);
  await comeBack("/library");
  await waitFor(() => expect(popup()).toBeNull());

  (document.activeElement as HTMLElement | null)?.blur();
  const { reached, inDrawer } = await tabToCards(user, ["Copper Kite", "Paper Maze", "Shizuka Minato"]);
  expect(reached).toEqual(["Copper Kite", "Paper Maze", "Shizuka Minato"]);
  expect(inDrawer).toEqual([]);
  expect(popup()).toBeNull(); // nothing of the panel is left that a Tab could land on
});
