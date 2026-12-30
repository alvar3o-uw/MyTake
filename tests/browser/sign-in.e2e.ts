import { expect, test } from "./fixture";

test("trip 1: sign in with email and password, see library, and sign out", async ({ page, createAccount }) => {
  const account = await createAccount([
    { mediaType: "movie", tmdbId: 980001, status: "watched", rating: 88 },
  ]);

  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign In to MyTake" })).toBeVisible();

  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Sign In" }).click();

  await expect(page).toHaveURL(/\/library$/);
  const library = page.getByRole("list", { name: "Your library" });
  await expect(library.getByRole("link", { name: /Cobalt Ferry/ })).toBeVisible();

  await page.getByRole("button", { name: "Sign Out" }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto("/library");
  await expect(page).toHaveURL(/\/sign-in/);
});
