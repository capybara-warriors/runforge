import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultUnits, fmtLength, toMm, unitsOf } from "../../web/js/core/units.js";

test("units: inches for US English, mm otherwise, and the setup's own choice wins", () => {
  assert.equal(defaultUnits("en-US"), "in");
  assert.equal(defaultUnits("en-GB"), "mm");
  assert.equal(defaultUnits("de-DE"), "mm");
  assert.equal(unitsOf({ units: "mm" }), "mm");
  assert.equal(unitsOf({ units: "in" }), "in");
});

test("units: lengths as text, and what a person typed back into mm", () => {
  assert.equal(fmtLength(500, "mm"), "500 mm");
  assert.equal(fmtLength(508, "in"), "20 in");
  assert.equal(fmtLength(500, "in"), "19.7 in");
  assert.equal(toMm("500", "mm"), 500);
  assert.ok(Math.abs(toMm("19.5", "in") - 495.3) < 1e-9);
  assert.ok(Math.abs(toMm("19 1/2", "in") - 495.3) < 1e-9);
  assert.ok(Math.abs(toMm("3/4", "in") - 19.05) < 1e-9);
  assert.ok(Number.isNaN(toMm("abc", "in")));
});
