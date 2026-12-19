import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
let chromium;
try { ({chromium} = await import(process.env.ALFRD_PLAYWRIGHT || "playwright")); } catch {}
const web = resolve(fileURLToPath(new URL("../../src/alfrd/web/", import.meta.url)));
test("input modal: add, two saves, retry, conflict, discard and mobile", {skip: !chromium && "Playwright unavailable"}, async (t) => {
  const app = await readFile(resolve(web, "js/app.js"), "utf8");
  const modal = app.slice(app.indexOf("function modal(html"), app.indexOf("ctx.modal = modal;"));
  const service = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const send = (body, type = "text/html") => { res.writeHead(200, {"Content-Type":type}); res.end(body); };
    if (url.pathname === "/") return send('<button id="open">Open</button><div id="modal-host" hidden></div>');
    if (url.pathname === "/shell.js") return send(`import {$} from "/js/utils/dom.js"; let clearModalKeys; export ${modal}`, "text/javascript");
    const path = resolve(web, url.pathname.slice(1));
    if (!path.startsWith(web + sep)) { res.writeHead(404); res.end(); return; }
    try { send(await readFile(path), extname(path) === ".js" ? "text/javascript" : "text/css"); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise((done) => service.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => service.close(done)));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(`http://127.0.0.1:${service.address().port}/`);
  await page.evaluate(async () => {
    const {modal} = await import("/shell.js");
    const {server} = await import("/js/data/server.js");
    const {openInputFileEditor} = await import("/js/components/input_file_editor.js");
    let file = {file:"avica.inp", format:"key_value", content:"x = 1", base_hash:"1", exists:true, writable:true, entries:[{key:"x",value:"1"}]};
    server.session = {mutations_enabled:true};
    server.inputFile = async () => structuredClone(file);
    window.saves = [];
    server.saveInputFile = async (_, data) => {
      window.saves.push(data);
      if (window.fail) { const status = window.fail; window.fail = null; throw Object.assign(new Error("Rejected"), {status}); }
      if (data.base_hash !== file.base_hash) throw Object.assign(new Error("Stale"), {status:409});
      for (const change of data.changes) {
        const entry = file.entries.find((e) => e.key === change.key);
        if (entry) entry.value = change.value; else file.entries.push(change);
      }
      file.base_hash = String(Number(file.base_hash) + 1);
      return structuredClone(file);
    };
    window.ctx = {modal, state:{selectedProject:"p"}, toast:()=>{}};
    document.querySelector("#open").onclick = () => openInputFileEditor(window.ctx, "p");
  });
  await page.click("#open");
  await page.fill("#new-key", "unknown.key");
  await page.fill("#new-value", "001");
  await page.click("#input-add");
  await page.click("#input-save");
  await page.fill('[data-row="0"]', "2");
  await page.evaluate(() => { window.fail = 400; });
  await page.click("#input-save");
  assert.equal(await page.locator("#input-save").isEnabled(), true);
  await page.click("#input-save");
  assert.equal(await page.evaluate(() => window.saves.at(-1).base_hash), "2");
  await page.fill('[data-row="0"]', "3");
  await page.evaluate(() => { window.fail = 409; });
  await page.click("#input-save");
  assert.equal(await page.locator("#input-save").isDisabled(), true);
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#modal-host").isVisible(), true);
  page.once("dialog", (dialog) => dialog.accept());
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#modal-host").isHidden(), true);
  assert.equal(await page.locator("#open").evaluate((el) => el === document.activeElement), true);
});
