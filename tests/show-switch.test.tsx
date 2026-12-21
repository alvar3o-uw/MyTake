import { Activity, type ReactElement } from "react";
import { act, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import ShowPage from "@/app/shows/[id]/page";
import type { ShowView } from "@/app/shows/[id]/types";
import { getShow } from "@/lib/dal";
import { episode, seasonFetchedAt, SHOW_ID, watching } from "./show-fixtures";

vi.mock("@/app/actions/entries", async () => ({
  ...(await import("./show-action-mocks")).mockShowActions(),
  rateEpisodeAction: vi.fn(), setFavouriteEpisodeAction: vi.fn(), setFavouriteSeasonAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("@/lib/dal", () => ({ getShow: vi.fn(), verifySession: vi.fn() }));
vi.mock("next/server", () => ({ connection: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

const OTHER_ID = "70c0ff57-5d7c-4bce-bc03-ea20363a44be";
const title = watching.header.title!;
const first: ShowView = {
  ...watching,
  header: {
    ...watching.header, progressRevision: 10, headerRevision: 5, rating: 91, take: "First take",
    title: { ...title, name: "First Show" },
  },
};
const premiere = { ...episode(1, 1, "Other Premiere", "2002-01-01"), id: 90001 };
const second: ShowView = {
  ...watching,
  header: {
    ...watching.header, id: OTHER_ID, tmdbId: 990, progressRevision: 0, headerRevision: 0, rating: 64, take: "Second take",
    title: { ...title, id: 990, name: "Second Show" },
  },
  seasons: [{ ...watching.seasons[0], id: 990, episodeCount: 1, airedCount: 1, rating: null }],
  specials: null,
  openSeason: { seasonNumber: 1, episodes: [premiere], fetchedAt: seasonFetchedAt, unavailable: false },
  ticks: [], coverage: [], seasonCount: 1, progress: null, tickedCount: 0, airedCount: 1, nextEpisode: premiere,
};

/** What the route sends the browser for a show: the page's own server component, run with that show's data. */
async function pageFor(show: ShowView) {
  vi.mocked(getShow).mockResolvedValue(show as unknown as Awaited<ReturnType<typeof getShow>>);
  const page = ShowPage({ params: Promise.resolve({ id: show.header.id }), searchParams: Promise.resolve({}) });
  const signedIn = (page.props as { children: ReactElement<object> }).children;
  return (signedIn.type as (props: object) => Promise<ReactElement>)(signedIn.props);
}

// Next keeps a hidden page mounted (Activity) and its slot's key leaves out the show's ID, so the next show lands in the
// same slot.
test("opening another show shows only that show's rating, take and progress", async () => {
  const slot = (page: ReactElement, mode: "visible" | "hidden") => <Activity mode={mode}>{page}</Activity>;
  const firstPage = await pageFor(first);
  const { rerender } = await act(async () => render(slot(firstPage, "visible")));
  expect(screen.getByRole("button", { name: "Your Rating, 9.1. Edit Rating" })).toBeTruthy();

  await act(async () => rerender(slot(firstPage, "hidden")));
  const secondPage = await pageFor(second);
  await act(async () => rerender(slot(secondPage, "visible")));

  expect(screen.getByRole("heading", { name: "Second Show" })).toBeTruthy();
  expect({
    rating: screen.getByRole("button", { name: /^Your Rating,/ }).getAttribute("aria-label"),
    take: screen.getByRole("button", { name: /^Your Take:/ }).getAttribute("aria-label"),
    progress: document.querySelector(".show-progress-title")?.textContent,
    count: document.querySelector(".show-progress-line")?.textContent,
  }).toEqual({
    rating: "Your Rating, 6.4. Edit Rating",
    take: "Your Take: Second take Edit Take",
    progress: "Not Started Yet",
    count: "0 of 1 aired episodes",
  });
});
