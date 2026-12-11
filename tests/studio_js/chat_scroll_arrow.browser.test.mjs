import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
let chromium;
try { chromium = (await import(process.env.ALFRD_PLAYWRIGHT || "playwright"))[process.env.ALFRD_BROWSER || "chromium"]; } catch { /* optional */ }
const web = fileURLToPath(new URL("../../src/alfrd/web/", import.meta.url));

test("scroll arrow geometry across themes, widths and surfaces", { skip: !chromium && "Playwright not available" }, async (t) => {
  const service = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const send = (data, type) => { res.writeHead(200, { "Content-Type": type }); res.end(data); };
    if (url.pathname === "/") return send(`<!doctype html><link rel="stylesheet" href="/css/studio.css"><link rel="stylesheet" href="/css/lazy.css"><link rel="stylesheet" href="/css/themes/${url.searchParams.get("theme")}/theme.css"><link rel="stylesheet" href="/css/chat.css"><body style="display:block;height:auto;margin:0"><main id="home"></main><aside id="dock" hidden></aside></body>`, "text/html");
    const path = resolve(web, url.pathname.slice(1));
    if (!path.startsWith(resolve(web) + sep)) { res.writeHead(404); return res.end(); }
    try { send(await readFile(path), [".js", ".mjs"].includes(extname(path)) ? "text/javascript" : "text/css"); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise((done) => service.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => { service.close(done); service.closeAllConnections(); }));
  const browser = await chromium.launch({ ...(process.env.ALFRD_CHROMIUM_EXECUTABLE ? { executablePath: process.env.ALFRD_CHROMIUM_EXECUTABLE } : {}) });
  t.after(() => browser.close());
  const open = async (theme, width, dock = false, savedInspector = false) => {
    const page = await browser.newPage({ viewport: { width, height: 980 } });
    page.setDefaultTimeout(7000);
    page.on("pageerror", (e) => console.error(e.stack));
    await page.goto(`http://127.0.0.1:${service.address().port}/?theme=${theme}`);
    await page.evaluate(async ({ dock, savedInspector }) => {
      if (savedInspector) localStorage.setItem("alfrd-studio:chat.inspector", "1");
      const { server } = await import("/js/data/server.js");
      const { DEFAULTS } = await import("/js/data/chat.js");
      const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
      const requests = [{ id: "r1", text: "Earlier request", status: "done", created: ago(400), finished: ago(300), usage: { total_cost_usd: .1 } },
        { id: "r2", text: "Redesign the chat", status: "running", created: ago(90), mailbox: { pending_user: 1 }, usage: {} }];
      const tasks = [{ row: "r1.old", request: "r1", kind: "task", owner: "codex", task: { title: "Old result" }, status: "done", logs: [{ unit: "old", status: "done" }] },
        ...["a", "b", "plan"].map((id) => ({ row: `r2.${id}`, request: "r2", kind: id === "plan" ? "plan" : "task", owner: "codex", task: { title: id === "a" ? "Implement chat" : "Verify chat" }, status: "running", logs: [{ unit: id, log: `${id}.log`, status: "running" }] }))];
      const envelope = JSON.stringify({ protocol: "alfrd.orchestration/1", kind: "result", result: { status: "done", summary: "The earlier work is ready.", artifacts: [] } });
      const messages = [{ id: "m1", request: "r1", role: "user", text: "Earlier request", at: ago(400) }, { id: "m2", request: "r1", role: "assistant", agent: "codex", text: envelope, at: ago(300) },
        { id: "m3", request: "r2", role: "user", text: 'Redesign the chat. Preserve this example: {"example": true}', at: ago(90) }];
      const approval = { id: "permission", seq: 1, version: 1, state: "pending", kind: "permission_request", sender: { kind: "agent", agent_id: "codex", task_id: "a" }, recipient: { kind: "user" }, subject: "Publish preview", body: "Publish the reviewed preview.", payload: { action: "publish", description: "Publish preview", target: "preview/chat", action_hash: "sha256:abc", scope: "once" } };
      window.mail = [approval,
        { ...approval, id: "peer", seq: 2, kind: "info", recipient: { kind: "agent", agent_id: "reviewer", task_id: "b" }, subject: "API ready", body: "Use the reply endpoint.", payload: {} },
        { ...approval, id: "orch", seq: 3, kind: "info", recipient: { kind: "orchestrator" }, subject: "Review complete", body: "Ready for summary.", payload: {} }];
      window.fixture = { session: { id: "s", title: "Design chat" }, requests, tasks, messages, settings: DEFAULTS, mailbox_version: 1, check: { at: ago(120), next_at: new Date(Date.now() + 180000).toISOString() },
        graph: { nodes: tasks.map((x) => ({ id: x.row, title: x.task.title, owner: x.owner, request: x.request, status: x.status, kind: x.kind })), edges: [] },
        blockers: [{ id: "d1", task: "r2.a", request: "r2", needs: "user", mailbox_message_id: "permission", question: "Publish preview?", status: "pending" },
          { id: "d2", task: "r2.b", request: "r2", needs: "user", kind: "permission", repeat: 2, reason: "outside the allowed directories", question: "Grant access?", status: "pending",
            options: ["Grant this task access and re-run: /srv/site", "Reassign this task to @codex", "Cancel this task"] }], decisions: [], plan: { runner_alive: true } };
      window.activityCalls = []; window.mutations = []; window.tailVersion = 1; window.offline = false;
      Object.assign(server, { session: { mutations_enabled: true }, request: async (url) => {
        let data;
        if (url.includes("/activity?")) {
          window.activityCalls.push(url); if (window.offline) throw new Error("offline");
          const units = new URL(url, location.origin).searchParams.get("units")?.split(",");
          data = { items: tasks.flatMap((task) => task.logs.filter((l) => units ? units.includes(l.unit) : l.status === "running").map((l) => ({ ...l, row: task.row, request: task.request, owner: task.owner, kind: task.kind, title: task.task.title, seconds: 10,
            display_tail: Array.from({ length: 120 }, (_, i) => `Public output ${window.tailVersion} line ${i}`), tail: ['{"type":"technical"}'] }))) };
        } else if (url.includes("/mailbox/")) data = { messages: window.mail, events: [], next_cursor: "one", has_more: false };
        else if (url.endsWith("/sessions")) data = { sessions: [{ id: "s", title: window.sessionTitle || "Design chat" }] };
        else if (url.endsWith("/settings")) data = DEFAULTS;
        else data = window.fixture;
        return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
      }, mutate: async (url, data) => {
        window.mutations.push({ url, data });
        if (window.replyError) throw new Error(window.replyError);
        if (url.includes("/reply")) {
          const reply = { id: "reply", seq: 4, kind: "reply", reply_to: approval.id, sender: { kind: "user" }, recipient: approval.sender, payload: data };
          approval.state = "resolved"; window.mail.push(reply);
          return { message: reply, resolution: { state: "resolved", version: 2 }, delivery: "recorded" };
        }
        return {};
      } });
      const host = document.getElementById(dock ? "dock" : "home"), mod = await import(dock ? "/js/components/chat_dock.js" : "/js/components/chat_view.js");
      const ctx = { state: { mode: "server", chatSession: "s", selectedProject: "p", selectedTarget: "", liveStatus: { state: "live" } }, activeProject: () => "p", toast() {}, update() { mod.render(host, ctx); }, modal(html, setup) {
        const root = document.createElement('section'); root.id = 'graph-modal';
        root.style.cssText = 'position:fixed;inset:20px;z-index:100;display:flex;flex-direction:column;background:var(--surface-float)';
        root.innerHTML = html; document.body.append(root);
        root.querySelector('[data-close]').onclick = () => root.remove();
        setup(root, () => root.remove());
      } };
      window.refresh = () => ctx.update();
      await mod.render(host, ctx, dock ? { width: Math.min(innerWidth, 500), isOpen: () => true } : undefined);
    }, { dock, savedInspector });
    await page.locator('[data-key="run:r2"] .chat-run-row').first().waitFor();
    return page;
  };
  const measurements = [];
  for (const theme of ["obsidian-orbit", "daylight-orbit"]) for (const width of [1100,390]) for (const dock of [false,true]) await t.test(`${theme} ${width} ${dock ? "dock" : "chat"}`, async () => {
    const page=await open(theme,width,dock); t.after(()=>page.close());
    const id=dock ? "cd" : "chat", arrow=page.locator(".chat-new-activity");
    await page.evaluate(()=>{
      document.getElementById("home").style.height="100vh";
      fixture.messages.push(...Array.from({length:30},(_,i)=>({id:`history-${i}`,role:"user",text:`History ${i}\n`+"Reading the conversation. ".repeat(15)})));
      window.dispatchEvent(new CustomEvent("alfrd-events",{detail:{project:"p",events:[{plan:"chat-s"}]}}));
    });
    await page.locator('[data-key="m:history-29"]').waitFor();
    for (const fraction of [0,.45,.9]) {
      await page.evaluate(({id,fraction})=>{document.activeElement.blur();const log=document.getElementById(`${id}-log`);log.scrollTop=(log.scrollHeight-log.clientHeight)*fraction;log.dispatchEvent(new Event("scroll"));},{id,fraction});
      await arrow.waitFor({state:"visible"});
      const m=await page.evaluate((id)=>{
        const log=document.getElementById(`${id}-log`),button=document.querySelector(".chat-new-activity");
        const rect=(el)=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
        const b=rect(button),l=rect(log),composer=rect(document.querySelector(id==="cd" ? ".chat-dock .chat-composer" : ".chat .chat-composer"));
        const range=document.createRange();range.selectNodeContents(button);
        const i=button.querySelector("svg") ? rect(button.querySelector("svg")) : range.getBoundingClientRect();
        const overlapsText=[...log.querySelectorAll(".chat-text")].some((el)=>{const r=document.createRange();r.selectNodeContents(el);return [...r.getClientRects()].some((r)=>Math.min(r.right,b.right,l.right)>Math.max(r.left,b.x,l.x)&&Math.min(r.bottom,b.bottom,l.bottom)>Math.max(r.top,b.y,l.y));});
        return {button:b,log:l,composer,centerError:Math.abs(b.x+b.width/2-l.x-log.clientLeft-log.clientWidth/2),iconError:{x:Math.abs(i.x+i.width/2-b.x-b.width/2),y:Math.abs(i.y+i.height/2-b.y-b.height/2)},overlapsText};
      },id);
      measurements.push({theme,width,surface:id,fraction,...m});
      if(process.env.ALFRD_SCROLL_SCREENSHOTS && fraction===.45){await mkdir(process.env.ALFRD_SCROLL_SCREENSHOTS,{recursive:true});await page.screenshot({path:`${process.env.ALFRD_SCROLL_SCREENSHOTS}/${process.env.ALFRD_SCROLL_PHASE||"after"}-${theme}-${width}-${id}.png`});}
      if(!process.env.ALFRD_SCROLL_BASELINE){
        assert.ok(m.centerError<=1,`button centered ${JSON.stringify(m)}`);
        assert.ok(m.iconError.x<=1 && m.iconError.y<=1,`icon centered ${JSON.stringify(m)}`);
        assert.equal(m.button.width,m.button.height,"circular button");
        assert.ok(m.button.x>m.log.x && m.button.right<m.log.right,"clear of scrollbar");
        assert.ok(m.button.y>=m.log.bottom,"reserved lane clears transcript");
        assert.ok(m.button.bottom<m.composer.y,"clear of composer");
        assert.equal(m.overlapsText,false,"clear of message text");
      }
    }
    if(!process.env.ALFRD_SCROLL_BASELINE){await arrow.focus();await arrow.press("Enter");await arrow.waitFor({state:"hidden"});assert.ok(await page.locator(`#${id}-log`).evaluate((e)=>e.scrollHeight-e.scrollTop-e.clientHeight<=24));}
  });
  if(process.env.ALFRD_SCROLL_SCREENSHOTS){const {writeFile}=await import("node:fs/promises");await writeFile(`${process.env.ALFRD_SCROLL_SCREENSHOTS}/${process.env.ALFRD_SCROLL_PHASE||"after"}-geometry.json`,JSON.stringify(measurements,null,2));}
});
