import { expect, test } from "./fixture";

test("trip: open the confirm link, mistype the password, then confirm and land in the library", async ({ page, createUnconfirmedAccount }) => {
  const account = await createUnconfirmedAccount();

  await page.goto(account.link);
  await expect(page.getByText(`Enter the password you signed up with to confirm ${account.email}.`)).toBeVisible();
  await expect(page.getByRole("link", { name: "Set a new one." })).toHaveAttribute("href", "/forgot-password");

  const password = page.getByLabel("Password");
  const confirm = page.getByRole("button", { name: "Confirm Email" });
  await password.fill("not the password");
  await confirm.click();
  await expect(page.getByText("That's not the password you signed up with.")).toBeVisible();
  await expect(password).toBeFocused();

  // Nothing was confirmed: signing in with the right password still asks for it.
  const signIn = await page.request.post("/api/auth/sign-in/email", {
    headers: { origin: new URL(page.url()).origin },
    data: { email: account.email, password: account.password },
  });
  expect(signIn.status()).toBe(403);
  expect(await signIn.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });

  await password.fill(account.password);
  await confirm.click();
  await expect(page).toHaveURL(/\/library(\?verified=1)?$/);
  await expect(page.getByText("Email confirmed.")).toBeVisible();

  await page.getByRole("button", { name: "Sign Out" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/library$/);
});

test("the server refuses a confirm link sent without its password", async ({ page, createUnconfirmedAccount }) => {
  const account = await createUnconfirmedAccount();
  await page.goto("/sign-in");
  const headers = { origin: new URL(page.url()).origin };
  const token = new URLSearchParams(account.link.split("#")[1]).get("token");

  expect((await page.request.post("/api/auth/confirm-email", { headers, data: { token } })).status()).toBe(400);
  const signIn = await page.request.post("/api/auth/sign-in/email", {
    headers, data: { email: account.email, password: account.password },
  });
  expect(signIn.status()).toBe(403);
});
