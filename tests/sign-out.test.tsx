// Sign Out leaves with a full page load, so it can't spin on a page the client router never leaves (live, Dec 17).
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SignOutButton } from "@/app/library/sign-out-button";
import { signOut } from "@/lib/auth-client";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));

const out = vi.mocked(signOut);
const load = vi.fn(); // window.location.replace: a full page load

beforeEach(() => {
  out.mockReset();
  load.mockReset();
  router.replace.mockReset();
  vi.stubGlobal("location", { ...window.location, replace: load });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a signed-out click loads the start page in full", async () => {
  out.mockResolvedValue({ data: { success: true }, error: null } as never);
  render(<SignOutButton />);

  await userEvent.click(screen.getByRole("button", { name: "Sign Out" }));

  expect(load).toHaveBeenCalledWith("/");
  expect(router.replace).not.toHaveBeenCalled();
});

test("a given destination is loaded in full", async () => {
  out.mockResolvedValue({ data: { success: true }, error: null } as never);
  render(<SignOutButton to="/sign-in?reset=done" />);

  await userEvent.click(screen.getByRole("button", { name: "Sign Out" }));

  expect(load).toHaveBeenCalledWith("/sign-in?reset=done");
});

test("a failed sign-out stays on the page and says so", async () => {
  out.mockResolvedValue({ data: null, error: { status: 500 } } as never);
  render(<SignOutButton />);

  await userEvent.click(screen.getByRole("button", { name: "Sign Out" }));

  expect(load).not.toHaveBeenCalled();
  expect((await screen.findByRole("alert")).textContent).toBe("Couldn't sign out. Try again.");
  expect(screen.getByRole("button", { name: "Sign Out" }).hasAttribute("disabled")).toBe(false);
});
