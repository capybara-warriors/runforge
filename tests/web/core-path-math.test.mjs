// The JS path maths and code generation against the Python app's own output on the same
// paths (tests/web/make_fixtures.py makes the fixtures from the real Python functions).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  INTERNAL_NAMES,
  arcCode,
  gearsOk,
  mergeMotors,
  namesFromConfig,
  ratio,
  simulate,
  stepsCode,
} from "../../web/js/core/codegen.js";
import {
  STRAIGHT_MM,
  arcLeg,
  bend,
  face,
  normalize,
  pyFormat0,
  pyRound,
  straightLeg,
} from "../../web/js/core/path_math.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8"));
const PM = fixture("path_math.json");
const CG = fixture("codegen.json");

function close(actual, expected, what) {
  assert.equal(actual.length, expected.length, `${what}: length`);
  for (let i = 0; i < expected.length; i++) {
    if (Array.isArray(expected[i])) close(actual[i], expected[i], `${what}[${i}]`);
    else assert.ok(Math.abs(actual[i] - expected[i]) <= 1e-6, `${what}[${i}]: ${actual[i]} vs ${expected[i]}`);
  }
}

// ---------------------------------------------------------------- ported Python tests

test("normalize (tests/test_path_math.py)", () => {
  assert.equal(normalize(270), -90);
  assert.equal(normalize(-190), 170);
});

test("a straight jog has no bend (tests/test_path_math.py)", () => {
  assert.ok(bend([[0, 0], [100, 0], [200, 0]], [0, 0], [200, 0]) < 1);
});

test("STRAIGHT_MM is the Python value", () => assert.equal(STRAIGHT_MM, 30));

// ---------------------------------------------------------------- rounding like Python

test("pyRound rounds halves to even, like Python's round()", () => {
  const cases = [[0.5, 0], [1.5, 2], [2.5, 2], [3.5, 4], [-0.5, 0], [-1.5, -2], [-2.5, -2], [2.4999, 2], [2.5001, 3], [-0.4, 0]];
  for (const [x, want] of cases) assert.equal(pyRound(x), want, `round(${x})`);
  assert.ok(Object.is(pyRound(-0.4), 0), "no -0");
});

test('pyFormat0 matches "{:.0f}".format()', () => {
  assert.equal(pyFormat0(2.5), "2");
  assert.equal(pyFormat0(-2.5), "-2");
  assert.equal(pyFormat0(-0.3), "-0");
  assert.equal(pyFormat0(0.3), "0");
  assert.equal(pyFormat0(99.5), "100");
});

// ---------------------------------------------------------------- path_math fixtures

test("normalize matches Python", () => {
  for (const [a, want] of PM.normalize) assert.equal(normalize(a), want);
});

test("bend matches Python", () => {
  for (const [pts, start, end, want] of PM.bend) assert.ok(Math.abs(bend(pts, start, end) - want) < 1e-9);
});

for (const [name, fn] of [["straightLeg", straightLeg], ["arcLeg", arcLeg]]) {
  const key = name === "straightLeg" ? "straight_leg" : "arc_leg";
  test(`${name} matches Python on ${PM[key].length} legs`, () => {
    for (const [pose, spot, reverse, lines, end] of PM[key]) {
      const [gotLines, gotEnd] = fn(pose, spot, reverse);
      assert.deepEqual(gotLines, lines, `${name}(${pose}, ${spot}, ${reverse})`);
      close(gotEnd, end, `${name} end`);
    }
  });
}

test(`face matches Python on ${PM.face.length} cases`, () => {
  for (const [pose, heading, lines, end] of PM.face) {
    const [gotLines, gotEnd] = face(pose, heading);
    assert.deepEqual(gotLines, lines, `face(${pose}, ${heading})`);
    close(gotEnd, end, "face end");
  }
});

// ---------------------------------------------------------------- codegen fixtures

