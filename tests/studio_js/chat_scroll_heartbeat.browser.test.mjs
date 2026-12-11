import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
let chromium;
try { chromium = (await import(process.env.ALFRD_PLAYWRIGHT || "playwright"))[process.env.ALFRD_BROWSER || "chromium"]; } catch { /* optional */ }
const web = fileURLToPath(new URL("../../src/alfrd/web/", import.meta.url));

test("unchanged heartbeats preserve every scroll pane with an idle pointer", { skip: !chromium && "Playwright not available" }, async (t) => {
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
      const fixedNow = Date.now(); Date.now = () => fixedNow;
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
        else if (url.endsWith("/sessions")) data = { sessions: Array.from({ length: 45 }, (_, i) => ({ id: i ? `past-${i}` : "s", title: i ? `Past chat ${i}` : window.sessionTitle || "Design chat", updated: window.sessionRevision || 0 })) };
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
  for (const dock of [false, true]) await t.test(dock ? "dock" : "full chat", async () => {
    const page = await open("obsidian-orbit", 1440, dock); t.after(() => page.close());
    const id = dock ? "cd" : "chat";
    if (!dock) await page.getByRole("button", { name: "Show or hide the inspector", exact: true }).click();
    await page.evaluate(() => {
      fixture.messages.push(...Array.from({ length: 40 }, (_, i) => ({ id: `long-${i}`, request: "r2", role: "user", text: `History ${i} ` + "More text. ".repeat(30) })));
      window.dispatchEvent(new CustomEvent("alfrd-events", { detail: { project: "p", events: [{ plan: "chat-s" }] } })); document.querySelector('[data-key="run:r2"] .chat-output').open = true;
    });
    await page.locator('[data-key="m:long-39"]').waitFor();
    await page.waitForFunction(() => document.querySelector('.chat-output[open] pre').textContent.includes('Public output'));
    await page.waitForTimeout(500);
    // Freeze only the displayed time, keeping real timers/network polling active.
    // No mouse or keyboard actions during these five one-second heartbeats.
    await page.evaluate((id) => {
      document.activeElement.blur();
      const selectors = [`#${id}-log`, '.chat-output[open] .chat-act-tail', '.chat-output[open] .chat-recorded-steps',
        ...(id === "chat" ? ['#chat-list', '#chat-inspector', '#chat-progress'] : ['#cd-progress'])];
      window.probes = selectors.map((selector) => {
        const el = document.querySelector(selector);
        Object.assign(el.style, { height: '110px', maxHeight: '110px', overflow: 'auto', flex: 'none' }); el.scrollTop = 35;
        const records = [], observer = new MutationObserver((ms) => records.push(...ms.map((m) => ({ type: m.type, attr: m.attributeName, target: m.target.nodeName + '.' + (m.target.className || '') }))));
        observer.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
        return { selector, el, top: el.scrollTop, height: el.scrollHeight, first: el.firstChild, records, observer };
      });
    }, id);
    await page.waitForTimeout(150);
    await page.evaluate(() => probes.forEach((p) => { p.records.length = 0; p.height = p.el.scrollHeight; p.top = p.el.scrollTop; }));
    for (let beat = 0; beat < 5; beat++) {
      await page.evaluate(async () => {
        const { chatProjects } = await import('/js/data/chat_projects.js');
        window.sessionRevision = (window.sessionRevision || 0) + 1;
        await chatProjects.load('p', true, true); window.refresh();
        window.dispatchEvent(new CustomEvent('alfrd-events', { detail: { project: 'p', events: [{ plan: 'chat-s' }] } }));
      });
      await page.waitForTimeout(1100);
      const results = await page.evaluate(() => probes.map((p) => ({ selector: p.selector, mutations: p.records, top: p.el.scrollTop, expected: p.top, height: p.el.scrollHeight, expectedHeight: p.height, sameFirst: p.first === p.el.firstChild })));
      console.log(JSON.stringify({ pane: id, beat, results }));
      for (const p of results) {
        assert.deepEqual(p.mutations, [], `${p.selector}: unchanged heartbeat must not mutate DOM`);
        assert.equal(p.top, p.expected, `${p.selector}: offset`);
        assert.equal(p.height, p.expectedHeight, `${p.selector}: geometry`);
        assert.equal(p.sameFirst, true, `${p.selector}: identity`);
      }
    }
    // Time is genuinely changing now. Timers may patch labels/meters, but
    // must retain the scroll containers and the dock's animated status icon.
    await page.evaluate(() => {
      probes.forEach((p) => p.observer.disconnect());
      window.progressIcon = document.querySelector('#cd-progress .spin');
      window.runHeader = document.querySelector('[data-key="run:r2"] .chat-run-head');
      window.headerText = runHeader.textContent;
      Date.now = () => Math.floor(performance.timeOrigin + performance.now());
    });
    for (let beat = 0; beat < 5; beat++) {
      await page.waitForTimeout(1100);
      for (const p of await page.evaluate(() => probes.map((p) => ({ selector: p.selector, top: p.el.scrollTop, expected: p.top })))) {
        assert.equal(p.top, p.expected, `${p.selector}: live clock preserves offset`);
      }
    }
    assert.equal(await page.evaluate(() => runHeader === document.querySelector('[data-key="run:r2"] .chat-run-head') && runHeader.textContent !== headerText), true);
    if (dock) assert.equal(await page.evaluate(() => progressIcon === document.querySelector('#cd-progress .spin')), true);
    if (!dock) {
      const kept = await page.locator('.chat-session[data-sid="past-2"]').elementHandle();
      await page.evaluate(async () => {
        window.sessionTitle = 'Changed title';
        const { chatProjects } = await import('/js/data/chat_projects.js'); await chatProjects.load('p', true, true);
      });
      await page.waitForFunction(() => document.querySelector('.chat-session[data-sid="s"]').textContent.includes('Changed title'));
      assert.equal(await kept.evaluate((el) => el === document.querySelector('.chat-session[data-sid="past-2"]')), true);
      assert.equal(await page.evaluate(() => probes.find((p) => p.selector === '#chat-list').el.scrollTop), 35);
      assert.deepEqual(await page.evaluate(async () => {
        const { paintSessionList } = await import('/js/data/chat_sessions.js');
        const list = document.createElement('ul'); list.style.cssText = 'height:120px;overflow:auto'; document.body.append(list);
        const row = (id) => `<li class="chat-session-item" style="height:40px"><a data-sid="${id}" href="#${id}">${id}</a></li>`;
        const html = Array.from({ length: 20 }, (_, i) => row(`s${i}`)).join('');
        paintSessionList(list, html); list.scrollTop = 245;
        const anchor = list.children[6], top = anchor.getBoundingClientRect().top;
        paintSessionList(list, row('new') + html);
        const result = [list.children[7] === anchor, anchor.getBoundingClientRect().top === top, list.scrollTop === 285];
        list.remove(); return result;
      }), [true, true, true], 'a new history row preserves the visible scroll anchor');
    }
    await page.evaluate(() => probes.forEach((p) => p.observer.disconnect()));
  });
});
