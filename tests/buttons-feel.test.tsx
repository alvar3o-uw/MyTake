// The main buttons' pop, a success that is felt (the saved card's score ring, a new favourite's star) and hold to delete.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deleteEntryAction, updateEntryAction } from "@/app/actions/entries";
import { popStar, pulseRing } from "@/app/library/pop";
import { FavStar } from "@/app/shows/[id]/fav-star";
import { Button } from "@/components/ui/button";
import { addField, copperKite, paperMaze, renderLibrary } from "./library-fixtures";

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(), saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

const update = vi.mocked(updateEntryAction);
const remove = vi.mocked(deleteEntryAction);
const saved = { userId: "u1", progressRevision: 0, headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: new Date(), updatedAt: new Date() };

const played: { element: Element; frames: Keyframe[]; pseudo?: string | null }[] = [];
let reduced = false;

beforeEach(() => {
  played.length = 0;
  reduced = false;
  update.mockReset();
  remove.mockReset();
  const match = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query.includes("prefers-reduced-motion") && reduced ? { ...match(query), matches: true } : match(query));
  Element.prototype.animate = function (this: Element, frames, options) {
    played.push({ element: this, frames: frames as Keyframe[], pseudo: (options as KeyframeAnimationOptions).pseudoElement });
    return { addEventListener() {}, removeEventListener() {}, cancel() {}, pause() {}, play() {} } as unknown as Animation;
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (Element.prototype as Partial<Element>).animate;
});

const rings = () => played.filter(({ element, pseudo }) => element.matches(".lib-score") && !pseudo);
const inPanel = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name }) as HTMLButtonElement;

async function openEdit() {
  const user = await renderLibrary([copperKite, paperMaze]);
  await user.click(screen.getByRole("link", { name: /^Copper Kite/ }));
  return { user, dialog: await screen.findByRole("dialog", { name: "Copper Kite" }) };
}

// ---- Press ----

test("filled and delete buttons pop; the quiet ones keep the small press", () => {
  render(<>{(["default", "destructive", "outline-destructive", "outline", "ghost"] as const).map((variant) => (
    <Button key={variant} variant={variant}>{variant}</Button>))}</>);
  const pops = screen.getAllByRole("button").filter((one) => one.classList.contains("btn-pop")).map((one) => one.textContent);
  expect(pops).toEqual(["default", "destructive", "outline-destructive"]);
});

// ---- A success is felt ----

test("saving an edit pulses that card's score ring once, on what was saved", async () => {
  update.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved, rating: 96 } });
  const { user, dialog } = await openEdit();
  expect(rings()).toHaveLength(0);

  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(rings()).toHaveLength(1);
  expect(rings()[0].element.closest("a")).toBe(screen.getByRole("link", { name: /^Copper Kite/ }));

  await user.click(addField()); // more renders don't play it again
  expect(rings()).toHaveLength(1);
});

test("saving with nothing changed closes the panel and pulses nothing", async () => {
  update.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved } });
  const { user, dialog } = await openEdit();
  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(rings()).toHaveLength(0);
});

test("a failed save pulses nothing", async () => {
  update.mockResolvedValue({ ok: false, error: "invalid-input" });
  const { user, dialog } = await openEdit();
  await user.click(inPanel(dialog, "Save Changes"));
  await within(dialog).findByRole("alert");
  expect(rings()).toHaveLength(0);
});

test("under reduced motion the ring's light fades in place and a star stays still", () => {
  reduced = true;
  const { container } = render(<span className="lib-score" />);
  pulseRing(container.firstElementChild);
  popStar(container.firstElementChild);
  expect(played).toHaveLength(1);
  expect(played[0].pseudo).toBe("::after");
  expect(played[0].frames.every(({ scale }) => scale === 1)).toBe(true);
});

test("a star pops when it becomes the favourite: not on load, and not when it stops being it", () => {
  const { rerender } = render(<FavStar on />);
  rerender(<FavStar on={false} />);
  expect(played).toHaveLength(0);
  rerender(<FavStar on />);
  expect(played).toHaveLength(1);
  rerender(<FavStar on />);
  expect(played).toHaveLength(1);
});

