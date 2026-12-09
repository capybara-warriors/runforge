// Code from moves: the step code and the arc code for one jogged path, and a replay of
// code lines to see where they would drive. Ports of merge_motors(), motor_code(),
// steps_code(), arc_code(), simulate() and the gear helpers in src/runforge/app.py.
//
// A path is a list of moves (see web/DESIGN.md):
//   ["F", mm, [x, y, heading]]                  drove straight, ending at that pose
//   ["T", heading, headingBefore]               turned
//   ["M", port, degrees, pose, speed, gears]    an attachment motor turned; gears = {C: attachment|null, D: ...}
//   ["P", pose, name]                           a must-hit spot (only when arcs are on)
//   ["#", text]                                 a note for the code
//
// Code is made with a set of names, so the same path can be shown with the team's own
// names or run on the hub with RunForge's: {robot, C, D, gears}. Inside the app the
// right attachment motor is always "C" and the left one "D", whatever ports they are on.

import { STRAIGHT_MM, arcLeg, bend, face, pyFormat0, pyRound, straightLeg, toRadians } from "./path_math.js";

// What the hub programs call things (see programs.js).
export const INTERNAL_NAMES = Object.freeze({ robot: "robot", C: "right_arm", D: "left_arm", gears: "set_gears" });

// The names from the setup: what the copied code calls the robot, the arms and the gears.
export function namesFromConfig(config) {
  const names = (config && config.names) || {};
  return {
    robot: names.robot || INTERNAL_NAMES.robot,
    C: names.right || INTERNAL_NAMES.C,
    D: names.left || INTERNAL_NAMES.D,
    gears: names.gears || INTERNAL_NAMES.gears,
  };
}

// set_gears(left=..., right=...): the left attachment motor is D, the right one C.
// D comes first, so the code always says left= before right=.
export const SIDES = Object.freeze({ D: "left", C: "right" });
const SIDE_ORDER = ["D", "C"];

// What a move's motor speed is when an old move has none saved (every move this app
// makes has one).
const DEFAULT_MOTOR_SPEED = 200;

// ---------------------------------------------------------------- gears

function trainOk(train) {
  return Array.isArray(train) && train.length >= 2 && train.every((n) => Number.isInteger(n) && n > 0);
}

// set_gears() style: [12, 36], or a list of those for gears on shared axles.
export function gearsOk(gears) {
  return trainOk(gears) || (Array.isArray(gears) && gears.length > 0 && gears.every(trainOk));
}

// [12, 36] -> [[12, 36]]; [[12, 28], [12, 20]] stays as it is.
export function trains(gears) {
  return Array.isArray(gears[0]) ? gears : [gears];
}

// How many times the motor turns for one turn of the arm: each train is last / first
// (the gears between just pass it on). No attachment = 1.
export function ratio(attachment) {
  let r = 1.0;
  for (const train of attachment ? trains(attachment.gears) : []) r *= train[train.length - 1] / train[0];
  return r;
}

// A list written the way Python prints it: [12, 36] or [[12, 28], [12, 20]].
function pyList(value) {
  return Array.isArray(value) ? "[" + value.map(pyList).join(", ") + "]" : String(value);
}

// set_gears() arguments for the motors that have an attachment on: left=..., right=...
export function gearsArgs(gears) {
  return SIDE_ORDER.filter((p) => gears[p])
    .map((p) => `${SIDES[p]}=${pyList(gears[p].gears)}`)
    .join(", ");
}

// Two plain-data values are the same (attachments, gear dicts, poses). Python compares
// dicts and lists by value, and a saved path has copies, not the same objects.
function same(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]));
}

// Only the motors that have an attachment on: {C: lift arm} rather than {C: lift arm, D: null}.
function onlyAttached(gears) {
  const out = {};
  for (const [p, a] of Object.entries(gears || {})) if (a) out[p] = a;
  return out;
}

// ---------------------------------------------------------------- code lines

