// The setup: everything RunForge needs to know about one team's robot, as one plain
// object. It is saved in the browser (the storage is handed in, so this file also runs
// in Node for the tests) and can be exported to a file and imported on another laptop.
//
// {
//   version: 1,
//   robotName: "Chompy",        what the team calls the robot (shown at the top, names the exported file)
//   hubName: "Pybricks Hub",    the hub's Bluetooth name when it was set up ("" = not known)
//   team: "My Team",
//   drive: {
//     left:  { port: "A", direction: "counterclockwise" },
//     right: { port: "B", direction: "clockwise" },
//     wheelDiameter: 56, axleTrack: 112,
//   },
//   attachments: { left: { port: "D", direction: "clockwise" } | null, right: { ... } | null },
//   names: { robot: "robot", left: "left_arm", right: "right_arm", gears: "set_gears" },
//   arcs: false,
//   savedAttachments: [{ name: "lift arm", gears: [12, 36] }],
//   measured: { motors: true, wheel: false, axle: false },   what the team has checked on the real robot
//   units: "in" | "mm" | null,  what people measure and read in (null = the browser's default, unitsOf())
// }
//
// A direction is the way the motor turns when the robot drives FORWARD (drive motors),
// or when the arm moves the way the team calls "up" (attachment motors).

import { gearsOk, ratio } from "./codegen.js";
import { fmtLength, unitsOf } from "./units.js";

export const SETUP_KEY = "runforge.setup.v1";
export const PROGRAM_KEY = "runforge.program.v1";
export const PROGRESS_KEY = "runforge.setup-progress.v1";
export const PORT_LETTERS = ["A", "B", "C", "D", "E", "F"];
export const DIRECTIONS = ["clockwise", "counterclockwise"];
export const UNITS = ["in", "mm"];
export const UNIT_WORDS = { in: "inches", mm: "millimeters" };

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

