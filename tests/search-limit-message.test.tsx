import { screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { addField, frostGarden, renderLibrary, reply, stubSearch } from "./library-fixtures";

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

test("a search over the limit says so, and Try Again asks once more", async () => {
  const fetchMock = stubSearch(() => Response.json({ error: "Too many searches, try again later" }, { status: 429 }));
  const user = await renderLibrary();

  await user.type(addField(), "frost");
  expect(await screen.findByText("Too many searches, try again later")).toBeTruthy();
  expect(screen.queryByText("Search is down, try again")).toBeNull();

  fetchMock.mockImplementation(async () => reply([frostGarden]));
  await user.click(screen.getByRole("button", { name: "Try Again" }));
  expect(await screen.findByRole("option", { name: /Frost Garden/ })).toBeTruthy();
  expect(screen.queryByText("Too many searches, try again later")).toBeNull();
});
