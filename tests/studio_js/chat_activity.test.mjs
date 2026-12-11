import test from "node:test";
import assert from "node:assert/strict";

// Only the DOM surface used by mountActivity; run the actual installed click handler.
class El {
  constructor() { this.dataset = {}; this.children = []; this.selectors = new Map(); this.textContent = ""; this.scrollTop = 0; }
  querySelector(selector) {
    if (!this.selectors.has(selector)) this.selectors.set(selector, new El());
    return this.selectors.get(selector);
  }
  append(el) { this.children.push(el); }
  insertBefore(el, before) { const old = this.children.indexOf(el); if (old >= 0) this.children.splice(old, 1); const i = this.children.indexOf(before); this.children.splice(i < 0 ? this.children.length : i, 0, el); }
  remove() {}
  addEventListener() {}
  setAttribute() {}
  closest() { return null; }
  contains() { return false; }
  get isConnected() { return true; }
}
globalThis.document = { hidden: false, activeElement: null, createElement: () => new El(), addEventListener() {}, removeEventListener() {} };
globalThis.window = { getSelection: () => "" };
const { mountActivity, activitySummary, recordedStep } = await import("../../src/alfrd/web/js/components/chat_activity.js");

function fixture(tasks) {
  let state = { requests: [{ id: "r", status: "done" }], tasks };
  const box = new El(), calls = [];
  const api = mountActivity(box, { project: () => "p", sid: () => "s", request: () => "r", state: () => state,
    agentName: (name) => name, openLog: (...args) => calls.push(args) });
  api.kick();
  return { api, calls, box, setState(next) { state = next; },
    click(index) { box.querySelector(".chat-details").querySelector(".chat-run-rows").children[index].querySelector("[data-log]").onclick(); } };
}
const task = (row, units, request = "r") => ({ row, request, status: "done", owner: "codex",
  logs: units.map((unit, i) => ({ unit, log: `${unit}-${i + 1}.log`, status: "done" })) });

test("unchanged empty output does not rewrite the scroll pane on activity refresh", () => {
  const t = task("a", ["empty"]);
  const f = fixture([t]);
  t.logs[0].display_tail = [];
  try {
    const row = f.box.querySelector(".chat-details").querySelector(".chat-run-rows").children[0];
    const pre = row.querySelector(".chat-act-tail"), jump = row.querySelector("[data-jump]");
    assert.equal(pre.textContent, "No recorded output yet");
    let text = pre.textContent, top = 17, textWrites = 0, scrollWrites = 0;
    Object.defineProperties(pre, {
      textContent: { get: () => text, set: (value) => { text = value; textWrites++; } },
      scrollTop: { get: () => top, set: (value) => { top = value; scrollWrites++; } },
    });
    for (let cycle = 0; cycle < 3; cycle++) f.api.kick();
    assert.equal(textWrites, 0, "identical polls must retain the text node");
    assert.equal(scrollWrites, 0, "identical polls must not reset scrolling");
    assert.equal(top, 17);
    // A focused pane must not advertise new output for the same empty tail either.
    row.contains = () => true; jump.hidden = true; f.api.kick();
    assert.equal(jump.hidden, true);
    row.contains = () => false;
    t.logs[0].display_tail = ["New output"]; f.api.kick();
    assert.equal(text, "New output"); assert.equal(textWrites, 1);
    f.api.kick(); assert.equal(textWrites, 1);
    t.logs[0].display_tail = [""]; f.api.kick();
    assert.equal(text, "No recorded output yet"); assert.equal(textWrites, 2);
    f.api.kick(); assert.equal(textWrites, 2);
    assert.equal(row.querySelector(".chat-act-tail"), pre);
  } finally { f.api.stop(); }
});