// ---- Hold to delete ----

const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = { button: 0, isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 10, clientY: 10 };

async function pressDelete(init: PointerEventInit = {}) {
  const { dialog } = await openEdit();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const button = inPanel(dialog, "Delete");
  fireEvent.pointerDown(button, { ...press, ...init });
  return { dialog, button };
}

test("holding Delete for a second deletes once, and the click that ends it asks nothing", async () => {
  let finish = () => {};
  remove.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ ok: true, entry: { ...copperKite, ...saved } }); }));
  const { dialog, button } = await pressDelete();
  expect(button.getAttribute("data-hold")).toBe("on");
  await later(999);
  expect(remove).not.toHaveBeenCalled();
  await later(1);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(remove.mock.calls[0][0])).toEqual({ id: copperKite.id });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.disabled).toBe(true);

  fireEvent.pointerUp(button, press);
  fireEvent.click(button);
  expect(within(dialog).queryByRole("group", { name: "Delete this entry?" })).toBeNull();
  await later(3000);
  expect(remove).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  vi.useRealTimers();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("link", { name: /^Copper Kite/ })).toBeNull();
});

test.each<[string, (button: HTMLElement) => void]>([
  ["letting go", (button) => fireEvent.pointerUp(button, press)],
  ["leaving the button", (button) => fireEvent.pointerLeave(button, press)],
  ["a scroll taking the finger", (button) => fireEvent.pointerCancel(button, press)],
  ["a finger drifting off", (button) => fireEvent.pointerMove(button, { ...press, buttons: 1, pointerType: "touch", clientY: 30 })],
  ["letting go of the left button while another is down", (button) => fireEvent.pointerMove(button, { ...press, buttons: 4 })],
  ["Escape", () => fireEvent.keyDown(document.body, { key: "Escape" })],
  ["another window taking over", () => fireEvent.blur(window)],
  ["browser Back", () => fireEvent.popState(window)],
])("%s before the second is up deletes nothing", async (_name, stop) => {
  const { button } = await pressDelete();
  await later(950);
  await act(async () => stop(button));
  expect(button.getAttribute("data-hold")).toBeNull();
  await later(2000);
  expect(remove).not.toHaveBeenCalled();
});

test("moving a little on the button keeps the hold going", async () => {
  remove.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved } });
  const { button } = await pressDelete();
  await later(500);
  fireEvent.pointerMove(button, { ...press, buttons: 1, clientX: 14 });
  await later(500);
  expect(remove).toHaveBeenCalledTimes(1);
});

test("a right click doesn't start the hold", async () => {
  const { button } = await pressDelete({ button: 2 });
  expect(button.getAttribute("data-hold")).toBeNull();
  await later(2000);
  expect(remove).not.toHaveBeenCalled();
});

test("a short press still asks, and so does a key press", async () => {
  const { user, dialog } = await openEdit();
  await user.click(inPanel(dialog, "Delete"));
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await user.keyboard("{Enter}"); // focus is back on Delete
  expect(within(dialog).getByRole("group", { name: "Delete this entry?" })).toBeTruthy();
  expect(remove).not.toHaveBeenCalled();
});

test("a hold that can't delete shows why, with Cancel and Yes, Delete to try again", async () => {
  remove.mockRejectedValueOnce(new Error("offline"));
  const { dialog } = await pressDelete();
  await later(1000);
  expect(within(dialog).getByRole("alert").textContent).toBe("Couldn't delete. Check your connection and try again.");
  expect(document.activeElement).toBe(inPanel(dialog, "Cancel"));

  remove.mockResolvedValueOnce({ ok: true, entry: { ...copperKite, ...saved } });
  await later(400);
  fireEvent.click(inPanel(dialog, "Yes, Delete"));
  expect(remove).toHaveBeenCalledTimes(2);
});
