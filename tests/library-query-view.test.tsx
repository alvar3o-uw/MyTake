import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import LibraryPage from "@/app/library/page";
import { addField, copperKite, harborResult, quietHarbor, reply, stubSearch } from "./library-fixtures";

const { connection, listLibrary, getEntry, replace } = vi.hoisted(() => ({
  connection: vi.fn(async () => {}), listLibrary: vi.fn(), getEntry: vi.fn(), replace: vi.fn(),
}));
vi.mock("@/lib/dal", () => ({ verifySession: async () => ({}), listEntries: async () => [copperKite], listLibrary, getEntry }));
vi.mock("@/app/actions/entries", () => ({ addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh: vi.fn() }) }));
vi.mock("next/server", () => ({ connection }));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test("AC2 starts the library read only in the request render", async () => {
  // Next suspends connection() for the speculative runtime prerender.
  connection.mockImplementationOnce(() => new Promise<void>(() => {}));
  listLibrary.mockResolvedValue({ items: [copperKite], total: 1, page: 1, pageCount: 1 });
  const props = { searchParams: Promise.resolve({}) };
  const child: ReactElement<typeof props, (input: typeof props) => Promise<ReactElement>> =
    LibraryPage(props).props.children;

  void child.type(props);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(listLibrary).not.toHaveBeenCalled();

  await child.type(props);
  expect(listLibrary).toHaveBeenCalledOnce();
});

test("AC11 opens a linked page 2 entry without changing the current list", async () => {
  listLibrary.mockResolvedValue({ items: [copperKite], total: 25, page: 1, pageCount: 2 });
  getEntry.mockResolvedValue(quietHarbor);
  const searchParams = { sort: "title", entry: quietHarbor.id };
  window.history.replaceState(null, "", `/library?sort=title&entry=${quietHarbor.id}`);

  await act(async () => render(<LibraryPage searchParams={Promise.resolve(searchParams)} />));

  expect(await screen.findByRole("dialog", { name: "Shizuka Minato" })).toBeTruthy();
  expect(getEntry).toHaveBeenCalledWith(quietHarbor.id);
  expect(screen.getByRole("link", { name: /Copper Kite/, hidden: true })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Shizuka Minato/, hidden: true })).toBeNull();
});

test("AC11 search pick outside the page replaces the URL with entry and list keys", async () => {
  listLibrary.mockResolvedValue({ items: [copperKite], total: 25, page: 2, pageCount: 2 });
  getEntry.mockResolvedValue(quietHarbor);
  const searchParams = { sort: "title", page: "2", verified: "1" };
  window.history.replaceState(null, "", "/library?sort=title&page=2&verified=1");
  stubSearch(() => reply([harborResult]));
  const user = userEvent.setup();

  const rendered = await act(async () => render(<LibraryPage searchParams={Promise.resolve(searchParams)} />));
  await user.type(addField(), "sh");
  await user.click(await screen.findByRole("option", { name: /Shizuka Minato/ }));

  expect(replace).toHaveBeenCalledOnce();
  const [path, query] = replace.mock.calls[0][0].split("?");
  expect(path).toBe("/library");
  expect(Object.fromEntries(new URLSearchParams(query))).toEqual({ ...searchParams, entry: quietHarbor.id });
  window.history.replaceState(null, "", replace.mock.calls[0][0]);
  await act(async () => rendered.rerender(
    <LibraryPage searchParams={Promise.resolve({ ...searchParams, entry: quietHarbor.id })} />,
  ));
  expect(await screen.findByRole("dialog", { name: "Shizuka Minato" })).toBeTruthy();
});