test(`mergeMotors, stepsCode and arcCode match Python on ${CG.cases.length} paths`, () => {
  for (const c of CG.cases) {
    const merged = mergeMotors(c.moves);
    assert.deepEqual(merged, c.merged ?? c.moves, `${c.name}: merged`);
    assert.deepEqual(stepsCode(c.moves), c.steps, `${c.name}: steps`);
    assert.deepEqual(arcCode(merged, c.pose), c.arc, `${c.name}: arc`);
    assert.deepEqual(stepsCode(c.moves, INTERNAL_NAMES), c.steps);
  }
});

test("simulate matches Python", () => {
  let n = 0;
  for (const c of CG.cases) {
    for (const kind of ["steps", "arc"]) {
      const want = c["sim_" + kind];
      if (!want) continue;
      const got = simulate(c[kind]);
      close(got.path, want.path, `${c.name} ${kind} path`);
      assert.ok(Math.abs(got.heading - want.heading) < 1e-6);
      assert.equal(got.lineEnds.length, c[kind].length);
      n++;
    }
  }
  assert.ok(n >= 40, `only ${n} simulated`);
});

test("simulate: lineEnds carry the pose past comments and motor lines", () => {
  const lines = ["# start", "robot.straight(100)", "right_arm.run_angle(200, 90)", "robot.turn(90, absolute=True)", "robot.straight(50)"];
  const { lineEnds, path } = simulate(lines);
  close(lineEnds[0], [0, 0, 0], "comment");
  close(lineEnds[1], [100, 0, 0], "straight");
  close(lineEnds[2], [100, 0, 0], "motor");
  close(lineEnds[3], [100, 0, 90], "turn");
  close(lineEnds[4], [100, 50, 90], "second straight");
  assert.equal(path.length, 3);
});

test("simulate copes with a renamed robot", () => {
  const plain = simulate(["robot.straight(100)", "robot.arc(radius=200, angle=90)"]);
  const dotted = simulate(["bot.robot.straight(100)", "bot.robot.arc(radius=200, angle=90)"], { robot: "bot.robot" });
  close(dotted.path, plain.path, "renamed");
  // ...and a renamed robot's lines are not mistaken for "robot." ones
  assert.equal(simulate(["bot.robot.straight(100)"]).path.length, 1);
});

test("renamed code is the same code with other names", () => {
  const names = namesFromConfig({ names: { robot: "bot.drive", left: "bot.left", right: "bot.right", gears: "bot.gears" } });
  assert.deepEqual(names, { robot: "bot.drive", C: "bot.right", D: "bot.left", gears: "bot.gears" });
  for (const c of CG.cases.slice(0, 40)) {
    const rename = (line) =>
      line
        .replace(/^robot\./, "bot.drive.")
        .replace(/^right_arm\./, "bot.right.")
        .replace(/^left_arm\./, "bot.left.")
        .replace(/^set_gears\(/, "bot.gears(");
    assert.deepEqual(stepsCode(c.moves, names), c.steps.map(rename), c.name);
    assert.deepEqual(arcCode(mergeMotors(c.moves), c.pose, names), c.arc.map(rename), c.name);
  }
});

test("gear helpers", () => {
  assert.ok(gearsOk([12, 36]));
  assert.ok(gearsOk([[12, 28], [12, 20]]));
  for (const bad of [[12], [12, 0], [12, 3.5], [], [[12, 36], [1]], "12,36", null, [true, 2]]) assert.ok(!gearsOk(bad), JSON.stringify(bad));
  assert.equal(ratio(null), 1);
  assert.equal(ratio({ gears: [12, 36] }), 3);
  assert.ok(Math.abs(ratio({ gears: [[12, 28], [12, 20]] }) - (28 / 12) * (20 / 12)) < 1e-12);
});

test("hypot matches Python's math.hypot where Math.hypot does not", async () => {
  const { hypot } = await import("../../web/js/core/path_math.js");
  // Python: math.hypot(10.499936030406799, -0.03665183985984919) == 10.5, so round() gives 10;
  // V8's Math.hypot says 10.500000000000002, which would round to 11.
  assert.equal(hypot(10.499936030406799, -0.03665183985984919), 10.5);
  assert.equal(hypot(3, 4), 5);
  assert.equal(hypot(0, 0), 0);
  assert.equal(hypot(-7, 0), 7);
});
