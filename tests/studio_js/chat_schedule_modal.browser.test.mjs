import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
let chromium;
try { ({ chromium } = await import(process.env.ALFRD_PLAYWRIGHT || "playwright")); } catch { /* optional dependency */ }
const web = fileURLToPath(new URL("../../src/alfrd/web/", import.meta.url));
const baseline = !!process.env.ALFRD_SCHEDULE_BASELINE;

test("schedule picker fits themes and viewports, retains time and supports keyboard recovery", { skip: !chromium && "Playwright unavailable" }, async (t) => {
  const service = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/") return res.end('<!doctype html><link rel="stylesheet" href="/css/studio.css"><link rel="stylesheet" href="/css/chat.css"><link id="theme" rel="stylesheet"><main class="chat"><form class="chat-composer"><button id="toggle" type="button">Schedule</button><div id="schedule" class="chat-schedule"></div></form></main>');
    const path = resolve(web, url.pathname.slice(1));
    if (!path.startsWith(resolve(web) + sep)) { res.writeHead(404); return res.end(); }
    try {
      res.setHeader("Content-Type", extname(path) === ".js" ? "text/javascript" : "text/css");
      res.end(baseline && ["/js/components/chat_schedule.js", "/css/chat-composer.css"].includes(url.pathname)
        ? execFileSync("rtk", ["proxy", "git", "show", `HEAD:src/alfrd/web${url.pathname}`]) : await readFile(path));
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((done) => service.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => { service.closeAllConnections(); service.close(done); }));
  const browser = await chromium.launch({ ...(process.env.ALFRD_CHROMIUM_EXECUTABLE ? { executablePath: process.env.ALFRD_CHROMIUM_EXECUTABLE } : {}), args: ["--no-sandbox"] });
  t.after(() => browser.close());
  for (const theme of ["obsidian-orbit", "daylight-orbit"]) for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 800 }, timezoneId: "Asia/Kolkata" });
    await page.goto(`http://127.0.0.1:${service.address().port}/`);
    await page.locator("#theme").evaluate((el, theme) => new Promise((done) => { el.onload = done; el.href = `/css/themes/${theme}/theme.css`; }), theme);
    await page.evaluate(async () => {
      const { mountChatSchedule } = await import("/js/components/chat_schedule.js");
      window.state = { schedule: null, schedules: [], schedule_service: { available: true } };
      window.calls = []; window.listener = null;
      window.controller = {
        now: () => Date.now(), read: () => state, refresh: async () => state,
        subscribe(fn) { listener = fn; fn(state); return () => {}; },
        async mutate(action, payload, item, batchId) {
          calls.push({ action, payload, batchId });
          state.schedule = { id: "sch_one", status: "scheduled", items: [], ...payload };
          state.schedules = [state.schedule]; listener(state);
        },
      };
      mountChatSchedule(document.querySelector("#schedule"), controller, { toggle: document.querySelector("#toggle") });
    });
    const dialog = page.locator("dialog");
    await page.locator("#toggle").click();
    await dialog.locator("[name=time]").fill("2099-01-01T12:00");
    await dialog.locator("[name=zone]").fill("Asia/Kolkata");
    await page.screenshot({ path: `/tmp/schedule-${baseline ? "before" : "after"}-${theme}-${width}.png` });
    const geometry = await dialog.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, overflow: el.scrollWidth > el.clientWidth,
        controls: [...el.querySelectorAll("input,select,button")].map((c) => { const b = c.getBoundingClientRect(); return { left: b.left >= r.left, right: b.right <= r.right, height: b.height, background: getComputedStyle(c).backgroundColor }; }) };
    });
    if (baseline) { console.log(JSON.stringify({ theme, width, ...geometry })); await page.close(); continue; }
    assert.ok(geometry.x >= 0 && geometry.y >= 0 && geometry.x + geometry.width <= width);
    assert.ok(geometry.y + geometry.height <= (width === 390 ? 844 : 800));
    assert.equal(geometry.overflow, false);
    assert.ok(geometry.controls.every((c) => c.left && c.right && c.height >= 44));
    await dialog.locator("[data-save-time]").click();
    await page.waitForFunction(() => !document.querySelector("dialog").open);
    assert.deepEqual(await page.evaluate(() => calls[0].payload), { run_at: "2099-01-01T06:30:00.000Z", timezone: "Asia/Kolkata" });
    await page.locator("[data-time]").click();
    assert.equal(await dialog.locator("[name=time]").inputValue(), "2099-01-01T12:00");
    assert.equal(await dialog.locator("[name=time]").evaluate((el) => el === document.activeElement), true);
    // Native dialog traps keyboard focus; backdrop clicks preserve unsaved input.
    await page.mouse.click(2, 2);
    assert.equal(await dialog.evaluate((el) => el.open), true);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await dialog.evaluate((el) => el.contains(document.activeElement)), true);
    await dialog.locator("[name=time]").fill("2099-01-02T12:00");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("dialog").open);
    assert.equal(await page.locator("[data-time]").evaluate((el) => el === document.activeElement), true);
    assert.equal(await page.evaluate(() => calls.length), 1);
    await page.locator("[data-time]").click();
    assert.equal(await dialog.locator("[name=time]").inputValue(), "2099-01-01T12:00");
    await dialog.locator("[name=zone]").fill("invalid/zone");
    assert.equal(await dialog.locator("[data-resolved]").textContent(), "");
    await dialog.locator("[data-save-time]").click();
    assert.ok(await dialog.locator("[data-picker-error]").textContent());
    await dialog.locator("[data-close]").click();
    await page.locator("[data-time]").click();
    assert.equal(await dialog.locator("[data-picker-error]").textContent(), "");
    await dialog.locator("[data-close]").click();
    await page.evaluate(() => { Object.assign(state.schedule, { run_at: "2026-10-25T01:30:00.000Z", timezone: "Europe/Athens" }); listener(state); });
    await page.locator("[data-time]").click();
    assert.equal(await dialog.locator("[name=time]").inputValue(), "2026-10-25T03:30");
    assert.equal(await dialog.locator("[name=offset]").inputValue(), "1", "retain the second DST fold occurrence");
    await dialog.locator("[data-save-time]").click();
    await page.waitForFunction(() => !document.querySelector("dialog").open);
    assert.deepEqual(await page.evaluate(() => calls[1]), { action: "time", payload: { run_at: "2026-10-25T01:30:00.000Z", timezone: "Europe/Athens" }, batchId: "sch_one" });
    await page.locator("[data-time]").click();
    // A keyboard-sized viewport and long validation message must scroll vertically only.
    await page.setViewportSize({ width, height: 320 });
    await dialog.locator("[data-picker-error]").evaluate((el) => { el.textContent = "long-error-".repeat(100); });
    await dialog.locator("[data-save-time]").scrollIntoViewIfNeeded();
    assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight), true);
    await dialog.locator("[data-close]").click();
    await page.close();
  }
});
