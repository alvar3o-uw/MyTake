import { expect, test } from "./fixture";

test("trip 2: search, add, rate, reload, edit, and reload", async ({ page, createAccount, signInAs }) => {
  const account = await createAccount([]);
  await signInAs(account.cookie);

  await page.goto("/library");
  const search = page.getByRole("combobox", { name: "Add a title: search films, shows and anime" });
  await search.fill("Cobalt Ferry");

  const results = page.getByRole("listbox", { name: "Matching titles" });
  await results.getByRole("option", { name: /Cobalt Ferry/ }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("group", { name: "Status" }).getByRole("button", { name: "Watched" }).click();
  await dialog.getByLabel("Rating").fill("8.5");
  await dialog.getByLabel("Your Take").fill("Sharp ferry ride");
  await dialog.getByRole("button", { name: "Add to Library" }).click();
  await expect(dialog).toBeHidden();

  const library = page.getByRole("list", { name: "Your library" });
  const card = library.getByRole("link", { name: /Cobalt Ferry/ });
  await expect(card).toBeVisible();
  await expect(card).toContainText("8.5");

  await page.reload();
  await expect(card).toBeVisible();
  await expect(card).toContainText("8.5");

  await card.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Rating")).toHaveValue("8.5");
  await expect(dialog.getByLabel("Your Take")).toHaveValue("Sharp ferry ride");
  await dialog.getByLabel("Rating").fill("9.2");
  await dialog.getByLabel("Your Take").fill("Even better the second time");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(dialog).toBeHidden();

  await page.reload();
  await expect(card).toContainText("9.2");
  await card.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Rating")).toHaveValue("9.2");
  await expect(dialog.getByLabel("Your Take")).toHaveValue("Even better the second time");
});

test("trip 3: tick episodes, reload, and library card agrees", async ({ page, createAccount, signInAs }) => {
  const account = await createAccount([
    { mediaType: "tv", tmdbId: 980003, status: "watchlist" },
  ]);
  await signInAs(account.cookie);

  await page.goto("/library");
  const library = page.getByRole("list", { name: "Your library" });
  await library.getByRole("link", { name: /Lantern Bureau/ }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("link", { name: "Open Show" }).click();
  await expect(page).toHaveURL(/\/shows\//);

  const ep1 = page.getByRole("checkbox", { name: /S1E1 · Dispatch 1\.1/ });
  const ep2 = page.getByRole("checkbox", { name: /S1E2 · Dispatch 1\.2/ });
  await expect(ep1).toBeVisible();
  const saveEpisode = () =>
    page.waitForResponse((res) => res.request().method() === "POST" && res.url().includes("/shows/") && res.ok());
  await Promise.all([saveEpisode(), ep1.check()]);
  await Promise.all([saveEpisode(), ep2.check()]);

  await expect(page.getByText("2 of 3 watched")).toBeVisible();

  await page.reload();
  await expect(ep1).toBeChecked();
  await expect(ep2).toBeChecked();
  await expect(page.getByText("2 of 3 watched")).toBeVisible();

  await page.goto("/library");
  const card = library.getByRole("link", { name: /Lantern Bureau/ });
  await expect(card).toContainText("Watching");
  await expect(card).toContainText("Watched Up to S1E2");
});

test("trip 4: Dec 13 regression — back from show page and Save Changes keeps new status", async ({
  page,
  createAccount,
  signInAs,
}) => {
  const account = await createAccount([
    { mediaType: "tv", tmdbId: 980004, status: "watching" },
  ]);
  await signInAs(account.cookie);

  await page.goto("/library");
  const library = page.getByRole("list", { name: "Your library" });
  const card = library.getByRole("link", { name: /Paper Comet Club/ });
  await expect(card).toContainText("Watching");

  await card.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("link", { name: "Open Show" }).click();
  await expect(page).toHaveURL(/\/shows\//);

  const saveEpisode = () =>
    page.waitForResponse((res) => res.request().method() === "POST" && res.url().includes("/shows/") && res.ok());
  for (let i = 1; i <= 4; i++) {
    const ep = page.getByRole("checkbox", { name: new RegExp(`S1E${i} · Dispatch 1\\.${i}`) });
    await expect(ep).toBeVisible();
    await Promise.all([saveEpisode(), ep.check()]);
  }
  await expect(page.getByText("4 of 4 watched")).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/library/);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(dialog).toBeHidden();

  await page.reload();
  await expect(card).toContainText("Watched");
  await expect(card).not.toContainText("Watching");
});
