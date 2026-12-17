// The Account page (AC10–AC12 page side): its top bar, the email, the delete section, the password as the
// confirmation (checked before sending, "Password is wrong" on the field), busy with the label kept, and a full
// navigation to /?account=deleted once the account is gone.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AccountScreen } from "@/app/account/account-screen";
import { deleteUser } from "@/lib/auth-client";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn(), deleteUser: vi.fn() }));

const remove = vi.mocked(deleteUser);
const leave = vi.fn();

beforeEach(() => {
  remove.mockReset();
  leave.mockReset();
  vi.stubGlobal("location", { ...window.location, replace: leave });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const refused = (status: number, code?: string) =>
  ({ data: null, error: { status, code, statusText: "", message: "Refused" } }) as never;

const password = () => screen.getByLabelText("Password") as HTMLInputElement;
const deleteButton = () => screen.getByRole("button", { name: "Delete Account" }) as HTMLButtonElement;
const description = (element: HTMLElement) => (element.getAttribute("aria-describedby") ?? "").split(" ")
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

async function openAccount(email = "name@example.com") {
  await act(async () => {
    render(<AccountScreen email={Promise.resolve(email)} stats={new Promise(() => {})} names={new Promise(() => {})} />);
  });
  return userEvent.setup();
}

test("Account shows its heading, the account's email, and the delete section with a password and a destructive button", async () => {
  await openAccount();

  const main = screen.getByRole("main");
  expect(within(main).getByRole("heading", { level: 1, name: "Account" })).toBeTruthy();
  expect(within(main).getByText("Email")).toBeTruthy();
  expect(within(main).getByText("name@example.com")).toBeTruthy();
  const section = within(main).getByRole("region", { name: "Delete Account" });
  expect(within(section).getByRole("heading", { level: 2, name: "Delete Account" })).toBeTruthy();
  expect(within(section).getByText("Deletes your account and all your entries. This can't be undone.")).toBeTruthy();
  expect(password().type).toBe("password");
  expect(password().autocomplete).toBe("current-password");
  expect(section.contains(password())).toBe(true);
  expect(deleteButton().className).toContain("bg-destructive");
  expect(deleteButton().disabled).toBe(false);
});

test("the Account top bar links MyTake. and Library to the library, then Sign out", async () => {
  await openAccount();

  const bar = screen.getByRole("banner");
  const links = within(bar).getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual(["MyTake.", "Library"]);
  expect(links.map((link) => link.getAttribute("href"))).toEqual(["/library", "/library"]);
  const signOut = within(bar).getByRole("button", { name: "Sign Out" });
  expect(links[1].parentElement!.contains(signOut)).toBe(true);
  expect(within(bar).queryByRole("combobox")).toBeNull(); // no Add field
});

test("an empty password is refused on its field and nothing is sent", async () => {
  const user = await openAccount();

  await user.click(deleteButton());
  expect(screen.getByRole("alert").textContent).toBe("Enter your password");
  expect(password().getAttribute("aria-invalid")).toBe("true");
  expect(description(password())).toBe("Enter your password");
  expect(document.activeElement).toBe(password());
  expect(remove).not.toHaveBeenCalled();

  await user.type(password(), "a");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(password().getAttribute("aria-invalid")).toBeNull();
});

test("a wrong password (400 INVALID_PASSWORD) says Password is wrong on the field, keeps it and focuses it", async () => {
  remove.mockResolvedValue(refused(400, "INVALID_PASSWORD"));
  const user = await openAccount();
  await user.type(password(), "not the password");

  await user.click(deleteButton());
  expect(remove).toHaveBeenCalledWith({ password: "not the password" });
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Password is wrong");
  expect(password().getAttribute("aria-invalid")).toBe("true");
  expect(description(password())).toBe("Password is wrong");
  expect(password().value).toBe("not the password");
  expect(document.activeElement).toBe(password());
  expect(leave).not.toHaveBeenCalled();
});

test.each([
  ["a 429", () => remove.mockResolvedValue(refused(429)), "Too many attempts. Wait a few seconds and try again."],
  ["any other refusal", () => remove.mockResolvedValue(refused(500)), "Couldn't delete your account. Check your connection and try again."],
  ["no answer", () => remove.mockRejectedValue(new TypeError("Failed to fetch")), "Couldn't delete your account. Check your connection and try again."],
])("%s says so, keeps the password and focuses the message", async (_, refuse, text) => {
  refuse();
  const user = await openAccount();
  await user.type(password(), "the password");

  await user.click(deleteButton());
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(text);
  expect(document.activeElement).toBe(alert);
  expect(password().value).toBe("the password");
  expect(password().getAttribute("aria-invalid")).toBeNull();
  expect(leave).not.toHaveBeenCalled();
});

test("Delete account shows busy with its label kept and the field locked, and ignores a second submit", async () => {
  let finish: (value: never) => void = () => {};
  remove.mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
  const user = await openAccount();
  await user.type(password(), "the password");
  const submit = deleteButton();

  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled).toBe(true);
  expect(deleteButton()).toBe(submit);
  expect(password().readOnly).toBe(true);
  fireEvent.submit(submit.closest("form")!);
  expect(remove).toHaveBeenCalledTimes(1);

  await act(async () => finish(refused(500)));
  expect(submit.getAttribute("aria-busy")).toBeNull();
  expect(password().readOnly).toBe(false);
});

test("a delete that succeeds leaves with a full navigation to /?account=deleted, busy until it lands", async () => {
  remove.mockResolvedValue({ data: { success: true, message: "User deleted" }, error: null } as never);
  const user = await openAccount();
  await user.type(password(), "the password");

  await user.click(deleteButton());
  expect(leave).toHaveBeenCalledWith("/?account=deleted");
  expect(router.replace).not.toHaveBeenCalled();
  expect(deleteButton().getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByRole("alert")).toBeNull();
});
