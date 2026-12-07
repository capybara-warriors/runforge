// The setup: everything RunForge needs to know about one team's robot, as one plain
// object. It is saved in the browser (the storage is handed in, so this file also runs
// in Node for the tests) and can be exported to a file and imported on another laptop.
//
// {
//   version: 1,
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
// }
//
// A direction is the way the motor turns when the robot drives FORWARD (drive motors),
// or when the arm moves the way the team calls "up" (attachment motors).

import { gearsOk } from "./codegen.js";

export const SETUP_KEY = "runforge.setup.v1";
export const PROGRAM_KEY = "runforge.program.v1";
export const PORT_LETTERS = ["A", "B", "C", "D", "E", "F"];
export const DIRECTIONS = ["clockwise", "counterclockwise"];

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
  if (v === "counterclockwise" || v === "ccw" || v === "anticlockwise") return "counterclockwise";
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

// The one program: its step-code lines (RunForge's own names) and its breakpoints.
export function loadProgram(storage) {
  const program = { lines: [], breaks: { steps: [], arc: [] } };
  try {
    const data = JSON.parse((storage && storage.getItem(PROGRAM_KEY)) || "null");
    if (isObject(data) && Array.isArray(data.lines)) program.lines = data.lines.filter((line) => typeof line === "string");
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

// ---------------------------------------------------------------- calibration

function checkTry(asked, real, what) {
  if (!isSize(asked) || !isSize(real) || asked === 0) throw new ConfigError(`Type the ${what} as a number.`);
  const share = real / asked;
  if (!(share >= 0.5 && share <= 1.5)) {
    throw new ConfigError(`That's too far from ${asked}: measure the ${what} again (it should be close to ${asked}).`);
  }
}

const tenth = (x) => Math.round(x * 10) / 10;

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