// A motor move as code. emitted = the gears this piece of code has set up so far (empty
// = none, which is how a run starts); it is updated in place. If this move had different
// gears on, a set_gears() line goes first, so run_angle() counts ARM degrees.
function motorCode(move, emitted, names) {
  const port = move[1];
  const deg = move[2];
  const speed = move.length > 5 ? move[4] : DEFAULT_MOTOR_SPEED;
  const gears = onlyAttached(move.length > 5 ? move[5] : {});
  const lines = [];
  if (!same(gears, emitted.gears)) {
    const which = SIDE_ORDER.filter((p) => p in gears)
      .map((p) => `${SIDES[p]}: ${gears[p].name}`)
      .join(", ");
    lines.push(`${names.gears}(${gearsArgs(gears)})  # ${which || "no gears: motor degrees"}`);
    emitted.gears = gears;
  }
  lines.push(`${names[port]}.run_angle(${speed}, ${pyFormat0(deg)})${port in gears ? "" : "  # motor degrees"}`);
  return lines;
}

// Motor moves in a row on the same motor, at the same speed with the same gears, add up
// to one run_angle(), the way a run of straights becomes one straight(). Up a step and
// back down again adds up to nothing, so it leaves no line.
export function mergeMotors(moves) {
  const merged = [];
  for (const move of moves) {
    const last = merged.length ? merged[merged.length - 1] : null;
    if (
      move[0] === "M" &&
      last &&
      last[0] === "M" &&
      last[1] === move[1] &&
      same(last.slice(4), move.slice(4))
    ) {
      merged[merged.length - 1] = [last[0], last[1], last[2] + move[2], ...last.slice(3)];
    } else {
      merged.push(move.slice());
    }
  }
  return merged.filter((m) => m[0] !== "M" || pyRound(m[2]) !== 0);
}

export function spotNote(number, name) {
  return name ? `# spot ${number}: ${name}` : `# spot ${number}`;
}

// The moves the robot really made, as code: runs of steps become one straight(), runs of
// turns one turn() to the heading the gyro reported, in whole degrees (the hub drops the
// decimals anyway: turn(40.9) is turn(40) to it, so round it here). Motor moves,
// must-hit spots and notes come out where they happened. startGears = the gears already
// on when these moves begin (none at the start of a run; moves jogged in at a pause
// begin with whatever the code before them put on).
export function stepsCode(moves, names = INTERNAL_NAMES, startGears = {}) {
  const merged = [];
  for (const move of mergeMotors(moves)) {
    const last = merged[merged.length - 1];
    if ((move[0] === "F" || move[0] === "T") && last && last[0] === move[0]) {
      last[1] = move[0] === "F" ? last[1] + move[1] : move[1];
    } else {
      merged.push(move.slice());
    }
  }
  const lines = [];
  const emitted = { gears: onlyAttached(startGears) };
  let spot = 0;
  for (const move of merged) {
    if (move[0] === "F" && Math.abs(move[1]) >= 1) lines.push(`${names.robot}.straight(${pyFormat0(move[1])})`);
    else if (move[0] === "T") lines.push(`${names.robot}.turn(${pyRound(move[1])}, absolute=True)`);
    else if (move[0] === "M") lines.push(...motorCode(move, emitted, names));
    else if (move[0] === "P") lines.push(spotNote(++spot, move[2]));
    else if (move[0] === "#") lines.push("# " + move[1]);
  }
  return lines;
}

// path_math writes "robot." itself: swap in the setup's name for the robot.
function renameRobot(lines, names) {
  if (names.robot === "robot") return lines;
  return lines.map((line) => (line.startsWith("robot.") ? names.robot + line.slice(5) : line));
}

