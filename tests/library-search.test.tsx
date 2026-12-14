// AC4's slice 4 view tests: the Add field's live dropdown (Q39).
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import {
  addField, advance, copperKite, frostGarden, fruitMarket, harborResult, kiteResult, paperMaze, quietHarbor,
  renderLibrary, reply, settle, stubPendingSearch, stubSearch,
} from "./library-fixtures";

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

beforeEach(() => {
  vi.unstubAllGlobals();
});

const fakeTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

test("the dropdown asks only after 2+ letters and a 300 ms pause", async () => {
  fakeTimers();
  const fetchMock = stubSearch(() => reply([frostGarden]));
  const user = await renderLibrary();

  await user.type(addField(), "f");
  await advance(1000);
  expect(fetchMock).not.toHaveBeenCalled();

  await user.type(addField(), "r");
  await advance(299);
  expect(fetchMock).not.toHaveBeenCalled();
  await advance(1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe("/api/search?q=fr");

  await user.type(addField(), "ost");
  await advance(300);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1][0]).toBe("/api/search?q=frost");
});

test("each match shows its name, year, medium and poster, and logged titles say In library", async () => {
  stubSearch(() => reply([kiteResult, harborResult]));
  const user = await renderLibrary([paperMaze, quietHarbor]);

  await user.type(addField(), "ki");
  const kite = await screen.findByRole("option", { name: /Copper Kite/ });
  expect(within(kite).getByText("2024 · Film")).toBeTruthy();
  expect(kite.querySelector("img")?.getAttribute("src")).toBe(kiteResult.posterUrl);
  expect(within(kite).queryByText("In library")).toBeNull();

  const harbor = screen.getByRole("option", { name: /Shizuka Minato/ });
  expect(within(harbor).getByText(/2019 · Anime/)).toBeTruthy();
  expect(within(harbor).getByText("In library")).toBeTruthy();
  expect(within(harbor).getByText("Watchlist")).toBeTruthy();
});

