// Browser tests for what jsdom can't judge: reduced motion (F7 AC16), the Ratings tab's ring (F7 AC17) and Account's
// ranked rows as whole-row link targets (F7 review B5).
// Runs in Chrome through Playwright (as tools/ui-check.mjs), against tools/ui-session.mjs's signed-in proxy started
// with --seed shows or --seed stats, with MyTake on `npm run dev`:
//   node tools/browser-tests.mjs http://127.0.0.1:3100 [--channel chrome]
// Prints one PASS or FAIL line per check and exits 1 if any failed. Writes are held (never sent), so the seed stays.
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: flags, positionals: [origin] } = parseArgs({
  allowPositionals: true, options: { channel: { type: "string", default: "chrome" } },
});
if (!origin) {
  console.error("Expected the ui-session proxy's URL, e.g. http://127.0.0.1:3100");
  process.exit(2);
}

let failed = false;
function report(ok, name, detail = "") {
  if (!ok) failed = true;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

// The show page as a person reaches it: the show's card, its panel, then the "Open Show" handle.
async function openShow(page, name) {
  await page.goto(new URL("/library", origin).href);
  await page.locator(`main li > [data-slot="entry-card"]:has-text("${name}")`).click();
  await page.locator("a.lib-handle").click();
  await page.locator("main .show-progress").waitFor();
  await page.waitForTimeout(800); // the slide and the season lists settle
}

// The page's scroll position on every frame for `ms`: smooth scrolling passes through many, a jump through one or two.
const scrollPositions = (page, ms) => page.evaluate((duration) => new Promise((done) => {
  const seen = [window.scrollY];
  const start = performance.now();
  (function frame() {
    seen.push(window.scrollY);
    if (performance.now() - start < duration) requestAnimationFrame(frame);
    else done([...new Set(seen)]);
  })();
}), ms);

const browser = await chromium.launch({ channel: flags.channel, headless: true });
try {
  for (const reducedMotion of ["reduce", "no-preference"]) {
    const reduced = reducedMotion === "reduce";
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion });
    const page = await context.newPage();
    // Every write to a show (a server action posts to /shows/<entry id>) is held: the page stays pending.
    await page.route(/\/shows\/[0-9a-f-]{36}$/, () => {});

    // AC16 (1): the keyboard "Next" scroll jumps under reduce and scrolls smoothly otherwise.
    await openShow(page, "Severance");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator("main .show-next").focus();
    const scrolling = scrollPositions(page, 700);
    await page.keyboard.press("Enter");
    const positions = await scrolling;
    const moved = positions.length > 1;
    report(moved && (reduced ? positions.length <= 3 : positions.length > 3),
      `AC16 Next scroll ${reducedMotion}`, `${positions.length} scroll positions`);

    // AC16 (2): "More" grows its description open over many frames; under reduce it opens in one step.
    await openShow(page, "Mushi-Shi");
    const more = page.locator("main .show-eps button.show-desc-toggle").first();
    await more.scrollIntoViewIfNeeded();
    const growing = more.evaluate((button, duration) => new Promise((done) => {
      const text = button.previousElementSibling;
      const height = () => Math.round(text.getBoundingClientRect().height);
      const seen = [height()];
      const start = performance.now();
      (function frame() {
        seen.push(height());
        if (performance.now() - start < duration) requestAnimationFrame(frame);
        else done([...new Set(seen)]);
      })();
    }), 1000);
    await more.click();
    const heights = await growing;
    report(heights.at(-1) > heights[0] && (reduced ? heights.length === 2 : heights.length > 3),
      `AC16 More growth ${reducedMotion}`, `${heights.length} heights, ${heights[0]} to ${heights.at(-1)}px`);

    // AC16 (3): Watched (confirmed) fills the remaining ticks; they pop only without a preference.
    await openShow(page, "Severance");
    await page.locator('main .show-status [role="group"] button:has-text("Watched")').click();
    // Its "Mark as Watched?" ask ignores clicks for its first 400 ms.
    await page.waitForTimeout(500);
    await page.locator('[role="alertdialog"] button:has-text("Mark Watched")').click();
    const popping = page.locator("main .show-ep[data-pop] .show-tick:checked").first();
    await popping.waitFor({ state: "attached", timeout: 3000 });
    const pop = await popping.evaluate((element) => getComputedStyle(element).animationName);
    report(reduced ? pop === "none" : pop === "show-pop", `AC16 Watched pop ${reducedMotion}`, `animation ${pop}`);

    await context.close();
  }

  // AC17: the selected Ratings tab keeps its faint ring once focus moves into its panel.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await openShow(page, "Severance");
  const ratings = page.locator('main [role="tablist"] [role="tab"]:has-text("Ratings")');
  await ratings.click();
  // Tab on until focus is inside the panel (the progress block, with "Next", sits between the tabs and the panel).
  const inPanel = () => page.evaluate(() => Boolean(document.activeElement?.closest('[role="tabpanel"]')));
  for (let presses = 0; presses < 8 && !(await inPanel()); presses++) await page.keyboard.press("Tab");
  const inside = await inPanel();
  // The gliding highlight behind the tab wears the ring (components/glide.tsx), once its slide is over.
  await page.waitForTimeout(500);
  const { ring, off } = await ratings.evaluate((tab) => {
    const glide = tab.parentElement.querySelector(":scope > .glide");
    const [at, over] = [glide, tab].map((element) => element.getBoundingClientRect());
    return { ring: getComputedStyle(glide).boxShadow, off: Math.max(Math.abs(at.left - over.left), Math.abs(at.width - over.width)) };
  });
  report(inside && off < 1 && (await ratings.getAttribute("aria-selected")) === "true" && /rgba\(255, 255, 255, 0\.14\).*inset|inset.*rgba\(255, 255, 255, 0\.14\)/.test(ring),
    "AC17 Ratings tab ring", `focus in panel: ${inside}; highlight ${off.toFixed(1)}px off the tab; box-shadow ${ring}`);
  // Review B5: each ranked show row on Account is one link target at least 44px tall, corner to corner.
  await page.goto(new URL("/account", origin).href);
  await page.locator("main .acct-top li a").first().waitFor();
  const rows = await page.locator("main .acct-top li:has(a)").evaluateAll((items) => items.map((item) => {
    item.scrollIntoView({ block: "center", behavior: "instant" }); // elementFromPoint sees only the viewport
    const box = item.getBoundingClientRect();
    const link = item.querySelector("a");
    const hits = [[box.left + 2, box.top + 2], [box.right - 2, box.bottom - 2], [box.left + box.width / 2, box.bottom - 2]]
      .map(([x, y]) => document.elementFromPoint(x, y)?.closest("a") === link);
    return { height: Math.round(box.height), covered: hits.every(Boolean) };
  }));
  report(rows.length > 0 && rows.every(({ height, covered }) => height >= 44 && covered),
    "Account ranked rows are 44px link targets", rows.map(({ height, covered }) => `${height}px ${covered ? "covered" : "NOT covered"}`).join(", "));
  await context.close();
} finally {
  await browser.close();
}
process.exitCode = failed ? 1 : 0;
