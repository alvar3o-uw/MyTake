// F5b slice U6, the library's review fixes: a restored panel draft sends only what was touched (M1), the card label
// has its own selector apart from the panel's field labels, and the list crossfade is the only layer that animates.
import { readFileSync } from "node:fs";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { saveShowEditsAction, updateEntryAction } from "@/app/actions/entries";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem } from "@/app/library/types";
import { copperKite, libraryView, paperMaze, reply, stubSearch } from "./library-fixtures";
import { markWatched } from "./mark-watched";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
  saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const update = vi.mocked(updateEntryAction);
const saveShow = vi.mocked(saveShowEditsAction);
const saved = { userId: "u1", progressRevision: 0, headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: new Date(), updatedAt: new Date() };

beforeEach(() => {
  vi.unstubAllGlobals();
  for (const mock of [update, saveShow, router.push]) mock.mockReset();
  stubSearch(() => reply([]));
});

const card = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`), hidden: true });
const field = (dialog: HTMLElement, name: string) => within(dialog).getByRole("textbox", { name }) as HTMLInputElement;
const inPanel = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name });
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

// ---- M1: the draft kept across a show-page visit sends only its touched fields ----

const show: LibraryItem = { ...paperMaze, status: "watching", rating: null, take: "Old take" };

/** The panel open on the show, left for its show page and back (Next's <Activity>), while the library's refreshed
 *  read is still pending: the panel's entry is still the one from before the visit. */
async function backFromShowPage(edit: (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => Promise<void>) {
  const user = userEvent.setup();
  const library = libraryView([copperKite, show]);
  const at = (mode: "visible" | "hidden") => <Activity mode={mode}><LibraryScreen library={library} /></Activity>;
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(at("visible"));
  });
  await user.click(card("Paper Maze"));
  await edit(user, await screen.findByRole("dialog", { name: "Paper Maze" }));
  await act(async () => {
    window.history.pushState(null, "", `/shows/${show.id}`);
    view.rerender(at("hidden"));
  });
  // The show page saves a new take here.
  await act(async () => {
    window.history.pushState(null, "", `/library?entry=${show.id}`);
    view.rerender(at("visible"));
  });
  return { user, dialog: screen.getByRole("dialog", { name: "Paper Maze" }) };
}

test("M1 a rating typed before a show-page visit saves alone: the take saved there isn't overwritten", async () => {
  saveShow.mockResolvedValue({ ok: true, entry: { ...show, ...saved, rating: 85, take: "New take" } });
  const { user, dialog } = await backFromShowPage(async (user, panel) => {
    await user.type(field(panel, "Rating"), "8.5");
  });

  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveShow.mock.calls.map(([form]) => Object.fromEntries(form))).toEqual([{ id: show.id, rating: "8.5" }]);
  expect(update).not.toHaveBeenCalled();
});

test("M1 a picked status and a typed take save, and the untouched rating isn't sent", async () => {
  saveShow.mockResolvedValue({ ok: true, entry: { ...show, ...saved, status: "watched", rating: 70, take: "Mine" } });
  const { user, dialog } = await backFromShowPage(async (user, panel) => {
    await user.click(inPanel(panel, "Watched"));
    await user.clear(field(panel, "Your Take"));
    await user.type(field(panel, "Your Take"), "Mine");
  });

  await user.click(inPanel(dialog, "Save Changes"));
  await markWatched(user);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveShow.mock.calls.map(([form]) => Object.fromEntries(form))).toEqual([{ id: show.id, status: "watched", take: "Mine" }]);
  expect(update).not.toHaveBeenCalled();
});

test("R1 Retry sends the same touched fields in one call", async () => {
  saveShow.mockRejectedValueOnce(new Error("Fixture write failure"));
  saveShow.mockResolvedValueOnce({ ok: true, entry: { ...show, ...saved, status: "watched", rating: 85, take: "Mine" } });
  const { user, dialog } = await backFromShowPage(async (user, panel) => {
    await user.click(inPanel(panel, "Watched"));
    await user.type(field(panel, "Rating"), "8.5");
    await user.clear(field(panel, "Your Take"));
    await user.type(field(panel, "Your Take"), "Mine");
  });
  const payload = { id: show.id, status: "watched", rating: "8.5", take: "Mine" };

  await user.click(inPanel(dialog, "Save Changes"));
  await markWatched(user);
  expect(await within(dialog).findByRole("alert")).toBeTruthy();
  expect(saveShow.mock.calls.map(([form]) => Object.fromEntries(form))).toEqual([payload]);
  await user.click(inPanel(dialog, "Save Changes"));
  await markWatched(user);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveShow.mock.calls.map(([form]) => Object.fromEntries(form))).toEqual([payload, payload]);
  expect(update).not.toHaveBeenCalled();
});

test("M1 a Save with nothing touched writes nothing and closes the panel", async () => {
  const { user, dialog } = await backFromShowPage(async () => {});

  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(update).not.toHaveBeenCalled();
  expect(saveShow).not.toHaveBeenCalled();
});

test("M1 Watchlist (no rating or take to send) still asks first, then moves the show with the confirm's revision", async () => {
  update.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 4, seasonRatingCount: 0, episodeRatingCount: 0, progressRevision: 6, headerRevision: 0 });
  update.mockResolvedValueOnce({ ok: true, entry: { ...show, ...saved, status: "watchlist", rating: null, take: null } });
  const { user, dialog } = await backFromShowPage(async (user, panel) => {
    await user.type(field(panel, "Rating"), "8.5");
    await user.click(inPanel(panel, "Watchlist"));
  });

  await user.click(inPanel(dialog, "Save Changes"));
  const confirm = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  expect(Object.fromEntries(update.mock.calls[0][0])).toEqual({ id: show.id, status: "watchlist" });
  expect(saveShow).not.toHaveBeenCalled();
  await act(() => new Promise((resolve) => setTimeout(resolve, 450))); // the confirm arms after 400 ms
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(Object.fromEntries(update.mock.calls[1][0])).toEqual({ id: show.id, status: "watchlist", progressRevision: "6", headerRevision: "0" });
});

test("M1 a show moved to Watchlist elsewhere refuses a field save with its own message", async () => {
  saveShow.mockResolvedValue({ ok: false, error: "on-watchlist" });
  const { user, dialog } = await backFromShowPage(async (user, panel) => {
    await user.type(field(panel, "Rating"), "8.5");
  });

  await user.click(inPanel(dialog, "Save Changes"));
  expect((await within(dialog).findByRole("alert")).textContent).toBe(
    "This show is on your Watchlist now. Close the panel to refresh.",
  );
});

// ---- Low: the card's label and the panel's field labels don't share a class ----

test("the card label and the panel's field labels share no class", async () => {
  const user = userEvent.setup();
  await act(async () => {
    render(<LibraryScreen library={libraryView([copperKite, { ...show, progressLabel: "New season" }])} />);
  });
  const badge = card("Paper Maze").querySelector(".lib-details > span:not(.lib-meta):not(.lib-progress):not(.lib-badges)");
  expect(badge?.textContent).toBe("New Season");
  await user.click(card("Paper Maze"));
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  const fieldLabels = [...dialog.querySelectorAll(".lib-field > label, .lib-field > span:first-child")];
  expect(fieldLabels.map((label) => label.textContent)).toEqual(["Status", "Rating", "Your Take"]);

  const badgeClasses = new Set(badge!.classList);
  for (const label of fieldLabels) expect([...label.classList].filter((name) => badgeClasses.has(name))).toEqual([]);
});

// ---- Low: filter and sort changes animate only the list layer, 150ms ----

test("filter and sort changes crossfade only the list (150ms): the root's default fade is off for that type", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"), media: query, onchange: null, addEventListener: () => {},
    removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }));
  const user = userEvent.setup();
  await act(async () => {
    render(<LibraryScreen library={libraryView([copperKite, paperMaze])} />);
  });
  await user.click(within(screen.getByRole("group", { name: "Medium" })).getByRole("button", { name: "Film" }));
  await user.click(screen.getByRole("combobox", { name: "Sort" }));
  await user.click(await screen.findByRole("option", { name: "Title A–Z" }));
  const types = router.push.mock.calls.map(([, options]) => options.transitionTypes);
  expect(types).toEqual([["library-list"], ["library-list"]]);

  const css = read("../app/library/library.css");
  // The list's own layer: 150ms.
  expect(css).toMatch(/::view-transition-old\(\.lib-crossfade\),\s*::view-transition-new\(\.lib-crossfade\)\s*\{[^}]*animation-duration:\s*150ms/);
  // The root layer (the rest of the page) doesn't animate during that type's transitions.
  expect(css).toMatch(/:root:active-view-transition-type\(library-list\)::view-transition-group\(root\)[^{]*\{\s*animation:\s*none;/);
  expect(css).toMatch(
    /:root:active-view-transition-type\(library-list\)::view-transition-old\(root\),\s*:root:active-view-transition-type\(library-list\)::view-transition-new\(root\)\s*\{\s*animation:\s*none;/,
  );
});