test("arrow keys move through the results, Enter picks one and Escape closes the dropdown", async () => {
  stubSearch(() => reply([kiteResult, frostGarden]));
  const user = await renderLibrary([]);

  await user.type(addField(), "fr");
  const [first, second] = await screen.findAllByRole("option");
  await user.keyboard("{ArrowDown}");
  expect(first.hasAttribute("data-highlighted")).toBe(true);
  await user.keyboard("{ArrowDown}");
  expect(second.hasAttribute("data-highlighted")).toBe(true);
  expect(first.hasAttribute("data-highlighted")).toBe(false);
  await user.keyboard("{ArrowUp}");
  expect(first.hasAttribute("data-highlighted")).toBe(true);

  await user.keyboard("{ArrowDown}{Enter}");
  expect(await screen.findByRole("dialog", { name: "Frost Garden" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.type(addField(), "o");
  expect(await screen.findAllByRole("option")).toHaveLength(2);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  expect((addField() as HTMLInputElement).value).toBe("fro");
});

test("stale replies are dropped: an older reply never replaces the results for newer text", async () => {
  fakeTimers();
  const { calls } = stubPendingSearch();
  const user = await renderLibrary([]);

  await user.type(addField(), "fr");
  await advance(300);
  await user.type(addField(), "ost");
  await advance(300);
  expect(calls.map(({ url }) => url)).toEqual(["/api/search?q=fr", "/api/search?q=frost"]);

  await settle(calls[1], reply([frostGarden]));
  expect(screen.getByRole("option", { name: /Frost Garden/ })).toBeTruthy();
  await settle(calls[0], reply([fruitMarket]));
  expect(screen.queryByRole("option", { name: /Fruit Market/ })).toBeNull();
  expect(screen.getByRole("option", { name: /Frost Garden/ })).toBeTruthy();

  // An older reply that lands first is dropped too: only the latest text's reply shows.
  await user.type(addField(), "y");
  await advance(300);
  await user.clear(addField());
  await user.type(addField(), "fruit");
  await advance(300);
  await settle(calls[2], reply([kiteResult]));
  expect(screen.queryByRole("option", { name: /Copper Kite/ })).toBeNull();
  await settle(calls[3], reply([fruitMarket]));
  expect(screen.getByRole("option", { name: /Fruit Market/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /Copper Kite/ })).toBeNull();
});

test("the searching spinner waits 200 ms before showing, then stays at least 300 ms", async () => {
  fakeTimers();
  const { calls } = stubPendingSearch();
  const user = await renderLibrary([]);
  // Base UI hides the field's other parts from assistive tech while the list is open; the spinner still shows.
  const spinner = () => screen.queryByRole("status", { name: "Searching", hidden: true });

  await user.type(addField(), "fr");
  await advance(300);
  expect(calls).toHaveLength(1);
  await advance(199);
  expect(spinner()).toBeNull();
  await advance(1);
  expect(spinner()).toBeTruthy();

  await advance(50);
  await settle(calls[0], reply([frostGarden]));
  expect(screen.getByRole("option", { name: /Frost Garden/ })).toBeTruthy();
  await advance(240);
  expect(spinner()).toBeTruthy();
  await advance(20);
  expect(spinner()).toBeNull();
});

test("no matches names the text that found nothing", async () => {
  stubSearch(() => reply([]));
  const user = await renderLibrary();

  await user.type(addField(), "zzyzx");
  expect(await screen.findByText("No titles match “zzyzx”")).toBeTruthy();
});

test("search down says so and Try again asks once more", async () => {
  const fetchMock = stubSearch(() => reply([], 503));
  const user = await renderLibrary();

  await user.type(addField(), "frost");
  expect(await screen.findByText("Search is down, try again")).toBeTruthy();
  fetchMock.mockImplementation(async () => reply([frostGarden]));
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("option", { name: /Frost Garden/ })).toBeTruthy();
  expect(fetchMock).toHaveBeenLastCalledWith("/api/search?q=frost", expect.anything());
});

test("picking a new title opens the add form; picking a logged one opens its entry (AC6)", async () => {
  stubSearch(() => reply([kiteResult, harborResult]));
  const user = await renderLibrary([copperKite, quietHarbor].map((item) => item === copperKite
    ? { ...item, id: "0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0a09", mediaType: "tv" as const } : item));

  await user.type(addField(), "ki");
  await user.click(await screen.findByRole("option", { name: /Copper Kite/ }));
  const add = await screen.findByRole("dialog", { name: "Copper Kite" });
  expect(within(add).getByRole("button", { name: "Add to library" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(addField());
  await user.click(await screen.findByRole("option", { name: /Shizuka Minato/ }));
  const edit = await screen.findByRole("dialog", { name: "Shizuka Minato" });
  expect(within(edit).getByRole("button", { name: "Save changes" })).toBeTruthy();
  // The entry's own fields: Watchlist, so no rating or take box (F5b P8).
  expect(within(edit).getByRole("button", { name: "Watchlist" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(edit).queryByRole("textbox", { name: "Your take" })).toBeNull();
});

test("results from an older text stay in view but can't be picked until the new text's reply lands", async () => {
  let answer = () => {};
  const fetchMock = stubSearch((url) => url.endsWith("q=fr")
    ? reply([frostGarden])
    : new Promise<Response>((resolve) => { answer = () => resolve(reply([fruitMarket])); }));
  const user = await renderLibrary([]);

  await user.type(addField(), "fr");
  expect((await screen.findByRole("option", { name: /Frost Garden/ })).getAttribute("aria-disabled")).not.toBe("true");
  await user.type(addField(), "u");
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

  const stale = screen.getByRole("option", { name: /Frost Garden/ });
  expect(stale.getAttribute("aria-disabled")).toBe("true");
  await user.click(stale);
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(screen.queryByRole("dialog")).toBeNull();

  await act(async () => answer());
  const fresh = await screen.findByRole("option", { name: /Fruit Market/ });
  expect(fresh.getAttribute("aria-disabled")).not.toBe("true");
  await user.click(fresh);
  expect(await screen.findByRole("dialog", { name: "Fruit Market" })).toBeTruthy();
});
