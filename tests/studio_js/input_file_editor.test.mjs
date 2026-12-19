import { test } from "node:test";
import assert from "node:assert/strict";
import { validateChange, acceptSave, needsReload } from "../../src/alfrd/web/js/components/input_file_editor.js";
test("all keys and fresh baselines survive repeated saves", () => {
  const state = {};
  acceptSave(state, {base_hash:"first", content:"", entries:[{key:"unknown.key",value:"001"}]});
  assert.equal(state.values["unknown.key"], "001");
  acceptSave(state, {base_hash:"second", content:"", entries:[{key:"unknown.key",value:"False"}]});
  assert.equal(state.file.base_hash, "second");
  assert.equal(state.values["unknown.key"], "False");
});
test("add validation and retry classification", () => {
  assert.equal(validateChange("new.key", ""), "");
  assert.ok(validateChange("a", "1", ["a"]));
  assert.ok(validateChange("a-b", "1"));
  assert.ok(validateChange("a", "#"));
  assert.equal(needsReload({status:400}), false);
  assert.equal(needsReload({status:403}), false);
  assert.equal(needsReload({status:409}), true);
  assert.equal(needsReload(new Error("network")), true);
});
