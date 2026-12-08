// The setup object: defaults, the mistakes a team can make, saving, files, calibration.
// Ports the relevant parts of tests/test_config.py.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PROGRAM_KEY,
  PROGRESS_KEY,
  GEAR_SIZES,
  clearProgress,
  exportFileName,
  gearsFromPairs,
  loadProgress,
  pairsFromGears,
  ratioWords,
  robotName,
  saveProgress,
  summary,
  ConfigError,
  DEFAULTS,
  SETUP_KEY,
  calibratedAxle,
  calibratedWheel,
  defaults,
  exportText,
  importText,
  load,
  loadProgram,
  normalize,
  save,
  saveProgram,
  sizeText,
  validate,
} from "../../web/js/core/config.js";

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

const withChange = (fn) => {
  const cfg = defaults();
  fn(cfg);
  return cfg;
};

test("the defaults are valid and match the Python app's", () => {
  assert.deepEqual(validate(defaults()), { ok: true, errors: [] });
  const d = defaults();
  assert.deepEqual(d.drive.left, { port: "A", direction: "counterclockwise" });
  assert.deepEqual(d.names, { robot: "robot", left: "left_arm", right: "right_arm", gears: "set_gears" });
  assert.equal(d.arcs, false);
  assert.ok(Object.isFrozen(DEFAULTS) && Object.isFrozen(DEFAULTS.drive.left));
  d.drive.left.port = "F"; // a fresh copy each time
  assert.equal(defaults().drive.left.port, "A");
});

test("no attachment motors is a valid setup", () => {
  const cfg = withChange((c) => (c.attachments = { left: null, right: null }));
  assert.ok(validate(cfg).ok);
});

const MISTAKES = [
  ["a port that isn't A-F", (c) => (c.drive.left.port = "G"), /port letter A to F/],
  ["a bad direction", (c) => (c.drive.right.direction = "sideways"), /clockwise/],
  ["a zero wheel", (c) => (c.drive.wheelDiameter = 0), /size in mm/],
  ["a huge axle", (c) => (c.drive.axleTrack = 5000), /size in mm/],
  ["two motors on one port", (c) => (c.attachments.left.port = "A"), /both on port A/],
  ["two attachments on one port", (c) => (c.attachments.left.port = "C"), /both on port C/],
  ["a name that isn't a Python name", (c) => (c.names.left = "left arm"), /Python name/],
  ["a dotted name too deep", (c) => (c.names.left = "a.b.c"), /Python name/],
  ["a keyword", (c) => (c.names.left = "class"), /Python keeps that word/],
  ["a keyword after the dot", (c) => (c.names.robot = "bot.import"), /Python keeps that word/],
  ["the same name twice", (c) => (c.names.left = c.names.right = "x"), /four different names/],
  ["robot named like an arm", (c) => (c.names.robot = "left_arm"), /four different names/],
  ["a saved attachment without gears", (c) => (c.savedAttachments = [{ name: "arm", gears: [12] }]), /saved attachment/],
];

for (const [what, change, message] of MISTAKES) {
  test(`a mistake says what to fix: ${what}`, () => {
    const { ok, errors } = validate(withChange(change));
    assert.equal(ok, false);
    assert.ok(errors.some((e) => message.test(e)), errors.join(" | "));
  });
}

test("dotted names are fine (tests/test_config.py: CAPY)", () => {
  const cfg = withChange((c) => {
    c.names = { robot: "bot.robot", left: "bot.front_left_attach", right: "bot.front_right_attach", gears: "bot.set_attach_gears" };
    c.drive.left.port = "F";
    c.drive.wheelDiameter = 55.3;
    c.drive.axleTrack = 128.3;
  });
  assert.deepEqual(validate(cfg).errors, []);
});

test("an unconfigured attachment's port doesn't clash", () => {
  const cfg = withChange((c) => {
    c.attachments.left = null;
    c.attachments.right.port = "D";
  });
  assert.ok(validate(cfg).ok);
});

