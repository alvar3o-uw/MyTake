import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { tickEpisodeAction, untickEpisodeAction, untickFromHereAction } from "@/app/actions/entries";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import { seasonTwo, SHOW_ID, watching, tickCoverage, untickCoverage, pageCoverage } from "./show-fixtures";

vi.mock("@/app/actions/entries", () => ({
  tickEpisodeAction: vi.fn(), untickEpisodeAction: vi.fn(), untickFromHereAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

test.each(["Untick", "Untick from Here"] as const)("%s replying last keeps the acknowledged tick visible", async (kind) => {
  const untick = Promise.withResolvers<Extract<Awaited<ReturnType<typeof untickFromHereAction>>, { ok: true }>>();
  const tick = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  const untickAction = vi.mocked(kind === "Untick" ? untickEpisodeAction : untickFromHereAction);
  untickAction.mockReturnValueOnce(untick.promise);
  vi.mocked(tickEpisodeAction).mockReturnValueOnce(tick.promise);
  const user = userEvent.setup();
  const { rerender } = await act(async () => render(<ShowScreen show={watching} />));
  const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
  const episode = () => box("S2E1 · Second Draft");
  const other = () => box("S2E2 · Crease");
  const entry = {
    ...watching.header, userId: "u1", favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: watching.header.updatedAt,
    progressRevision: 2, updatedAt: new Date(+watching.header.updatedAt + 1),
  };
  const newer = { ...entry, progressRevision: 3, updatedAt: new Date(+entry.updatedAt + 1) };
  const deleted = kind === "Untick" ? [seasonTwo[0].id] : [seasonTwo[0].id, seasonTwo[1].id];
  try {
    expect(episode().checked).toBe(true);
    await user.click(kind === "Untick" ? episode() : screen.getByRole("button", { name: "Untick from Here, S2E1" }));
    expect(untickAction).toHaveBeenCalledOnce();
    expect(episode().checked).toBe(false);
    await user.click(episode());
    expect(tickEpisodeAction).toHaveBeenCalledOnce();
    expect(episode().checked).toBe(true);

    // Both writes have reached the server, but the newer Tick's reply arrives first.
    await act(async () => tick.resolve({ coverage: tickCoverage([seasonTwo[0]]), ok: true, entry: newer }));
    expect.soft(episode().checked).toBe(true);
    expect(other().checked).toBe(kind === "Untick");

    // The refreshed page can catch up even before the older Untick's reply arrives.
    await act(async () => rerender(<ShowScreen show={{
      ...watching, header: { ...watching.header, progressRevision: newer.progressRevision, updatedAt: newer.updatedAt },
      coverage: pageCoverage(watching.ticks.filter(({ tmdbEpisodeId }) => kind === "Untick" || tmdbEpisodeId !== seasonTwo[1].id)), ticks: watching.ticks.filter(({ tmdbEpisodeId }) => kind === "Untick" || tmdbEpisodeId !== seasonTwo[1].id),
    }} />));
    expect.soft(episode().checked).toBe(true);
  } finally {
    // Settle both promises even if an assertion failed, so no transition leaks into another test.
    await act(async () => {
      tick.resolve({ coverage: tickCoverage([seasonTwo[0]]), ok: true, entry: newer });
      untick.resolve({ coverage: untickCoverage(deleted), ok: true, entry, deletedTmdbEpisodeIds: deleted });
    });
  }
  expect(episode().checked).toBe(true);
  expect(other().checked).toBe(kind === "Untick");
});
