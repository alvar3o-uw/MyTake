import { expect, test } from "./fixture";

test("trip 5: filter, open a show, and browser Back keeps the filter", async ({
  page,
  createAccount,
  signInAs,
}) => {
  const account = await createAccount([
    { mediaType: "movie", tmdbId: 980001, status: "watched", rating: 85 },
    { mediaType: "tv", tmdbId: 980003, status: "watching" },
    { mediaType: "tv", tmdbId: 980004, status: "watching" },
  ]);
  await signInAs(account.cookie);

  await page.goto("/library");
  const library = page.getByRole("list", { name: "Your library" });
  await expect(library.getByRole("link", { name: /Cobalt Ferry/ })).toBeVisible();
  await expect(library.getByRole("link", { name: /Paper Comet Club/ })).toBeVisible();

  await page.getByRole("group", { name: "Medium" }).getByRole("button", { name: "Anime" }).click();
  await expect(page).toHaveURL(/medium=anime/);
  await expect(library.getByRole("link", { name: /Paper Comet Club/ })).toBeVisible();
  await expect(library.getByRole("link", { name: /Cobalt Ferry/ })).toBeHidden();
  await expect(library.getByRole("link", { name: /Lantern Bureau/ })).toBeHidden();

  await library.getByRole("link", { name: /Paper Comet Club/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("link", { name: "Open Show" }).click();
  await expect(page).toHaveURL(/\/shows\//);
  await expect(page.getByRole("checkbox", { name: /S1E1 · Dispatch 1\.1/ })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/library.*medium=anime/);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByRole("group", { name: "Medium" }).getByRole("button", { name: "Anime" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(library.getByRole("link", { name: /Paper Comet Club/ })).toBeVisible();
  await expect(library.getByRole("link", { name: /Cobalt Ferry/ })).toBeHidden();
  await expect(library.getByRole("link", { name: /Lantern Bureau/ })).toBeHidden();
});

test("trip 6: move to Watchlist with its confirmation dialog", async ({
  page,
  createAccount,
  signInAs,
}) => {
  const account = await createAccount([
    { mediaType: "tv", tmdbId: 980003, status: "watching", rating: 80 },
  ]);
  await signInAs(account.cookie);

  await page.goto("/library");
  const library = page.getByRole("list", { name: "Your library" });
  const card = library.getByRole("link", { name: /Lantern Bureau/ });
  await expect(card).toContainText("Watching");
  await expect(card).toContainText("8.0");

  await card.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("group", { name: "Status" }).getByRole("button", { name: "Watchlist" }).click();
  await dialog.getByRole("button", { name: "Save Changes" }).click();

  const confirmDialog = page.getByRole("alertdialog", { name: "Move to Watchlist?" });
  await expect(confirmDialog).toBeVisible();
  const confirmButton = confirmDialog.getByRole("button", { name: "Move to Watchlist" });

  // Confirm ignores clicks for the first 400 ms after opening.
  await expect(async () => {
    if (await confirmDialog.isVisible()) {
      await confirmButton.click();
    }
    await expect(confirmDialog).toBeHidden({ timeout: 250 });
  }).toPass({ timeout: 5_000 });

  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(card).toContainText("Watchlist");
  await expect(card).not.toContainText("8.0");
});

test("trip 7: hold to delete removes entry and persists after reload", async ({
  page,
  createAccount,
  signInAs,
}) => {
  const account = await createAccount([
    { mediaType: "movie", tmdbId: 980001, status: "watched", rating: 85 },
    { mediaType: "movie", tmdbId: 980002, status: "watchlist" },
  ]);
  await signInAs(account.cookie);

  await page.goto("/library");
  const library = page.getByRole("list", { name: "Your library" });
  const targetCard = library.getByRole("link", { name: /Cobalt Ferry/ });
  const keepCard = library.getByRole("link", { name: /A Pocket of Thunder/ });
  await expect(targetCard).toBeVisible();
  await expect(keepCard).toBeVisible();

  await targetCard.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();

  const holdButton = dialog.getByRole("button", { name: "Hold to Delete" });
  await holdButton.click();
  await expect(dialog).toBeVisible();

  await page.goto("/library");
  await expect(targetCard).toBeVisible();
  await targetCard.click();
  await expect(dialog).toBeVisible();

  const holdButtonAfterReload = dialog.getByRole("button", { name: "Hold to Delete" });
  await holdButtonAfterReload.hover();
  await page.mouse.down();
  try {
    await expect(dialog).toBeHidden({ timeout: 5_000 });
  } finally {
    await page.mouse.up();
  }

  await expect(targetCard).toBeHidden();
  await expect(keepCard).toBeVisible();

  await page.reload();
  await expect(targetCard).toBeHidden();
  await expect(keepCard).toBeVisible();
});

test("trip 8: demo account shows its banner and can add a title", async ({
  page,
  createDemo,
  signInAs,
}) => {
  const demo = await createDemo();
  await signInAs(demo.cookie);

  await page.goto("/library");
  const demoBar = page.getByRole("region", { name: "Demo account" });
  await expect(demoBar).toBeVisible();
  await expect(demoBar).toContainText("Demo account.");
  const beforeMatch = (await demoBar.textContent())?.match(/(\d+)\s+of\s+(\d+)\s+adds left/);
  expect(beforeMatch, "Demo bar should show remaining adds").not.toBeNull();
  const addsBefore = Number(beforeMatch![1]);
  const addsLimit = Number(beforeMatch![2]);

  const search = page.getByRole("combobox", { name: "Add a title: search films, shows and anime" });
  await search.fill("A Pocket of Thunder");

  const results = page.getByRole("listbox", { name: "Matching titles" });
  await results.getByRole("option", { name: /A Pocket of Thunder/ }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Add to Library" }).click();
  await expect(dialog).toBeHidden();

  const library = page.getByRole("list", { name: "Your library" });
  const addedCard = library.getByRole("link", { name: /A Pocket of Thunder/ });
  await expect(addedCard).toBeVisible();

  await page.reload();
  await expect(demoBar).toBeVisible();
  await expect(demoBar).toContainText(`${addsBefore - 1} of ${addsLimit} adds left`);
  await expect(addedCard).toBeVisible();
});