test("normalize fills gaps, keeps nulls, and tidies spelling", () => {
  assert.deepEqual(normalize(null), defaults());
  assert.deepEqual(normalize("garbage"), defaults());
  const cfg = normalize({
    team: "Robo Rangers",
    drive: { left: { port: " f ", direction: "Counter-Clockwise" }, wheelDiameter: "big" },
    attachments: { left: null },
    names: { robot: 7 },
    savedAttachments: [{ name: "lift", gears: [12, 36] }, { name: "bad" }, "x", { name: "lift", gears: [8, 24] }],
    extra: "ignored",
  });
  assert.deepEqual(cfg.drive.left, { port: "F", direction: "counterclockwise" });
  assert.deepEqual(cfg.drive.right, defaults().drive.right);
  assert.equal(cfg.drive.wheelDiameter, 56);
  assert.equal(cfg.attachments.left, null);
  assert.deepEqual(cfg.attachments.right, defaults().attachments.right);
  assert.equal(cfg.names.robot, "robot");
  assert.deepEqual(cfg.savedAttachments, [{ name: "lift", gears: [8, 24] }]);
  assert.equal(cfg.team, "Robo Rangers");
  assert.ok(!("extra" in cfg));
  // wrong values of the right kind are kept for validate() to report
  const odd = normalize({ drive: { left: { port: "Z", direction: "up" } } });
  assert.equal(odd.drive.left.port, "Z");
  assert.ok(!validate(odd).ok);
});

test("save and load", () => {
  const storage = new MemoryStorage();
  assert.equal(load(storage), null);
  const cfg = withChange((c) => (c.team = "Saved"));
  save(storage, cfg);
  assert.deepEqual(load(storage), cfg);
  storage.setItem(SETUP_KEY, "{not json");
  assert.equal(load(storage), null);
  storage.setItem(SETUP_KEY, JSON.stringify({ team: "Old save" })); // an older, smaller save
  assert.equal(load(storage).team, "Old save");
  assert.ok(validate(load(storage)).ok);
  assert.equal(load(null), null);
});

test("the program saves and loads; anything damaged loads as empty", () => {
  const storage = new MemoryStorage();
  const empty = { lines: [], breaks: { steps: [], arc: [] }, kind: "steps" };
  assert.equal(PROGRAM_KEY, "runforge.program.v1");
  assert.deepEqual(loadProgram(storage), empty);
  assert.deepEqual(loadProgram(null), empty);
  const program = { lines: ["robot.straight(200)", "# at the bridge", "robot.turn(90)"], breaks: { steps: [2], arc: [1] }, kind: "arc" };
  saveProgram(storage, program);
  assert.deepEqual(loadProgram(storage), program);
  for (const junk of ["nope", "[]", "null", JSON.stringify({ lines: "robot.straight(1)" })]) {
    storage.setItem(PROGRAM_KEY, junk);
    assert.deepEqual(loadProgram(storage), empty, junk);
  }
  // the parts that are fine are kept; stray entries are dropped
  storage.setItem(PROGRAM_KEY, JSON.stringify({ lines: ["robot.straight(1)", 7, null], breaks: { steps: [0, -1, 1.5, "2"], arc: "x" } }));
  assert.deepEqual(loadProgram(storage), { lines: ["robot.straight(1)"], breaks: { steps: [0], arc: [] }, kind: "steps" });
  // the old attempts are not read as a program
  storage.setItem(PROGRAM_KEY, JSON.stringify([{ letter: "A", moves: [] }]));
  assert.deepEqual(loadProgram(storage), empty);
});

test("export then import gives the same setup", () => {
  const cfg = withChange((c) => {
    c.team = "Export Team";
    c.arcs = true;
    c.attachments.right = null;
    c.savedAttachments = [{ name: "crane", gears: [[12, 28], [12, 20]] }];
  });
  const text = exportText(cfg);
  assert.equal(JSON.parse(text).runforge, "setup");
  assert.ok(text.includes("\n  "), "pretty");
  assert.deepEqual(importText(text), cfg);
});