test("Open log marks only the newest retry of the same task as latest", () => {
  const f = fixture([task("a", ["a1", "a2"]), task("b", ["b1", "b2", "b3"])]);
  try {
    f.click(0); f.click(1); f.click(2); f.click(4);
    assert.deepEqual(f.calls, [
      ["a1-1.log", { unit: "a1", attempt: 1, latest: false }],
      ["a2-2.log", { unit: "a2", attempt: 2, latest: true }],
      ["b1-1.log", { unit: "b1", attempt: 1, latest: false }],
      ["b3-3.log", { unit: "b3", attempt: 3, latest: true }],
    ]);
  } finally { f.api.stop(); }
});

test("Open log recalculates latest at click time and scopes retries to the request", () => {
  const f = fixture([task("a", ["a1"])]);
  try {
    f.click(0);
    assert.equal(f.calls.at(-1)[1].latest, true);
    // State can refresh after the button was drawn; do not use its captured rows.
    f.setState({ tasks: [task("a", ["a1", "a2"]), task("a", ["old1", "old2", "old3"], "other")] });
    f.click(0);
    assert.deepEqual(f.calls.at(-1), ["a1-1.log", { unit: "a1", attempt: 1, latest: false }]);
    f.api.kick(); f.click(1);
    assert.deepEqual(f.calls.at(-1), ["a2-2.log", { unit: "a2", attempt: 2, latest: true }]);
  } finally { f.api.stop(); }
});

test("a higher attempt on another task does not make a single attempt historical", () => {
  const f = fixture([task("a", ["a1"]), task("b", ["b1", "b2", "b3"])]);
  try {
    f.click(0);
    assert.deepEqual(f.calls, [["a1-1.log", { unit: "a1", attempt: 1, latest: true }]]);
  } finally { f.api.stop(); }
});


test("M7 run line shows M5 steps alongside the inspector button and preserves controls on unchanged polls", () => {
  const f = fixture([]), step = { request_id: "r", kind: "execute", task_row: "a", status: "waiting", attempt: 1, waiting_on: ["m1"] };
  try {
    f.setState({ requests: [{ id: "r", status: "running", steps: [step] }], tasks: [] }); f.api.kick();
    const steps = f.box.querySelector("[data-current-steps]");
    assert.match(steps.innerHTML, /Execute a · waiting/); assert.match(steps.innerHTML, /data-mail-jump="m1"/);
    const html = steps.innerHTML; f.api.kick(); assert.equal(steps.innerHTML, html);
    assert.equal(typeof f.box.querySelector(".chat-run-head").onclick, "function");
    f.setState({ requests: [{ id: "r", status: "done", steps: [step] }], tasks: [] }); f.api.kick();
    assert.equal(steps.innerHTML, "", "completed request does not advertise an old current step");
    f.setState({ requests: [{ id: "r", status: "running" }], tasks: [] }); f.api.kick();
    assert.equal(steps.innerHTML, "", "legacy requests have no invented current step");
  } finally { f.api.stop(); }
});


test("U5 run line uses request totals; Usage refresh retains its controls and disclosure", () => {
  const f = fixture([task("a", ["a1", "a2"])]);
  const counts = { tool_calls: {value: 12, coverage: "complete"}, web_search: {value: 3, coverage: "complete"}, file_edit: {value: 5, coverage: "complete"} };
  try {
    f.setState({ requests: [{ id: "r", status: "running", telemetry: {attempts: 2, counts} }], tasks: [task("a", ["a1", "a2"])] });
    const usage = f.box.querySelector("[data-usage]"); usage.open = true;
    f.api.kick();
    assert.match(f.box.querySelector(".chat-run-head").textContent, /12 tool calls · 3 web searches · 5 edits/);
    assert.doesNotMatch(f.box.querySelector(".chat-run-head").textContent, /tokens/i);
    const host = f.box.querySelector("[data-usage-counts]"), refresh = f.box.querySelector("[data-usage-refresh]");
    assert.match(host.innerHTML, /0\/2 known attempts loaded; 2 attempts in request total/);
    assert.match(host.innerHTML, /Request total/);
    assert.equal(typeof refresh.onclick, "function");
    const html = host.innerHTML; refresh.onclick(); f.api.kick();
    assert.equal(host.innerHTML, html); assert.equal(usage.open, true);
    assert.equal(f.box.querySelector("[data-usage-refresh]"), refresh);
    f.setState({ requests: [{ id: "r", status: "done" }], tasks: [] }); f.api.kick();
    assert.doesNotMatch(f.box.querySelector(".chat-run-head").textContent, /tool calls/);
  } finally { f.api.stop(); }
});


