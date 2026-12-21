// A take saved in the panel leaves room for one line about the show, at once and not only after the list is read again
// (F6 review replay, finding 8). The rule is showCardExtras' in lib/dal.ts: a favourite first, else the top-rated line.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { saveShowEditsAction } from "@/app/actions/entries";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem } from "@/app/library/types";
import { libraryView, paperMaze } from "./library-fixtures";

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(), saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

const update = vi.mocked(saveShowEditsAction);
beforeEach(() => update.mockReset());

type Extras = NonNullable<LibraryItem["showExtras"]>;
const favouriteEpisode: Extras[number] = { kind: "favourite-episode", label: "S2E4" };
const favouriteSeason: Extras[number] = { kind: "favourite-season", seasonNumber: 3 };
const topEpisode: Extras[number] = { kind: "top-rated-episode", seasonNumber: 1, episodeNumber: 2, rating: 95 };

async function saveTake(showExtras: Extras) {
  const show: LibraryItem = { ...paperMaze, status: "watched", take: null, showExtras };
  update.mockResolvedValue({
    ok: true,
    entry: {
      id: show.id, mediaType: show.mediaType, tmdbId: show.tmdbId, status: show.status, rating: show.rating,
      take: "Loved it.", userId: "u1", progressRevision: 0, createdAt: new Date(), updatedAt: new Date(),
    },
  } as Awaited<ReturnType<typeof saveShowEditsAction>>);
  const user = userEvent.setup();
  await act(async () => { render(<LibraryScreen library={libraryView([show])} />); });
  const card = () => screen.getByRole("link", { name: new RegExp(`^${show.title!.name}`), hidden: true });
  await user.click(card());
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByRole("textbox", { name: "Your Take" }), "Loved it.");
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(card().textContent).toContain("Loved it."));
  return card().textContent!;
}

test("with both favourites, the card keeps the favourite episode beside the new take", async () => {
  const text = await saveTake([favouriteEpisode, favouriteSeason]);
  expect(text).toContain("S2E4");
  expect(text).not.toContain("Season 3");
});

test("a favourite season outranks a top-rated episode beside the new take", async () => {
  const text = await saveTake([topEpisode, favouriteSeason]);
  expect(text).toContain("Season 3");
  expect(text).not.toContain("S1E2");
});
