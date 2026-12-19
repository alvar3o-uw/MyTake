// The library list (AC11): entries, scores, title unavailable (AC9), empty, loading (O6), opening an entry, sign out.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { signOut } from "@/lib/auth-client";
import {
  addField, copperKite, frostGarden, paperMaze, quietHarbor, renderLibrary, reply, stubSearch, unavailable,
} from "./library-fixtures";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

beforeEach(() => {
  vi.unstubAllGlobals();
  router.replace.mockReset();
});

const card = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`) });

test("each entry shows its title, year and medium, status, score and take, in the order given", async () => {
  await renderLibrary([copperKite, paperMaze, quietHarbor]);

  expect(screen.getByRole("heading", { level: 1, name: "Library" })).toBeTruthy();
  expect(screen.getByText("3 titles · Your Rating")).toBeTruthy();
  const names = ["Copper Kite", "Paper Maze", "Shizuka Minato"];
  const links = within(screen.getByRole("list", { name: "Your library" })).getAllByRole("link");
  expect(links.map((link) => names.find((name) => link.textContent?.startsWith(name)))).toEqual(names);

  const kite = card("Copper Kite");
  expect(within(kite).getByText("2024 · Film")).toBeTruthy();
  expect(within(kite).getByText("Watched")).toBeTruthy();
  expect(within(kite).getByText("9.0")).toBeTruthy();
  expect(within(kite).getByText(copperKite.take!)).toBeTruthy();
  expect(kite.querySelector("img")?.getAttribute("src")).toBe(copperKite.title!.posterUrl);

  const maze = card("Paper Maze");
  expect(within(maze).getByText("Watching")).toBeTruthy();
  expect(within(maze).getByText("Not rated")).toBeTruthy();

  const harbor = card("Shizuka Minato");
  expect(within(harbor).getByText(/2019 · Anime/)).toBeTruthy();
  expect(within(harbor).getByText("romaji")).toBeTruthy();
  expect(within(harbor).getByText("Watchlist")).toBeTruthy();
});

test("scores always show tenths", async () => {
  await renderLibrary([
    { ...copperKite, rating: 100 },
    { ...paperMaze, rating: 0 },
    { ...quietHarbor, status: "watched", rating: 94 },
  ]);

  expect(within(card("Copper Kite")).getByText("10.0")).toBeTruthy();
  expect(within(card("Paper Maze")).getByText("0.0")).toBeTruthy();
  expect(within(card("Shizuka Minato")).getByText("9.4")).toBeTruthy();
});

test("a title TMDB can't supply keeps its status, rating and take beside a blank poster", async () => {
  await renderLibrary([unavailable]);

  expect(screen.getByText("1 title · Your Rating")).toBeTruthy();
  const missing = card("Title unavailable right now");
  expect(within(missing).getByText("Watched")).toBeTruthy();
  expect(within(missing).getByText("8.0")).toBeTruthy();
  expect(within(missing).getByText(unavailable.take!)).toBeTruthy();
  expect(missing.querySelector("img")).toBeNull();
});

test("an empty library says so and its one button focuses the Add field", async () => {
  const user = await renderLibrary([]);

  expect(screen.getByText("Your library is empty")).toBeTruthy();
  expect(screen.getByText("0 titles · Your Rating")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Add a Title" }));
  expect(document.activeElement).toBe(addField());
});

test("the list shows skeleton cards while it loads, and search works meanwhile", async () => {
  stubSearch(() => reply([frostGarden]));
  const user = await renderLibrary(null);

  const loading = screen.getByText("Loading your library").closest("[aria-busy='true']");
  expect(loading).toBeTruthy();
  expect(loading!.querySelectorAll("[data-slot='skeleton']").length).toBeGreaterThan(0);
  await user.type(addField(), "frost");
  expect(await screen.findByRole("option", { name: /Frost Garden/ })).toBeTruthy();
});

test("a card opens its entry in the panel and the URL holds it until the panel closes", async () => {
  const user = await renderLibrary([copperKite, paperMaze]);

  await user.click(card("Copper Kite"));
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  expect(window.location.search).toBe(`?entry=${copperKite.id}`);
  expect(within(dialog).getByRole("button", { name: "Watched" }).getAttribute("aria-pressed")).toBe("true");
  expect((within(dialog).getByRole("textbox", { name: "Rating" }) as HTMLInputElement).value).toBe("9.0");
  expect((within(dialog).getByRole("textbox", { name: "Your Take" }) as HTMLTextAreaElement).value)
    .toBe(copperKite.take);

  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(window.location.search).toBe("");
});

test("a URL that names an entry opens it once the list is in", async () => {
  window.history.replaceState(null, "", `/library?entry=${paperMaze.id}`);
  await renderLibrary([copperKite, paperMaze]);

  expect(await screen.findByRole("dialog", { name: "Paper Maze" })).toBeTruthy();
});

test("sign out shows busy with its label kept, then loads / in full", async () => {
  const load = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace: load });
  let finish = () => {};
  vi.mocked(signOut).mockReturnValue(new Promise((resolve) => { finish = () => resolve({ data: null, error: null }); }) as never);
  const user = await renderLibrary();
  const button = screen.getByRole("button", { name: "Sign Out" }) as HTMLButtonElement;

  await user.click(button);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Sign Out" })).toBe(button);
  expect(load).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(load).toHaveBeenCalledWith("/");
});

test("the sign-out spinner waits 200 ms before showing, while the busy state is immediate", async () => {
  let finish = () => {};
  vi.mocked(signOut).mockReturnValue(new Promise((resolve) => { finish = () => resolve({ data: null, error: null }); }) as never);
  await renderLibrary();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const button = screen.getByRole("button", { name: "Sign Out" }) as HTMLButtonElement;

  fireEvent.click(button);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.querySelector('[data-slot="spinner"]')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(199));
  expect(button.querySelector('[data-slot="spinner"]')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(button.querySelector('[data-slot="spinner"]')).not.toBeNull();
  await act(async () => finish());
});