test("U5 cost-cap and task warnings remain outside closed Usage and Details", () => {
  const f = fixture([]);
  try {
    f.setState({requests: [{id: "r", status: "running", usage: {total_cost_usd: 9}, bounds: {max_cost_usd: 10}}], tasks: [{request: "r", cost_warning: {bound: 1}}]}); f.api.kick();
    assert.match(f.box.querySelector("[data-run-warning]").textContent, /Approaching cost cap:.*1 task over cost warning/);
    f.setState({requests: [{id: "r", status: "done", usage: {total_cost_usd: 10}, bounds: {max_cost_usd: 10}}], tasks: []}); f.api.kick();
    assert.match(f.box.querySelector("[data-run-warning]").textContent, /Cost cap reached/);
  } finally {f.api.stop();}
});


test("activity ledger keeps disclosures and step nodes through unchanged and changed polls", () => {
  const t = task("a", ["a1"]); t.logs[0].display_tail = ["Created a file gas.py", "Read a file raw.png"];
  const f = fixture([t]);
  try {
    const run = f.box.querySelector(".chat-details"), row = run.querySelector(".chat-run-rows").children[0];
    const output = row.querySelector(".chat-output"), steps = row.querySelector(".chat-recorded-steps");
    run.open = false; output.open = true; steps.children[0].open = true;
    const first = steps.children[0];
    for (let i = 0; i < 3; i++) f.api.kick();
    assert.equal(run.open, false); assert.equal(output.open, true);
    assert.equal(steps.children[0], first); assert.equal(first.open, true);
    assert.equal(steps.children.length, 2);
    t.logs[0].display_tail.push("Validate results"); f.api.kick();
    assert.equal(steps.children[0], first); assert.equal(first.open, true);
    assert.equal(steps.children.length, 3); assert.equal(run.open, false);
    t.logs[0].display_tail.splice(1, 0, "New intermediate step"); f.api.kick();
    assert.match(steps.children[1].innerHTML, /New intermediate step/);
    assert.equal(steps.children[0], first); assert.equal(first.open, true);
    assert.match(steps.children[2].innerHTML, /<img /);
  } finally { f.api.stop(); }
});

test("activity counts preserve coverage and do not invent other-tool totals", () => {
  const count = (value, coverage = "complete") => ({value, coverage});
  assert.equal(activitySummary({counts: {tool_calls: count(43), shell: count(23), file_read: count(10)}}), "23 commands · 10 file reads · 10 other tools");
  assert.match(activitySummary({counts: {tool_calls: count(43, "partial"), shell: count(23), file_read: count(10)}}), /At least 43 total tools/);
  assert.equal(activitySummary(), "Not reported commands · Not reported file reads · Not reported total tools");
  assert.doesNotMatch(activitySummary({counts: {tool_calls: count(2), shell: count(3), file_read: count(1)}}), /other tools/);
});

test("recorded file labels escape markup and image previews stay project-local", () => {
  assert.equal(recordedStep("Created a file gas.py", "p").html, "Created a file <strong>gas.py</strong>");
  assert.match(recordedStep("Read a file plots/raw.png", "p").image, /path=plots%2Fraw.png&raw=1/);
  for (const path of ["https://example.com/x.png", "../x.png", "/tmp/x.png", "x.svg"]) assert.equal(recordedStep(`Read a file ${path}`, "p").image, "");
  assert.doesNotMatch(recordedStep('Edited a file <script>x</script>', "p").html, /<script>/);
});
