// F4's high-risk review (Dec 9), the screen findings: a saved copy retires on the first refreshed listing (M4), and
// links keep the URL's other keys while the after-add notice goes when its own link is followed (L2).
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { addEntryAction, saveShowEditsAction, updateEntryAction } from "@/app/actions/entries";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem, LibraryView } from "@/app/library/types";
import type { LibrarySearchParams } from "@/lib/library-query";
import { addField, copperKite, kiteResult, paperMaze, reply, stubSearch } from "./library-fixtures";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
  saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const stamps = { userId: "u1", progressRevision: 0, headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: new Date(), updatedAt: new Date() };

beforeEach(() => {
  vi.unstubAllGlobals();
  const actions = [addEntryAction, updateEntryAction, saveShowEditsAction].map((action) => vi.mocked(action));
  for (const mock of [...actions, router.push, router.replace]) mock.mockReset();
});

function view(items: LibraryItem[], { pageCount = 1, linkedEntry = null as LibraryItem | null } = {}) {
  return Promise.resolve<LibraryView>({ items, total: pageCount === 1 ? items.length : 25, page: 1, pageCount, linkedEntry });
}

async function show(search: LibrarySearchParams, library: Promise<LibraryView>) {
  const params = new URLSearchParams(search as Record<string, string>);
  window.history.replaceState(null, "", params.size ? `/library?${params}` : "/library");
  const user = userEvent.setup();
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(<LibraryScreen library={library} search={search} />);
  });
  const next = (nextLibrary: Promise<LibraryView>, nextSearch = search) => act(async () => {
    rendered.rerender(<LibraryScreen library={nextLibrary} search={nextSearch} />);
  });
  return { user, next };
}

const card = (name: string) => screen.queryByRole("link", { name: new RegExp(`^${name}`), hidden: true });
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const keysOf = (href: string | null) => Object.fromEntries(new URL(href ?? "", window.location.origin).searchParams);

async function saveWatched(user: ReturnType<typeof userEvent.setup>) {
  // A show's panel saves only what was touched (F5b review M1): here its status.
  vi.mocked(saveShowEditsAction).mockResolvedValueOnce({ ok: true, entry: { ...paperMaze, ...stamps, status: "watched" } });
  await user.click(card("Paper Maze")!);
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  await user.click(within(dialog).getByRole("button", { name: "Watched" }));
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  await closed();
}

// ---- M4 ----

test("M4 a saved copy retires on the first refreshed listing, so a later server listing's card and count win", async () => {
  const { user, next } = await show({ status: "watching" }, view([paperMaze]));
  await saveWatched(user);
  await next(view([])); // the refresh after the save: it left the filter
  expect(screen.getByText("No titles match these filters")).toBeTruthy();

  const newer = { ...paperMaze, take: "Newer server edit" }; // back in Watching, edited elsewhere
  await next(view([newer]));
  expect(screen.getByText("1 title · Your Rating")).toBeTruthy();
  expect(within(card("Paper Maze")!).getByText("Newer server edit")).toBeTruthy();
});

test("M4 after the refreshed listing, a linked entry's server values win over the saved copy", async () => {
  const { user, next } = await show({ status: "watching" }, view([paperMaze]));
  await saveWatched(user);
  await next(view([]));

  const linked = { ...paperMaze, status: "watched" as const, take: "Newer server edit" };
  window.history.replaceState(null, "", `/library?status=watching&entry=${paperMaze.id}`);
  await next(view([], { linkedEntry: linked }), { status: "watching", entry: paperMaze.id });
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  expect((within(dialog).getByRole("textbox", { name: "Your Take" }) as HTMLTextAreaElement).value).toBe("Newer server edit");
});

// ---- L2 ----

test("L2 page and card links keep the URL's other keys, verified=1 included", async () => {
  await show({ sort: "title", verified: "1" }, view([paperMaze], { pageCount: 2 }));

  expect(keysOf(screen.getByRole("link", { name: "Page 2" }).getAttribute("href")))
    .toEqual({ sort: "title", verified: "1", page: "2" });
  expect(keysOf(card("Paper Maze")!.getAttribute("href")))
    .toEqual({ sort: "title", verified: "1", entry: paperMaze.id });
});

test("L2 the after-add notice goes when its own link is followed, even to the page already shown", async () => {
  vi.mocked(addEntryAction).mockResolvedValueOnce({
    ok: true, entry: { ...copperKite, ...stamps }, placement: { hidden: false, page: 1 },
  });
  stubSearch(() => reply([kiteResult]));
  const { user, next } = await show({}, view([paperMaze]));
  await user.type(addField(), "kite");
  await user.click(await screen.findByRole("option", { name: /Copper Kite/ }));
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  await user.click(within(dialog).getByRole("button", { name: "Add to Library" }));
  await closed();

  await user.click(screen.getByRole("link", { name: "page 1" }));
  await next(view([copperKite, paperMaze]));
  expect(screen.queryByText(/Added Copper Kite/)).toBeNull();
});