// A fresh copy of the starting setup each time, so changing one can't change another.
export function defaults() {
  return {
    version: 1,
    robotName: "",
    hubName: "",
    team: "My Team",
    drive: {
      left: { port: "A", direction: "counterclockwise" },
      right: { port: "B", direction: "clockwise" },
      wheelDiameter: 56,
      axleTrack: 112,
    },
    attachments: {
      left: { port: "D", direction: "clockwise" },
      right: { port: "C", direction: "counterclockwise" },
    },
    names: { robot: "robot", left: "left_arm", right: "right_arm", gears: "set_gears" },
    arcs: false,
    savedAttachments: [],
    measured: { motors: false, wheel: false, axle: false },
    units: null,
  };
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

export const DEFAULTS = deepFreeze(defaults());

// A name in the code: a Python variable like left_arm, or object.attribute like
// bot.left_arm (the same rule as the Python app's robot.toml).
const NAME = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/;
const KEYWORDS = new Set(
  ("False None True and as assert async await break class continue def del elif else except finally for from " +
    "global if import in is lambda nonlocal not or pass raise return try while with yield").split(" "),
);
const NAME_LABELS = { robot: "the robot", left: "the left attachment motor", right: "the right attachment motor", gears: "set_gears" };
const SIDE_LABELS = { left: "left", right: "right" };

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isSize = (v) => typeof v === "number" && Number.isFinite(v);

// "Counter-Clockwise", "ccw", " clockwise " all mean the same thing.
function cleanDirection(value) {
  if (typeof value !== "string") return null;
  const v = value.toLowerCase().replace(/[-_\s]/g, "");
  if (v === "clockwise" || v === "cw") return "clockwise";
  if (v === "counterclockwise" || v === "ccw" || v === "counterclockwise") return "counterclockwise";
  return value; // kept as typed, so validate() can say what's wrong with it
}

function cleanPort(value) {
  return typeof value === "string" ? value.trim().toUpperCase() : null;
}

function cleanMotor(value, fallback) {
  if (!isObject(value)) return fallback ? { ...fallback } : null;
  return {
    port: cleanPort(value.port) ?? fallback?.port ?? "",
    direction: cleanDirection(value.direction) ?? fallback?.direction ?? "clockwise",
  };
}

// Anything (a save from an older version, an imported file, garbage) -> a setup with
// every field there and of the right kind. A missing or wrong-kind field gets the
// default; a field of the right kind with a wrong value (port "G", a 5 mm wheel) is
// kept, so validate() can tell the team what to fix instead of quietly changing it.
export function normalize(anything) {
  const d = defaults();
  const src = isObject(anything) ? anything : {};
  const drive = isObject(src.drive) ? src.drive : {};
  const arms = isObject(src.attachments) ? src.attachments : {};
  const names = isObject(src.names) ? src.names : {};
  const out = {
    version: 1,
    robotName: typeof src.robotName === "string" ? src.robotName.trim().slice(0, 40) : d.robotName,
    hubName: typeof src.hubName === "string" ? src.hubName.slice(0, 40) : d.hubName,
    team: typeof src.team === "string" ? src.team.slice(0, 40) : d.team,
    drive: {
      left: cleanMotor(drive.left, d.drive.left),
      right: cleanMotor(drive.right, d.drive.right),
      wheelDiameter: isSize(drive.wheelDiameter) ? drive.wheelDiameter : d.drive.wheelDiameter,
      axleTrack: isSize(drive.axleTrack) ? drive.axleTrack : d.drive.axleTrack,
    },
    attachments: {},
    names: {},
    arcs: typeof src.arcs === "boolean" ? src.arcs : d.arcs,
    savedAttachments: [],
  };
  for (const side of ["left", "right"]) {
    // null = "no motor on that side": an attachment the team doesn't have stays off.
    out.attachments[side] =
      side in arms ? cleanMotor(arms[side], null) : { ...d.attachments[side] };
  }
  for (const key of Object.keys(d.names)) {
    out.names[key] = typeof names[key] === "string" && names[key].trim() ? names[key].trim() : d.names[key];
  }
  // Saved attachments without a name and gears like [12, 36] are left out (as the
  // Python app does with a hand-edited attachments.json); a repeated name keeps the last.
  const saved = Array.isArray(src.savedAttachments) ? src.savedAttachments : [];
  const byName = new Map();
  for (const a of saved) {
    if (isObject(a) && typeof a.name === "string" && a.name.trim() && gearsOk(a.gears)) {
      byName.delete(a.name.trim());
      byName.set(a.name.trim(), { name: a.name.trim(), gears: JSON.parse(JSON.stringify(a.gears)) });
    }
  }
  out.savedAttachments = [...byName.values()];
  // A setup from before this was kept: the motors were set up (there was no other way
  // to get one), and a size that isn't the starting size was measured.
  const measured = isObject(src.measured) ? src.measured : {};
  const was = (key, guess) => (typeof measured[key] === "boolean" ? measured[key] : guess);
  out.measured = {
    motors: was("motors", isObject(src.drive)),
    wheel: was("wheel", out.drive.wheelDiameter !== d.drive.wheelDiameter),
    axle: was("axle", out.drive.axleTrack !== d.drive.axleTrack),
  };
  // Not set (or not a string) = the browser's default; a string is kept for validate().
  out.units = typeof src.units === "string" && src.units.trim() ? src.units.trim().toLowerCase() : null;
  return out;
}

// What's wrong with a setup, in words a kid can act on. {ok, errors}
export function validate(cfg) {
  const errors = [];
  if (!isObject(cfg)) return { ok: false, errors: ["This isn't a RunForge setup."] };
  const drive = isObject(cfg.drive) ? cfg.drive : {};
  const arms = isObject(cfg.attachments) ? cfg.attachments : {};
  const motors = []; // [label, port] for every motor that's set up
  const checkMotor = (motor, label) => {
    if (!isObject(motor)) {
      errors.push(`Pick a port for the ${label}.`);
      return;
    }
    if (!PORT_LETTERS.includes(motor.port)) {
      errors.push(`The ${label} needs a hub port letter A to F, not "${motor.port ?? ""}".`);
    } else {
      motors.push([label, motor.port]);
    }
    if (!DIRECTIONS.includes(motor.direction)) {
      errors.push(`The ${label} must turn "clockwise" or "counterclockwise", not "${motor.direction ?? ""}".`);
    }
  };
  checkMotor(drive.left, "left wheel motor");
  checkMotor(drive.right, "right wheel motor");
  for (const side of ["left", "right"]) {
    if (arms[side] !== null && arms[side] !== undefined) checkMotor(arms[side], `${SIDE_LABELS[side]} attachment motor`);
  }
  // Two motors can't share a port.
  const seen = new Map();
  for (const [label, port] of motors) {
    if (seen.has(port)) errors.push(`The ${seen.get(port)} and the ${label} are both on port ${port}: each motor needs its own port.`);
    else seen.set(port, label);
  }
  for (const [key, label] of [["wheelDiameter", "wheel diameter"], ["axleTrack", "axle track"]]) {
    const v = drive[key];
    if (!isSize(v) || v < 10 || v > 1000) {
      errors.push(`The ${label} must be a size in mm between 10 and 1000, like ${key === "wheelDiameter" ? 56 : 112}, not "${v ?? ""}".`);
    }
  }
  const names = isObject(cfg.names) ? cfg.names : {};
  const given = [];
  for (const key of Object.keys(NAME_LABELS)) {
    const n = names[key];
    if (typeof n !== "string" || !NAME.test(n)) {
      errors.push(`The name for ${NAME_LABELS[key]} must be a Python name like left_arm or bot.left_arm, not "${n ?? ""}".`);
    } else if (n.split(".").some((part) => KEYWORDS.has(part))) {
      errors.push(`"${n}" can't be the name for ${NAME_LABELS[key]}: Python keeps that word for itself.`);
    } else {
      given.push(n);
    }
  }
  if (new Set(given).size < given.length) errors.push("The robot, the two attachment motors and set_gears need four different names.");
  if (typeof cfg.arcs !== "boolean") errors.push("Arcs must be on or off.");
  if (cfg.units !== undefined && cfg.units !== null && !UNITS.includes(cfg.units)) {
    errors.push(`Units must be "in" (inches) or "mm" (millimeters), not "${cfg.units}".`);
  }
  if (!Array.isArray(cfg.savedAttachments) || !cfg.savedAttachments.every((a) => isObject(a) && typeof a.name === "string" && a.name && gearsOk(a.gears))) {
    errors.push("Every saved attachment needs a name and gears like [12, 36].");
  }
  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------- storage

// The saved setup, or null when there's none (or it can't be read).
export function load(storage) {
  try {
    const text = storage && storage.getItem(SETUP_KEY);
    if (!text) return null;
    const data = JSON.parse(text);
    return isObject(data) ? normalize(data) : null;
  } catch {
    return null;
  }
}

export function save(storage, cfg) {
  storage.setItem(SETUP_KEY, JSON.stringify(cfg));
}

// Where a half-finished setup had got to, so closing the tab doesn't lose it:
// { step, draft } or null. The screen decides what a step is called.
export function loadProgress(storage) {
  try {
    const data = JSON.parse((storage && storage.getItem(PROGRESS_KEY)) || "null");
    return isObject(data) && typeof data.step === "string" && isObject(data.draft) ? { step: data.step, draft: normalize(data.draft) } : null;
  } catch {
    return null;
  }
}

export function saveProgress(storage, step, draft) {
  storage.setItem(PROGRESS_KEY, JSON.stringify({ step, draft }));
}

export function clearProgress(storage) {
  storage.removeItem(PROGRESS_KEY);
}

// The one program: its step-code lines (RunForge's own names) and its breakpoints.
export function loadProgram(storage) {
  const program = { lines: [], breaks: { steps: [], arc: [] }, kind: "steps" }; // kind = which way to run it
  try {
    const data = JSON.parse((storage && storage.getItem(PROGRAM_KEY)) || "null");
    if (isObject(data) && Array.isArray(data.lines)) program.lines = data.lines.filter((line) => typeof line === "string");
    if (isObject(data) && data.kind === "arc") program.kind = "arc";
    for (const kind of ["steps", "arc"]) {
      const list = isObject(data) && isObject(data.breaks) && data.breaks[kind];
      if (Array.isArray(list)) program.breaks[kind] = list.filter((b) => Number.isInteger(b) && b >= 0);
    }
  } catch {
    // not ours, or damaged: start empty
  }
  return program;
}

export function saveProgram(storage, program) {
  storage.setItem(PROGRAM_KEY, JSON.stringify(program));
}

// ---------------------------------------------------------------- files

// The setup as a file to keep or share: pretty JSON with a tag saying what it is.
export function exportText(cfg) {
  return JSON.stringify({ runforge: "setup", ...normalize(cfg) }, null, 2) + "\n";
}

// A setup file back into a setup. Throws ConfigError saying what's wrong.
export function importText(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ConfigError("That file isn't a RunForge setup: pick the runforge-setup.json file you exported.");
  }
  if (!isObject(data) || data.runforge !== "setup") {
    throw new ConfigError("That file isn't a RunForge setup: pick the runforge-setup.json file you exported.");
  }
  const { runforge, ...rest } = data;
  const cfg = normalize(rest);
  const { ok, errors } = validate(cfg);
  if (!ok) throw new ConfigError("That setup has a mistake: " + errors.join(" "));
  return cfg;
}

// What to call the robot on screen.
export function robotName(cfg) {
  return (cfg && (cfg.robotName || cfg.hubName)) || "My robot";
}

// The exported file is named after the robot: runforge-setup-chompy.json.
export function exportFileName(cfg) {
  const slug = String((cfg && cfg.robotName) || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug ? `runforge-setup-${slug}.json` : "runforge-setup.json";
}

// ---------------------------------------------------------------- gears

// The LEGO gears a team is likely to have, by tooth count.
export const GEAR_SIZES = Object.freeze([8, 12, 16, 20, 24, 28, 36, 40, 56, 60]);

// Pairs picked in the app ([[motor gear, arm gear], ...], one pair per shared axle)
// as set_gears() wants them: [12, 36] for one pair, a list of pairs for more.
export function gearsFromPairs(pairs) {
  const clean = pairs.map((pair) => pair.map(Number));
  return clean.length === 1 ? clean[0] : clean;
}

export function pairsFromGears(gears) {
  return (Array.isArray(gears[0]) ? gears : [gears]).map((train) => [train[0], train[train.length - 1]]);
}

// What gears do, in words: "the arm turns 3 times slower than the motor, and 3 times stronger".
export function ratioWords(gears) {
  const r = ratio({ gears });
  const times = (x) => String(Math.round(x * 10) / 10);
  if (Math.abs(r - 1) < 0.005) return "the arm turns as fast as the motor";
  return r > 1
    ? `the arm turns ${times(r)} times slower than the motor, and ${times(r)} times stronger`
    : `the arm turns ${times(1 / r)} times faster than the motor, and ${times(1 / r)} times weaker`;
}

// ---------------------------------------------------------------- the summary

const tenth = (x) => Math.round(x * 10) / 10;

const WAY = { clockwise: "clockwise", counterclockwise: "counterclockwise" };

// Everything the app believes about the robot, in plain words, one row per thing a
// team can change: [{ id, label, value, flagged }] (id = the part of the setup that
// "Change" redoes; a saved attachment's row also has its name). flagged = why it may be wrong
// ("not measured yet"), or "".
export function summary(cfg) {
  const m = cfg.measured || {};
  const wheel = (motor) => `port ${motor.port}, turning ${WAY[motor.direction]} to drive forward`;
  const rows = [
    { id: "name", label: "Robot", value: robotName(cfg) + (cfg.team ? ` (team ${cfg.team})` : ""), flagged: cfg.robotName ? "" : "no name yet" },
    { id: "hub", label: "Hub", value: cfg.hubName || "not connected yet", flagged: "" },
    { id: "motors", label: "Left wheel", value: wheel(cfg.drive.left), flagged: m.motors ? "" : "not checked yet" },
    { id: "motors", label: "Right wheel", value: wheel(cfg.drive.right), flagged: m.motors ? "" : "not checked yet" },
  ];
  for (const side of ["left", "right"]) {
    const motor = cfg.attachments[side];
    rows.push({
      id: "motors",
      label: `${side === "left" ? "Left" : "Right"} attachment motor`,
      value: motor ? `port ${motor.port}, turning ${WAY[motor.direction]} to go up` : "none",
      flagged: m.motors ? "" : "not checked yet",
    });
  }
  const units = unitsOf(cfg);
  rows.push(
    { id: "wheel", label: "Wheel size", value: `${sizeText(cfg.drive.wheelDiameter, units)} across`, flagged: m.wheel ? "" : "not measured yet: distances will be roughly right, not exact" },
    { id: "axle", label: "Distance between the wheels", value: sizeText(cfg.drive.axleTrack, units), flagged: m.axle ? "" : "not measured yet: arcs will be roughly right, not exact" },
    { id: "units", label: "Lengths in", value: UNIT_WORDS[units] + (cfg.units ? "" : " (this browser's language)"), flagged: "" },
  );
  for (const a of cfg.savedAttachments || []) {
    rows.push({ id: "attachments", name: a.name, label: `Attachment: ${a.name}`, value: `gears ${pairsFromGears(a.gears).map((p) => p.join(" to ")).join(", then ")}: ${ratioWords(a.gears)}`, flagged: "" });
  }
  if (!(cfg.savedAttachments || []).length) rows.push({ id: "attachments", label: "Attachments", value: "none saved", flagged: "" });
  return rows;
}

// A robot size for people to read: 55.1 mm, or 2.17 in (a wheel's 1 mm is 0.04 in,
// so inches get two decimals here).
export function sizeText(mm, units) {
  return units === "in" ? fmtLength(mm, "in", { decimals: 2 }) : `${tenth(mm)} mm`;
}

// ---------------------------------------------------------------- calibration

function checkTry(asked, real, what) {
  if (!isSize(asked) || !isSize(real) || asked === 0) throw new ConfigError(`Type the ${what} as a number.`);
  const share = real / asked;
  if (!(share >= 0.5 && share <= 1.5)) {
    throw new ConfigError(`That's too far from ${asked}: measure the ${what} again (it should be close to ${asked}).`);
  }
}

// The robot was asked to drive askedMm and really went realMm: a wheel that big is
// really wheel x real / asked (it went further = its wheels are bigger than we said).
export function calibratedWheel(wheelDiameter, askedMm, realMm) {
  checkTry(askedMm, realMm, "distance it really drove");
  return tenth((wheelDiameter * realMm) / askedMm);
}

// The robot was asked to turn askedDeg and really turned realDeg (with the gyro off, so
// it counts wheel turns): the axle track is really axle x asked / real (it turned too
// little = the wheels are further apart than we said).
export function calibratedAxle(axleTrack, askedDeg, realDeg) {
  checkTry(askedDeg, realDeg, "angle it really turned");
  return tenth((axleTrack * askedDeg) / realDeg);
}