test("importing garbage says what to do", () => {
  for (const text of ["", "hello", "[]", JSON.stringify({ team: "no tag" }), JSON.stringify({ runforge: "attempts" })]) {
    assert.throws(() => importText(text), (e) => e instanceof ConfigError && /isn't a RunForge setup/.test(e.message));
  }
  const bad = JSON.parse(exportText(defaults()));
  bad.drive.left.port = "B";
  assert.throws(() => importText(JSON.stringify(bad)), (e) => e instanceof ConfigError && /both on port B/.test(e.message));
});

test("calibration maths", () => {
  assert.equal(calibratedWheel(56, 500, 492), 55.1);
  assert.equal(calibratedAxle(112, 1440, 1425), 113.2);
  assert.equal(calibratedWheel(56, 500, 500), 56);
  for (const share of [0.4, 1.6, NaN, "x", 0, -1]) {
    const real = share;
    assert.throws(() => calibratedWheel(56, 500, typeof real === "number" ? 500 * real : real), ConfigError);
    assert.throws(() => calibratedAxle(112, 1440, typeof real === "number" ? 1440 * real : real), ConfigError);
  }
  assert.equal(calibratedAxle(112, 1440, 1440 * 0.5), 224); // the edge is still accepted
});

// ---------------------------------------------------------------- round 4: the robot setup screen

test("robot name, hub name and what was measured are part of the setup", () => {
  const d = defaults();
  assert.deepEqual([d.robotName, d.hubName, d.measured], ["", "", { motors: false, wheel: false, axle: false }]);
  const cfg = normalize({ ...d, robotName: "  Chompy  ", hubName: "Pybricks Hub", measured: { motors: true, wheel: true, axle: "yes" } });
  assert.equal(cfg.robotName, "Chompy");
  assert.equal(cfg.hubName, "Pybricks Hub");
  assert.deepEqual(cfg.measured, { motors: true, wheel: true, axle: false });
  assert.equal(validate(cfg).ok, true);
  assert.equal(importText(exportText(cfg)).robotName, "Chompy");
});

test("a setup from before 'measured' was kept: the motors were set up, a size that isn't the starting one was measured", () => {
  const old = defaults();
  delete old.measured;
  old.drive.wheelDiameter = 55.1;
  assert.deepEqual(normalize(old).measured, { motors: true, wheel: true, axle: false });
  assert.deepEqual(normalize({}).measured, { motors: false, wheel: false, axle: false });
});

test("robotName() and exportFileName()", () => {
  assert.equal(robotName({ robotName: "Chompy", hubName: "Hub 1" }), "Chompy");
  assert.equal(robotName({ robotName: "", hubName: "Hub 1" }), "Hub 1");
  assert.equal(robotName(defaults()), "My robot");
  assert.equal(exportFileName({ robotName: "Chompy 2!" }), "runforge-setup-chompy-2.json");
  assert.equal(exportFileName({ robotName: "" }), "runforge-setup.json");
  assert.equal(exportFileName({ robotName: "!!!" }), "runforge-setup.json");
});

test("setup progress: saved, read back, cleared; damage reads as none", () => {
  const storage = { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = v; }, removeItem(k) { delete this.d[k]; } };
  assert.equal(loadProgress(storage), null);
  saveProgress(storage, "wheel", { ...defaults(), robotName: "Chompy" });
  const back = loadProgress(storage);
  assert.equal(back.step, "wheel");
  assert.equal(back.draft.robotName, "Chompy");
  assert.equal(back.draft.drive.wheelDiameter, 56, "the draft comes back as a whole setup");
  storage.setItem(PROGRESS_KEY, "{oops");
  assert.equal(loadProgress(storage), null);
  storage.setItem(PROGRESS_KEY, '{"step":3,"draft":{}}');
  assert.equal(loadProgress(storage), null);
  saveProgress(storage, "name", defaults());
  clearProgress(storage);
  assert.equal(loadProgress(storage), null);
});

test("gears: picked pairs become set_gears() gears and back, and the ratio in words", () => {
  assert.ok(GEAR_SIZES.includes(12) && GEAR_SIZES.includes(36));
  assert.deepEqual(gearsFromPairs([[12, 36]]), [12, 36]);
  assert.deepEqual(gearsFromPairs([["12", "28"], [12, 20]]), [[12, 28], [12, 20]]);
  assert.deepEqual(pairsFromGears([12, 36]), [[12, 36]]);
  assert.deepEqual(pairsFromGears([12, 20, 36]), [[12, 36]], "gears in between just pass it on");
  assert.deepEqual(pairsFromGears([[12, 28], [12, 20]]), [[12, 28], [12, 20]]);
  assert.equal(ratioWords([12, 36]), "the arm turns 3 times slower than the motor, and 3 times stronger");
  assert.equal(ratioWords([36, 12]), "the arm turns 3 times faster than the motor, and 3 times weaker");
  assert.equal(ratioWords([[12, 28], [12, 20]]), "the arm turns 3.9 times slower than the motor, and 3.9 times stronger");
  assert.equal(ratioWords([24, 24]), "the arm turns as fast as the motor");
});

