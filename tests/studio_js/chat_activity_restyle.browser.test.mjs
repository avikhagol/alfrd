import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
let chromium;
try { ({ chromium } = await import(process.env.ALFRD_PLAYWRIGHT || "playwright")); } catch {}
const web = fileURLToPath(new URL("../../src/alfrd/web/", import.meta.url));

test("activity ledger: themes, responsive rows, images, disclosures and heartbeat stability", {skip: !chromium && "Playwright unavailable"}, async (t) => {
  const service = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const send = (data, type) => { res.writeHead(200, {"Content-Type": `${type}; charset=utf-8`}); res.end(data); };
    if (url.pathname === "/") return send(`<!doctype html><link rel="stylesheet" href="/css/studio.css"><link rel="stylesheet" href="/css/themes/${url.searchParams.get("theme")}/theme.css"><link rel="stylesheet" href="/css/chat.css"><main class="chat" style="display:block;height:100vh;overflow:auto;padding:24px"><div class="chat-request-line" id="activity"></div><div id="transcript" style="height:180px;overflow:auto;display:flex;flex-direction:column"></div></main>`, "text/html");
    if (url.pathname.endsWith("/file")) return send(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"), "image/png");
    const path = resolve(web, url.pathname.slice(1));
    if (!path.startsWith(resolve(web) + sep)) { res.writeHead(404); return res.end(); }
    try { send(await readFile(path), [".js", ".mjs"].includes(extname(path)) ? "text/javascript" : "text/css"); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise((done) => service.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => { service.close(done); service.closeAllConnections(); }));
  const browser = await chromium.launch({executablePath: process.env.ALFRD_CHROMIUM_EXECUTABLE, args: ["--no-sandbox"]});
  t.after(() => browser.close());
  for (const theme of ["obsidian-orbit", "daylight-orbit"]) for (const width of [1100, 390]) await t.test(`${theme} ${width}`, async () => {
    const page = await browser.newPage({viewport: {width, height: 1000}}); t.after(() => page.close());
    await page.goto(`http://127.0.0.1:${service.address().port}/?theme=${theme}`);
    await page.evaluate(async () => {
      const {server} = await import("/js/data/server.js");
      const {mountActivity} = await import("/js/components/chat_activity.js");
      const counts = Object.fromEntries(Object.entries({tool_calls:43, shell:23, file_read:10}).map(([k,value]) => [k,{value,coverage:"complete"}]));
      const log = {unit:"u", log:"u.log", status:"done", display_tail:["Inspect the model constants", "Created a file gas.py", "Edited a file gas.py", "Read a file raw.png", ...Array.from({length:12},(_,i)=>`Validate model ${i}`)]};
      const state = {requests:[{id:"r", status:"done", telemetry:{counts}}], tasks:[{row:"a", request:"r", kind:"task", owner:"codex", task:{title:"Update model constants"}, status:"done", logs:[log]}]};
      server.request = async () => new Response(JSON.stringify({at:"now",items:[{...log,row:"a",request:"r",kind:"task",title:"Update model constants"}],telemetry:{requests:{r:{counts}}}}));
      window.activity = mountActivity(document.querySelector("#activity"), {project:()=>"p",sid:()=>"s",request:()=>"r",state:()=>state,openLog(){}});
      window.activity.kick(); document.querySelector(".chat-details").open = true; document.querySelector(".chat-output").open = true;
    });
    await page.waitForFunction(() => document.querySelectorAll(".chat-recorded-step").length === 16);
    assert.equal(await page.locator("[data-activity-summary]").textContent(), "23 commands · 10 file reads · 10 other tools");
    assert.equal(await page.locator(".chat-recorded-step strong").first().textContent(), "gas.py");
    await page.locator(".chat-recorded-step img").waitFor();
    await page.evaluate(() => {
      document.querySelector(".chat-recorded-step").open = true;
      document.querySelector(".chat-task-context").open = true;
      const pre = document.querySelector(".chat-act-tail"); pre.scrollTop = 30;
      window.saved = {pre, text:pre.firstChild, top:pre.scrollTop, step:document.querySelector(".chat-recorded-step")};
      window.mutations = []; window.observer = new MutationObserver((m) => window.mutations.push(...m));
      window.observer.observe(document.querySelector(".chat-run-rows"),{subtree:true,childList:true,characterData:true});
      for (let i=0;i<3;i++) window.activity.kick();
    });
    assert.deepEqual(await page.evaluate(() => ({same:window.saved.pre.firstChild === window.saved.text, top:window.saved.pre.scrollTop === window.saved.top, open:window.saved.step.open, context:document.querySelector(".chat-task-context").open, mutations:window.mutations.length})), {same:true,top:true,open:true,context:true,mutations:0});
    await page.locator("[data-activity-summary]").click();
    await page.evaluate(() => { for(let i=0;i<3;i++) window.activity.kick(); });
    assert.equal(await page.locator(".chat-details").evaluate((e)=>e.open), false);
    await page.locator("[data-activity-summary]").press("Enter");
    assert.equal(await page.locator(".chat-recorded-step").first().evaluate((e)=>e.open), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.evaluate(() => { document.querySelector(".chat-task-context").open = false; document.querySelector(".chat-recorded-step").open = false; document.activeElement.blur(); });
    if (process.env.ALFRD_ACTIVITY_SCREENSHOTS) {
      await mkdir(process.env.ALFRD_ACTIVITY_SCREENSHOTS,{recursive:true});
      await page.screenshot({path:`${process.env.ALFRD_ACTIVITY_SCREENSHOTS}/${theme}-${width}.png`,fullPage:true});
    }
    await page.evaluate(async () => {
      const {mountTranscript} = await import("/js/components/transcript.js");
      const box = document.querySelector("#transcript");
      window.threadState = {messages:Array.from({length:20},(_,i)=>({id:`m${i}`,role:"user",text:`Message ${i} with enough text for a conversation row`,at:"2026-11-24T00:00:00Z"}))};
      window.thread = mountTranscript(box,{project:()=>"p",sid:()=>"s"});
      window.thread.update(window.threadState); box.scrollTop = 0; box.dispatchEvent(new Event("scroll"));
    });
    const jump = page.locator(".chat-new-activity");
    assert.equal(await jump.isVisible(), true, "scrolling away exposes the jump arrow without waiting for new messages");
    assert.equal(await jump.textContent(), "↓");
    await page.evaluate(() => {
      const box = document.querySelector("#transcript"), descriptor = Object.getOwnPropertyDescriptor(Element.prototype,"scrollTop");
      window.scrollWrites = 0;
      Object.defineProperty(box,"scrollTop",{get(){return descriptor.get.call(this);},set(value){window.scrollWrites++;descriptor.set.call(this,value);}});
      window.thread.update(window.threadState);
    });
    assert.equal(await page.evaluate(() => window.scrollWrites), 0, "unchanged transcript doesn't reset scrollTop");
    await jump.click(); assert.equal(await jump.isVisible(), false);
    await page.evaluate(() => { window.activity.stop(); window.thread.stop(); });
  });
});
