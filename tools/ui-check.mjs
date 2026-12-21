#!/usr/bin/env node
/*
 * Capture structure adapted from hallmark skills/hallmark/scripts/capture.mjs
 * at commit 04977e1: https://github.com/nutlope/hallmark
 * The feedback probe is a new implementation of prose rules: ui-ux-pro-max-skill
 * ux-guidelines.csv (MIT, https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) and the
 * motion ranges in hallmark references/craft.md §5.
 *
 * MIT License
 *
 * Copyright (c) 2026 Hallmark contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
// node tools/ui-check.mjs <url | file.html | folder> [--states <name,name>] [--states-file <path>]
//      [--out <dir>] [--widths 375,768,1440] [--channel chrome]
// node tools/ui-check.mjs <url> --capture-only [--out <dir>]  # screenshots at 1440 and 375
// node tools/ui-check.mjs --design DESIGN.md
// A recipe may name probe: { selector, hover: [min, max], press: [min, max], state: [min, max] } (ms; defaults
// 150-250, 100-150, 200-300): at 1440, Tab to that control, hover it, press it, and warn when nothing changes.
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values: flags, positionals } = parseArgs({ allowPositionals: true, options: {
  states: { type: 'string' }, 'states-file': { type: 'string' }, out: { type: 'string', default: './ui-check' },
  widths: { type: 'string', default: '375,768,1440' }, channel: { type: 'string', default: 'chrome' },
  'capture-only': { type: 'boolean' }, design: { type: 'string' },
} });
const target = flags.design ?? positionals[0], out = resolve(flags.out), items = [], screenshots = [];
const widths = flags.design ? [] : flags['capture-only'] ? [1440, 375] : [...new Set(flags.widths.split(',').map(Number))];
let states = [];
const clean = value => String(value).replace(/\s+/g, ' ').trim();
function item(level, check, state = null, width = null, detail = '', selectors = []) {
  detail = clean(detail);
  items.push({ level, check, state, width, detail, selectors });
  console.log(`${level} ${check}${state === null ? '' : ` ${clean(state)}${width === null ? '' : `@${width}`}`}${width !== null || detail ? `: ${detail}` : ''}`);
}
class NotRun extends Error {}
async function dependency(name) {
  for (const dir of [process.cwd(), dirname(fileURLToPath(import.meta.url))]) {
    try { return await import(pathToFileURL(createRequire(join(dir, 'noop.js')).resolve(name)).href); } catch {}
  }
  throw new NotRun('playwright not installed (npm i -D playwright @axe-core/playwright)');
}
function design() {
  let lines;
  try { lines = readFileSync(resolve(flags.design), 'utf8').split(/\r?\n/); }
  catch (error) { item('FAIL', 'design', flags.design, null, error.message); return; }
  for (const heading of ['Mode', 'Idea', 'Signature', 'Layout', 'Fonts', 'Colour roles', 'Scales', 'Motion', 'States', 'Refusals']) {
    const index = lines.findIndex(line => line.replace(/^##\s+|\s+#+\s*$/g, '').trim().toLowerCase() === heading.toLowerCase() && /^##\s+/.test(line));
    const rest = lines.slice(index + 1), end = rest.findIndex(line => /^#{1,6}\s+/.test(line));
    const filled = index >= 0 && rest.slice(0, end < 0 ? undefined : end).some(line => line.trim());
    item(filled ? 'PASS' : 'FAIL', 'design', heading, null, index < 0 ? 'missing' : filled ? '' : 'empty');
  }
}
async function serve(path) {
  const location = realpathSync(resolve(path)), file = statSync(location).isFile();
  const root = file ? dirname(location) : location;
  const mime = {
    '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  };
  const server = createServer((req, res) => {
    try {
      let path = realpathSync(resolve(root, `.${decodeURIComponent(new URL(req.url, 'http://localhost').pathname)}`));
      if (statSync(path).isDirectory()) path = realpathSync(join(path, 'index.html'));
      const rel = relative(root, path);
      if (rel === '..' || rel.startsWith(`..${sep}`)) { res.writeHead(403).end(); return; }
      const body = readFileSync(path);
      res.writeHead(200, { 'Content-Type': mime[extname(path)] ?? 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch { res.writeHead(404).end('Not found'); }
  });
  await new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); });
  return { server, url: `http://127.0.0.1:${server.address().port}/${file ? encodeURIComponent(basename(location)) : ''}`, file };
}
// Passed to page.evaluate: all DOM heuristics stay here so the file can be copied alone.
async function inspect({ mode, selector: probed }) {
  const style = e => getComputedStyle(e), text = e => (e.textContent ?? '').trim();
  const visible = e => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && e.getClientRects().length;
  const selector = e => {
    if (e.id) return `#${CSS.escape(e.id)}`;
    const parent = e.parentElement, siblings = [...parent.children].filter(s => s.localName === e.localName);
    const suffix = e.classList.length ? '.' + [...e.classList].slice(0, 2).map(c => CSS.escape(c)).join('.') : `:nth-of-type(${siblings.indexOf(e) + 1})`;
    return `${parent.id ? `#${CSS.escape(parent.id)} > ` : ''}${e.localName}${suffix}`;
  };
  const frame = () => new Promise(r => requestAnimationFrame(r));
  if (mode === 'key') return [...document.querySelectorAll('*')].indexOf(document.querySelector(probed));
  if (mode === 'feel') { // the probed control after the transitions an action started: what it shows, how long they ran
    const e = document.querySelector(probed);
    await frame(); await frame();
    const moving = document.getAnimations().filter(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity);
    const ms = list => list.map(a => ({ ms: Math.round(a.effect.getTiming().duration), property: a.transitionProperty ?? '' }));
    const own = moving.filter(a => e.contains(a.effect?.target));
    await Promise.race([Promise.all(moving.map(a => a.finished.catch(() => {}))), new Promise(r => setTimeout(r, 1500))]);
    const properties = ['color', 'background-color', 'border-color', 'box-shadow', 'outline-style', 'outline-width',
      'outline-color', 'transform', 'opacity', 'text-decoration-line'];
    return { look: [e, ...e.querySelectorAll('*')].slice(0, 20).map(x => properties.map(p => style(x).getPropertyValue(p)).join('|')).join('/'),
      own: ms(own), others: ms(moving.filter(a => !own.includes(a))) };
  }
  if (mode === 'focus') {
    const e = document.activeElement;
    if (!e || e === document.body || e === document.documentElement) return null;
    const properties = ['outline-style', 'outline-width', 'box-shadow', 'background-color', 'border-color', 'color', 'text-decoration-line'];
    const values = () => properties.map(p => style(e).getPropertyValue(p)).join('|');
    await frame(); const focused = values(); e.blur(); await frame(); const blurred = values();
    e.focus({ preventScroll: true });
    return { key: [...document.querySelectorAll('*')].indexOf(e), selector: selector(e), different: focused !== blurred };
  }
  const elements = [...document.querySelectorAll('body, body *')].filter(visible);
  const root = document.documentElement, before = root.scrollWidth > root.clientWidth;
  if (mode === 'zoom') {
    const probe = document.querySelector('p') ?? document.body, originalSize = parseFloat(style(probe).fontSize);
    const sizes = elements.map(e => [e, parseFloat(style(e).fontSize)]);
    for (const [e, size] of sizes) e.style.fontSize = `${size * 2}px`;
    await frame();
    // Text hidden on purpose (screen-reader-only, an off-screen skip link) is not clipped text.
    const onPurpose = e => { const r = e.getBoundingClientRect(), s = style(e);
      return r.width <= 1 || r.height <= 1 || r.bottom <= 0 || r.right <= 0 || s.clip !== 'auto' || s.clipPath !== 'none'; };
    const clipped = elements.filter(e => text(e) && !onPurpose(e) && (
      (['hidden', 'clip'].includes(style(e).overflowX) && e.scrollWidth > e.clientWidth) ||
      (['hidden', 'clip'].includes(style(e).overflowY) && e.scrollHeight > e.clientHeight)));
    return { enlarged: parseFloat(style(probe).fontSize) >= originalSize * 1.9,
      overflow: !before && root.scrollWidth > root.clientWidth, selectors: clipped.slice(0, 3).map(selector) };
  }
  const offenders = elements.filter(e => e.getBoundingClientRect().right > root.clientWidth || e.getBoundingClientRect().left < 0)
    .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width).slice(0, 3).map(selector);
  const all = elements.filter(e => { const s = style(e), seconds = s.transitionDuration.split(',').map(parseFloat);
    return s.transitionProperty.split(',').some((p, i) => p.trim() === 'all' && seconds[i % seconds.length] > 0); });
  return { scroll: root.scrollWidth, client: root.clientWidth, offenders, transitionAll: all.slice(0, 3).map(selector) };
}
async function assets(page, captureOnly) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const image of document.images) image.loading = 'eager';
    const images = [...document.images].filter(i => !i.complete).map(i => new Promise(r => {
      i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true });
    }));
    await Promise.race([Promise.all(images), new Promise(r => setTimeout(r, 6000))]);
  });
  if (captureOnly) await page.waitForTimeout(1000);
}
async function capture(page, name, state, width, check = 'capture', errors = []) {
  try {
    const path = join(out, name);
    await page.screenshot({ path, fullPage: true });
    if (!statSync(path).size) throw new Error('missing or empty screenshot');
    screenshots.push(path);
    item(errors.length ? 'FAIL' : 'PASS', check, state, width, errors.length ? errors.slice(0, 5).join('; ') : name);
  } catch (error) { item('FAIL', check, state, width, error.message); }
}
async function main() {
  if (!target) throw new Error('usage: node tools/ui-check.mjs <url | file.html | folder> or --design DESIGN.md');
  if (flags.design) { design(); return; }
  if (!widths.length || widths.some(w => !Number.isInteger(w) || w <= 0)) throw new Error('--widths requires positive integers');
  let recipes = [{ name: 'default', route: '/', ready: { selector: 'body' } }], implicit = true;
  if (!flags['capture-only']) {
    const path = resolve(flags['states-file'] ?? './ui-states.mjs');
    if (flags['states-file'] || existsSync(path)) { recipes = (await import(pathToFileURL(path).href)).default; implicit = false; }
    if (!Array.isArray(recipes) || recipes.some(r => !r || typeof r.name !== 'string' || !r.name.trim() || (r.probe && typeof r.probe.selector !== 'string')))
      throw new Error('states file must default-export named recipes (a probe needs a selector)');
    if (flags.states !== undefined) recipes = flags.states.split(',').map(name => {
      const recipe = recipes.find(r => r.name === name.trim());
      if (!recipe) item('FAIL', 'state', name.trim(), null, 'no recipe');
      return recipe;
    }).filter(Boolean);
  }
  states = recipes.map(r => r.name);
  if (!recipes.length) { item('FAIL', 'states', null, null, 'no states to check'); return; }
  if (!implicit) recipes = recipes.filter(recipe => {
    if (recipe.ready?.selector || recipe.ready?.text) return true;
    item('FAIL', 'state', recipe.name, null, 'no ready check');
    return false;
  });
  if (!recipes.length) return;
  const playwright = await dependency('playwright');
  const { chromium } = playwright.default ?? playwright;
  const axe = await dependency('@axe-core/playwright');
  const AxeBuilder = axe.AxeBuilder ?? axe.default;
  let browser, local;
  try {
    try { browser = await chromium.launch({ channel: flags.channel, headless: true }); }
    catch (error) { throw new NotRun(`browser channel ${flags.channel} failed to launch: ${error.message.split('\n')[0]}`); }
    let url = target;
    try {
      if (!/^https?:\/\//i.test(target)) { local = await serve(target); url = local.url; }
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      await response.body?.cancel();
    } catch (error) { throw new NotRun(`target cannot be reached: ${target}: ${error.message.split('\n')[0]}`); }
    const probe = async (page, recipe) => {
      const { selector } = recipe.probe, state = recipe.name, control = page.locator(selector).first();
      if (!await control.count()) { item('WARN', 'feedback', state, 1440, `${selector}: not found`, [selector]); return; }
      const missing = [], key = await page.evaluate(inspect, { mode: 'key', selector });
      let focus = null; // the Tab walk reaches the control and shows focus
      for (let i = 0; i < 40 && !focus; i++) {
        await page.keyboard.press('Tab'); const f = await page.evaluate(inspect, { mode: 'focus' });
        if (f?.key === key) focus = f;
      }
      if (!focus || !focus.different) missing.push(focus ? 'no visible focus' : 'not reached by Tab');
      await page.evaluate(() => document.activeElement?.blur());
      const feel = () => page.evaluate(inspect, { mode: 'feel', selector });
      const rest = await feel(); await control.hover({ timeout: 3000 }); const hover = await feel();
      await page.mouse.down(); const press = await feel();
      if (hover.look === rest.look) missing.push('hover changes nothing');
      if (press.look === hover.look) missing.push('press changes nothing');
      const phases = [['hover', hover.own], ['press', press.own]];
      try { // state: what the click set moving, minus the control springing back from its press; the click may navigate away
        await page.mouse.up(); const after = await feel(), released = new Set(press.own.map(a => a.property));
        phases.push(['state', [...after.others, ...after.own.filter(a => !released.has(a.property))]]);
      } catch {}
      for (const problem of missing) item('WARN', 'feedback', state, 1440, `${selector}: ${problem}`, [selector]);
      if (!missing.length) item('PASS', 'feedback', state, 1440, selector, [selector]);
      for (const [phase, durations] of phases) {
        const band = recipe.probe[phase], [min, max] = Array.isArray(band) && band.length === 2 && band.every(Number.isFinite) ? band
          : { hover: [150, 250], press: [100, 150], state: [200, 300] }[phase];
        const off = [...new Set(durations.map(a => a.ms).filter(ms => ms < min || ms > max))];
        if (off.length) item('WARN', 'transition-timing', state, 1440, `${selector}: ${phase} ${off.join(', ')}ms outside ${min}-${max}ms`, [selector]);
      }
    };
    const run = async (recipe, width, kind = 'full') => {
      const reduced = kind === 'reduced', reviewsOnly = kind === 'reviews';
      const mobile = width === 375 || width === 768;
      const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1,
        isMobile: mobile, hasTouch: mobile, ...(reduced ? { reducedMotion: 'reduce' } : {}) });
      try {
        const page = await context.newPage(), errors = [], requests = new Set(), styles = new Set(), mocked = new WeakSet();
        page.setDefaultTimeout(10_000);
        // Chrome logs every 4xx/5xx as "Failed to load resource"; the requests check reports those (minus mocked ones).
        page.on('console', message => { if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) errors.push(message.text()); });
        page.on('pageerror', error => errors.push(error.message));
        const failed = request => { requests.add(request.url()); if (['font', 'stylesheet'].includes(request.resourceType())) styles.add(request.url()); };
        page.on('requestfailed', request => { if (!mocked.has(request)) failed(request); });
        page.on('response', response => { if (response.status() >= 400 && !mocked.has(response.request())) failed(response.request()); });
        // The probe really clicks: its writes never reach the app (a recipe's own mocks still answer them).
        if (kind === 'probe') await page.route('**/*', route => ['GET', 'HEAD'].includes(route.request().method()) ? route.fallback() : undefined);
        for (const mock of recipe.mock ?? []) await page.route(mock.url, async route => {
          mocked.add(route.request()); if (mock.hold) return; // hold: never answer, for a loading state
          await route.fulfill({ status: mock.status ?? 200, body: mock.body ?? '', ...(mock.contentType ? { contentType: mock.contentType } : {}) });
        });
        const state = recipe.name, check = reduced ? 'reduced-motion' : flags['capture-only'] ? 'capture' : 'state';
        try {
          const to = flags['capture-only'] || (recipe.route === '/' && (implicit || local?.file)) ? url : new URL(recipe.route ?? '/', new URL(url).origin).href;
          await page.goto(to, { waitUntil: 'load', timeout: 30_000 });
          for (const step of recipe.steps ?? []) {
            if ('click' in step) await page.locator(step.click).click();
            else if ('fill' in step) await page.locator(step.fill[0]).fill(step.fill[1]);
            else if ('press' in step) await page.keyboard.press(step.press);
            // waitFor: until any match is visible; waitGone: until no match is visible (hidden or removed).
            else if ('waitFor' in step) await page.locator(step.waitFor).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 10_000 });
            else if ('waitGone' in step) await page.locator(step.waitGone).filter({ visible: true }).first().waitFor({ state: 'hidden', timeout: 10_000 });
            else if ('wait' in step) await page.waitForTimeout(Math.max(0, Math.min(5000, Number(step.wait))));
            else throw new Error('unknown recipe step');
          }
          const ready = recipe.ready;
          const locator = ready.selector ? page.locator(ready.selector) : page.getByText(ready.text).filter({ visible: true }).first();
          await locator.waitFor({ state: 'visible', timeout: 10_000 });
          await assets(page, flags['capture-only']);
        } catch (error) {
          if (kind === 'probe') item('WARN', 'feedback', state, 1440, `${recipe.probe.selector}: probe failed: ${error.message.split('\n')[0]}`);
          else item('FAIL', check, state, width, error.message);
          return;
        }
        if (kind === 'probe') {
          try { await probe(page, recipe); }
          catch (error) { item('WARN', 'feedback', state, 1440, `${recipe.probe.selector}: probe failed: ${error.message.split('\n')[0]}`, [recipe.probe.selector]); }
          return;
        }
        const slug = state.replace(/[^\w.-]/g, '-').replace(/^\.+/, '') || 'state';
        if (reduced) {
          await capture(page, `${slug}-375-reduced.png`, state, width, 'reduced-motion', [...errors, ...requests]);
          return;
        }
        if (!reviewsOnly) {
          await capture(page, flags['capture-only'] ? `capture-${width}.png` : `${slug}-${width}.png`, state, width);
          if (flags['capture-only']) { if (styles.size) item('WARN', 'fonts', state, width, [...styles].join('; ')); return; }
          const dom = await page.evaluate(inspect, { mode: 'audit' });
          item(dom.scroll > dom.client ? 'FAIL' : 'PASS', 'overflow', state, width,
            dom.scroll > dom.client ? `${dom.scroll} > ${dom.client}; ${dom.offenders.join(', ')}` : '', dom.offenders);
          if (width === 1440 && dom.transitionAll.length) item('WARN', 'transition-all', state, width, dom.transitionAll.join(', '), dom.transitionAll);
          try {
            const results = await new AxeBuilder({ page }).analyze();
            for (const v of results.violations) {
              const wcag = v.tags.some(t => ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'].includes(t));
              item(wcag ? 'FAIL' : 'WARN', 'axe', state, width, `${v.id}: ${v.nodes.length} nodes`);
            }
            for (const v of results.incomplete) item('REVIEW', 'axe', state, width, `${v.id}: ${v.nodes.length} nodes`);
            if (!results.violations.length && !results.incomplete.length) item('PASS', 'axe', state, width);
          } catch (error) { item('FAIL', 'axe', state, width, error.message); }
        }
        if (width === 1440) {
          const seen = new Set(); let reviews = 0;
          for (let i = 0; i < 40; i++) {
            await page.keyboard.press('Tab'); const focus = await page.evaluate(inspect, { mode: 'focus' });
            if (!focus || seen.has(focus.key)) continue;
            seen.add(focus.key);
            if (!focus.different) {
              reviews++; item('REVIEW', 'keyboard', state, width, `no visible focus on ${focus.selector}`, [focus.selector]);
            }
          }
          if (!reviews) item('PASS', 'keyboard', state, width);
          const zoom = await page.evaluate(inspect, { mode: 'zoom' });
          const detail = [!zoom.enlarged ? 'text did not enlarge' : '', zoom.overflow ? 'new sideways overflow' : '',
            zoom.selectors.length ? `clipped text: ${zoom.selectors.join(', ')}` : ''];
          item(!zoom.enlarged || zoom.overflow || zoom.selectors.length ? 'REVIEW' : 'PASS', 'zoom', state, width, detail.filter(Boolean).join('; '), zoom.selectors);
        }
        if (!reviewsOnly) {
          item(errors.length ? 'FAIL' : 'PASS', 'console', state, width, errors.slice(0, 5).join('; '));
          item(requests.size ? 'FAIL' : 'PASS', 'requests', state, width, [...requests].join('; '));
        }
      } finally { await context.close(); }
    };
    for (const recipe of recipes) {
      for (const width of widths) await run(recipe, width);
      if (!flags['capture-only']) {
        if (!widths.includes(1440)) await run(recipe, 1440, 'reviews');
        if (recipe.probe) await run(recipe, 1440, 'probe');
        await run(recipe, 375, 'reduced');
      }
    }
    if (!flags['capture-only'] && !recipes.some(r => r.probe)) item('REVIEW', 'feedback', recipes[0].name, 1440, 'no probe named');
  } finally {
    try { if (browser) await browser.close(); }
    finally { if (local) { local.server.closeAllConnections(); await new Promise(r => local.server.close(r)); } }
  }
}
let exit = 0;
try { mkdirSync(out, { recursive: true }); await main(); }
catch (error) { exit = error instanceof NotRun ? 2 : 1; item(exit === 2 ? 'NOT RUN' : 'FAIL', 'ui-check', null, null, error.message); }
const counts = ['FAIL', 'WARN', 'REVIEW'].map(level => items.filter(i => i.level === level).length);
console.log(`ui-check: ${counts[0]} FAIL, ${counts[1]} WARN, ${counts[2]} REVIEW`);
writeFileSync(join(out, 'ui-check.json'), JSON.stringify({ target, widths, states, items, screenshots }, null, 2) + '\n');
process.exitCode = exit || (counts[0] ? 1 : 0);