test("summary: every part in plain words, with a flag on what hasn't been checked or measured", () => {
  const fresh = summary(defaults());
  assert.deepEqual(fresh.map((r) => r.id), ["name", "hub", "motors", "motors", "motors", "motors", "wheel", "axle", "units", "attachments"]);
  assert.equal(fresh[0].flagged, "no name yet");
  assert.equal(fresh[2].value, "port A, turning counterclockwise to drive forward");
  assert.ok(fresh.filter((r) => r.id === "motors").every((r) => r.flagged === "not checked yet"));
  assert.match(fresh.find((r) => r.id === "wheel").flagged, /^not measured yet/);
  assert.equal(fresh.at(-1).value, "none saved");

  const cfg = normalize({
    ...defaults(),
    robotName: "Chompy",
    hubName: "Pybricks Hub",
    team: "Capybara Warriors",
    attachments: { left: null, right: { port: "C", direction: "clockwise" } },
    measured: { motors: true, wheel: true, axle: true },
    savedAttachments: [{ name: "lift arm", gears: [12, 36] }],
  });
  const rows = summary(cfg);
  assert.ok(rows.every((r) => r.flagged === ""));
  assert.equal(rows[0].value, "Chompy (team Capybara Warriors)");
  assert.equal(rows[1].value, "Pybricks Hub");
  assert.equal(rows.find((r) => r.label === "Left attachment motor").value, "none");
  assert.equal(rows.find((r) => r.label === "Right attachment motor").value, "port C, turning clockwise to go up");
  assert.deepEqual(rows.at(-1), { id: "attachments", name: "lift arm", label: "Attachment: lift arm", value: "gears 12 to 36: the arm turns 3 times slower than the motor, and 3 times stronger", flagged: "" });
});

test("units: in or mm, unset follows the browser's language, kept through export and import", () => {
  assert.equal(defaults().units, null);
  assert.ok(validate(defaults()).ok);
  for (const u of ["in", "mm"]) {
    const cfg = normalize({ ...defaults(), units: u });
    assert.equal(cfg.units, u);
    assert.ok(validate(cfg).ok);
    assert.equal(importText(exportText(cfg)).units, u, "export then import keeps it");
  }
  assert.equal(importText(exportText(defaults())).units, null, "unset stays unset");
  assert.equal(normalize({ units: " MM " }).units, "mm", "tidied");
  assert.equal(normalize({ units: 25.4 }).units, null, "the wrong kind is dropped");
  assert.equal(normalize({}).units, null, "a setup from before units were kept");
  const bad = normalize({ ...defaults(), units: "cm" });
  assert.deepEqual(validate(bad).errors, ['Units must be "in" (inches) or "mm" (millimeters), not "cm".']);
  assert.throws(() => importText(JSON.stringify({ runforge: "setup", ...bad })), /Units must be/);
});

test("units: the summary shows the sizes in the team's units, and says when it's the browser's default", () => {
  const at = (cfg, id) => summary(cfg).find((r) => r.id === id);
  const base = { ...defaults(), drive: { ...defaults().drive, wheelDiameter: 55.1, axleTrack: 128 } };
  const mm = normalize({ ...base, units: "mm" });
  assert.equal(at(mm, "wheel").value, "55.1 mm across");
  assert.equal(at(mm, "axle").value, "128 mm");
  assert.equal(at(mm, "units").value, "millimeters");
  const inch = normalize({ ...base, units: "in" });
  assert.equal(at(inch, "wheel").value, "2.17 in across");
  assert.equal(at(inch, "axle").value, "5.04 in");
  assert.equal(at(inch, "units").value, "inches");
  // Unset: unitsOf() decides from navigator.language (en-US = inches).
  const lang = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    Object.defineProperty(globalThis, "navigator", { value: { language: "en-US" }, configurable: true });
    assert.equal(at(normalize(base), "units").value, "inches (this browser's language)");
    assert.equal(at(normalize(base), "wheel").value, "2.17 in across");
    Object.defineProperty(globalThis, "navigator", { value: { language: "de-DE" }, configurable: true });
    assert.equal(at(normalize(base), "units").value, "millimeters (this browser's language)");
  } finally {
    if (lang) Object.defineProperty(globalThis, "navigator", lang);
    else delete globalThis.navigator;
  }
  assert.equal(sizeText(56, "mm"), "56 mm");
  assert.equal(sizeText(55.14, "mm"), "55.1 mm");
});
