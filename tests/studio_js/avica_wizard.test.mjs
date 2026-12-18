import test from "node:test";
import assert from "node:assert/strict";
import { groups, validate } from "../../src/alfrd/web/js/components/avica_wizard.js";

test("wizard covers twelve fields in three groups", () => {
  const keys = groups.flatMap((g) => g[1]);
  assert.equal(keys.length, 12);
  assert.equal(new Set(keys).size, 12);
});
test("validation rejects injection and invalid resources while allowing zero thresholds", () => {
  assert.ok(validate({required: true}, ""));
  assert.ok(validate({}, "path#comment"));
  for (const value of [-1, 0, 1.5, Infinity, "oops"]) {
    assert.ok(validate({key: "rpicard.mpi_cores", type: "number", min: 1}, value));
  }
  assert.equal(validate({key: "size_limit", type: "number", min: 0}, 0), "");
  assert.equal(validate({type: "path"}, "/data/my fits"), "");
});

import { readFileSync } from "node:fs";
test("toolbar button is gated on avica template, edit availability and not-editing", () => {
  const src = readFileSync(new URL("../../src/alfrd/web/js/components/canvas.js", import.meta.url), "utf8");
  const line = src.split("\n").find((l) => l.includes("data-avica-wizard") && l.includes("<button"));
  assert.ok(line.includes("ctx.state.workflow.template === \"avica\"") && line.includes("editBtn &&"));
  assert.match(src, /const editBtn = wfe\?\.editing\(project\) \? "" : canEditWf\(ctx, project\)/);
});