// Code through every must-hit spot to where the robot ended up, one leg per spot: a turn
// and a straight() where the jog stayed on the straight line between the two spots
// (bend() under STRAIGHT_MM: turning in place then driving counts), a smooth arc() where
// it swerved off that line. Where an attachment motor ran, the legs go to that spot as
// well and turn the way the robot faced there, because the arm has to move in the right
// place. A leg backs up if the robot backed up more than it drove forward on the way
// there while jogging. A note goes after the leg it was written on, or before it if
// nothing had driven yet on that leg.
//
// moves should already have gone through mergeMotors(), as the app does.
export function arcCode(moves, end, names = INTERNAL_NAMES, { flatMm } = {}) {
  let pose = [0.0, 0.0, 0.0];
  const lines = [];
  let after = [];
  let drove = false;
  let net = 0.0;
  let spot = 0;
  let start = [0.0, 0.0]; // where the jog began this leg
  let trail = []; // and where it went since
  const emitted = { gears: {} }; // the gears set up so far (see motorCode())
  for (const move of [...moves, ["END", end]]) {
    if (move[0] === "F") {
      net += move[1];
      trail.push(move[2].slice(0, 2));
    }
    if (move[0] === "F" || move[0] === "T") {
      drove = true;
    } else if (move[0] === "#") {
      (drove ? after : lines).push("# " + move[1]);
    } else {
      // a spot the legs have to reach: a must-hit spot, a motor move, the end
      const target = move[0] === "M" ? move[3] : move[1];
      const straight = bend(trail, start, target) <= STRAIGHT_MM;
      let leg;
      [leg, pose] = straight ? straightLeg(pose, target, net < 0) : arcLeg(pose, target, net < 0, flatMm);
      let turn = [];
      if (move[0] !== "P") [turn, pose] = face(pose, target[2]);
      lines.push(...renameRobot(leg, names), ...renameRobot(turn, names), ...after);
      after = [];
      drove = false;
      net = 0.0;
      start = target.slice(0, 2);
      trail = [];
      if (move[0] === "P") lines.push(spotNote(++spot, move[2]));
      else if (move[0] === "M") lines.push(...motorCode(move, emitted, names));
    }
  }
  return lines;
}

// ---------------------------------------------------------------- replay

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Where code would drive the robot: follow straight / turn / arc from (0, 0).
// Returns {path: [[x, y], ...], heading, lineEnds}, where lineEnds[i] is the pose
// [x, y, heading] after code line i (a comment or a motor line leaves it where it was),
// so the screen can move the robot along as the hub reports each LINE.
export function simulate(lines, names = INTERNAL_NAMES) {
  const pattern = new RegExp("^" + escapeRegExp(names.robot) + "\\.(straight|turn|arc)\\((.*)\\)");
  let x = 0.0;
  let y = 0.0;
  let h = 0.0;
  const path = [[x, y]];
  const lineEnds = [];
  for (const line of lines) {
    const m = pattern.exec(line.split("#")[0].trim());
    if (m) {
      const [, verb, args] = m;
      const nums = (args.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
      if (verb === "turn") {
        if (nums.length) h = args.includes("absolute=True") ? nums[0] : h + nums[0];
      } else if (verb === "straight") {
        if (nums.length) {
          x += nums[0] * Math.cos(toRadians(h));
          y += nums[0] * Math.sin(toRadians(h));
          path.push([x, y]);
        }
      } else if (nums.length >= 2) {
        const [radius, angle] = nums;
        const side = radius > 0 ? 1 : -1; // + radius curves right
        const n = Math.trunc(Math.abs(angle) / 3) + 1;
        for (let i = 0; i < n; i++) {
          const step = angle / n; // - angle = backing up: the chord points backwards
          const chord = 2 * Math.abs(radius) * Math.sin(toRadians(step / 2));
          const mid = toRadians(h + (side * step) / 2);
          x += chord * Math.cos(mid);
          y += chord * Math.sin(mid);
          h += side * step;
          path.push([x, y]);
        }
      }
    }
    lineEnds.push([x, y, h]);
  }
  return { path, heading: h, lineEnds };
}
