// One line of the code: reading it, writing it back, changing a number in it, and the
// command that makes the hub do it.
//
// The debugger doesn't upload the code. It keeps one small program running on the hub
// and sends each line as a command when it is that line's turn (see "runforge:debug" in
// programs.js), so a line can be stepped, changed or have moves driven in before it
// without the hub ever restarting. That only works for lines the app understands, so
// the code is made of these and nothing else:
//
//   robot.straight(200)              robot.turn(90)       robot.turn(90, absolute=True)
//   robot.arc(radius=150, angle=45)  left_arm.run_angle(200, 90)
//   set_gears(left=[12, 36])         wait(500)            # a note       (or an empty line)
//
// each with an optional "# note" after it. Numbers are whole, because the hub drops the
// decimals anyway (see path_math.js). Every line parseLine() accepts is valid Python.

import { INTERNAL_NAMES, gearsOk, simulate, trains } from "./codegen.js";

const WHOLE = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+\.\d*|\.\d+)$/;

const fail = (error) => ({ ok: false, error });

// "12, right=[1, 2]" -> ["12", "right=[1, 2]"]: commas inside brackets don't split.
function splitArgs(text) {
  const out = [];
  let depth = 0;
  let piece = "";
  for (const ch of text) {
    if (ch === "[" || ch === "(") depth++;
    if (ch === "]" || ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(piece.trim());
      piece = "";
    } else {
      piece += ch;
    }
  }
  if (piece.trim() || out.length) out.push(piece.trim());
  return out;
}

// The arguments as { positional: [...], named: {...} }, or a string saying what's wrong.
function readArgs(text) {
  const positional = [];
  const named = {};
  for (const arg of splitArgs(text)) {
    if (arg === "") return "There's a comma with nothing next to it.";
    const m = /^([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(arg);
    if (m) {
      if (m[1] in named) return `${m[1]}= is there twice.`;
      named[m[1]] = m[2].trim();
    } else {
      if (Object.keys(named).length) return `Put ${arg} before the name= parts.`;
      positional.push(arg);
    }
  }
  return { positional, named };
}

// A whole number between -limit and limit, or a string saying what's wrong.
function whole(text, what, limit) {
  if (text === undefined || text === "") return `Put ${what} in the brackets.`;
  if (DECIMAL.test(text)) return `Use a whole number for ${what}: the hub drops the decimals, so ${text} would be ${Math.trunc(Number(text))}.`;
  if (!WHOLE.test(text)) return `"${text}" isn't a number. ${what[0].toUpperCase()}${what.slice(1)} is a whole number.`;
  const n = Number(text);
  if (Math.abs(n) > limit) return `${n} is too big for ${what}: the most is ${limit}.`;
  return n === 0 ? 0 : n; // never -0
}

// Take the arguments a call may have, in order: spec = [[name, what, limit], ...].
// Returns { values } or { error }.
function numbers(args, spec, example) {
  const values = {};
  const used = new Set();
  if (args.positional.length > spec.length) return { error: `Too many numbers in the brackets. It looks like ${example}` };
  spec.forEach(([name, what, limit], i) => {
    let text = args.positional[i];
    if (text === undefined && name in args.named) {
      text = args.named[name];
      used.add(name);
    } else if (name in args.named) {
      values.error = values.error || `${name} is there twice.`;
    }
    const n = whole(text, what, limit);
    if (typeof n === "string") values.error = values.error || n;
    else values[name] = n;
  });
  if (values.error) return { error: values.error };
  return { values, used };
}

function extra(args, used, allowed, example) {
  for (const name of Object.keys(args.named)) {
    if (!used.has(name) && !allowed.includes(name)) return `RunForge doesn't know "${name}=" here. It looks like ${example}`;
  }
  return null;
}

// A gears list as typed: [12, 36] or [[12, 28], [12, 20]].
function gearsList(text, side) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    value = null;
  }
  if (!gearsOk(value)) return `The ${side} gears should be a list of tooth counts, like [12, 36].`;
  return value;
}

// Read one line as typed, with the names the team's code uses. Returns
//   { ok: true, stmt }   or   { ok: false, error }   (error = what to fix, in plain words)
// stmt is one of:
//   { op: "blank" }                       { op: "note", text }
//   { op: "straight", mm }                { op: "turn", deg, absolute }
//   { op: "arc", radius, angle }          { op: "motor", port: "C" | "D", speed, deg }
//   { op: "gears", left, right }          { op: "wait", ms }
// and every one that does something may have comment: "the note after it".
export function parseLine(text, names = INTERNAL_NAMES) {
  const raw = String(text ?? "").replace(/[\r\n]+/g, " ").trim();
  if (raw === "") return { ok: true, stmt: { op: "blank" } };
  if (raw.startsWith("#")) return { ok: true, stmt: { op: "note", text: raw.slice(1).trim() } };
  const hash = raw.indexOf("#");
  const comment = hash < 0 ? "" : raw.slice(hash + 1).trim();
  const code = (hash < 0 ? raw : raw.slice(0, hash)).trim().replace(/;$/, "").trim();
  const examples = `${names.robot}.straight(200)`;

  if (/["']/.test(code)) return fail("These lines don't use quote marks. Put a note after a # instead.");
  const opens = (code.match(/\(/g) || []).length;
  const closes = (code.match(/\)/g) || []).length;
  if (opens > closes) return fail("This line is missing a closing bracket: )");
  if (closes > opens) return fail("This line has a closing bracket ) too many.");
  const call = /^([A-Za-z_][\w.]*)\s*\((.*)\)$/.exec(code);
  if (!call) {
    if (/^[A-Za-z_][\w.]*$/.test(code)) return fail(`Add brackets after it, like ${examples}`);
    return fail(`RunForge can't read this line. A move looks like ${examples}`);
  }
  const [, callee, inside] = call;
  const args = readArgs(inside);
  if (typeof args === "string") return fail(args);
  const done = (stmt) => ({ ok: true, stmt: comment ? { ...stmt, comment } : stmt });
  const dot = callee.lastIndexOf(".");
  const owner = dot < 0 ? "" : callee.slice(0, dot);
  const verb = dot < 0 ? callee : callee.slice(dot + 1);

  if (verb === "straight" || verb === "turn" || verb === "arc") {
    if (owner !== names.robot) return fail(`The robot is called ${names.robot} here: ${names.robot}.${verb}(...)`);
    if (verb === "straight") {
      const example = `${names.robot}.straight(200)`;
      const got = numbers(args, [["distance", "how many mm to drive", 5000]], example);
      if (got.error) return fail(got.error);
      const bad = extra(args, got.used, [], example);
      if (bad) return fail(bad);
      return done({ op: "straight", mm: got.values.distance });
    }
    if (verb === "turn") {
      const example = `${names.robot}.turn(90, absolute=True)`;
      const got = numbers(args, [["angle", "how many degrees to turn", 3600]], example);
      if (got.error) return fail(got.error);
      const bad = extra(args, got.used, ["absolute"], example);
      if (bad) return fail(bad);
      const flag = args.named.absolute;
      if (flag !== undefined && flag !== "True" && flag !== "False") return fail("absolute= is True or False, with a capital letter.");
      return done({ op: "turn", deg: got.values.angle, absolute: flag === "True" });
    }
    const example = `${names.robot}.arc(radius=150, angle=45)`;
    if ("distance" in args.named) return fail(`RunForge's arcs use angle=, like ${example}`);
    const got = numbers(args, [["radius", "the radius of the curve in mm", 5000], ["angle", "how many degrees to drive round", 3600]], example);
    if (got.error) return fail(got.error);
    const bad = extra(args, got.used, [], example);
    if (bad) return fail(bad);
    if (got.values.radius === 0) return fail("An arc's radius can't be 0. To turn on the spot, use turn().");
    return done({ op: "arc", radius: got.values.radius, angle: got.values.angle });
  }

  if (verb === "run_angle") {
    const port = owner === names.C ? "C" : owner === names.D ? "D" : null;
    const example = `${names.D}.run_angle(200, 90)`;
    if (!port) return fail(`The attachment motors are called ${names.D} and ${names.C} here, like ${example}`);
    const got = numbers(args, [["speed", "the speed", 2000], ["rotation_angle", "how many degrees to turn", 36000]], example);
    if (got.error) return fail(got.error);
    const bad = extra(args, got.used, [], example);
    if (bad) return fail(bad);
    if (got.values.speed <= 0) return fail("The speed has to be more than 0. To turn the other way, make the degrees negative.");
    return done({ op: "motor", port, speed: got.values.speed, deg: got.values.rotation_angle });
  }

  if (callee === names.gears) {
    const example = `${names.gears}(left=[12, 36])`;
    if (args.positional.length) return fail(`Say which side the gears are on, like ${example}`);
    const stmt = { op: "gears", left: null, right: null };
    for (const [name, value] of Object.entries(args.named)) {
      if (name !== "left" && name !== "right") return fail(`Gears go on left= or right=, like ${example}`);
      if (value === "None") continue;
      const list = gearsList(value, name);
      if (typeof list === "string") return fail(list);
      stmt[name] = list;
    }
    return done(stmt);
  }

  if (callee === "wait") {
    const example = "wait(500)";
    const got = numbers(args, [["time", "how many milliseconds to wait", 30000]], example);
    if (got.error) return fail(got.error);
    const bad = extra(args, got.used, [], example);
    if (bad) return fail(bad);
    if (got.values.time < 0) return fail("The robot can't wait less than 0 milliseconds.");
    return done({ op: "wait", ms: got.values.time });
  }

  return fail(
    `RunForge can step through straight, turn, arc, run_angle, ${names.gears} and wait lines. It doesn't know "${callee}".`,
  );
}

const pyList = (value) => (Array.isArray(value) ? "[" + value.map(pyList).join(", ") + "]" : String(value));

// A line written the one standard way, with the names given.
export function renderLine(stmt, names = INTERNAL_NAMES) {
  let code;
  if (stmt.op === "blank") return "";
  if (stmt.op === "note") return stmt.text ? "# " + stmt.text : "#";
  if (stmt.op === "straight") code = `${names.robot}.straight(${stmt.mm})`;
  else if (stmt.op === "turn") code = `${names.robot}.turn(${stmt.deg}${stmt.absolute ? ", absolute=True" : ""})`;
  else if (stmt.op === "arc") code = `${names.robot}.arc(radius=${stmt.radius}, angle=${stmt.angle})`;
  else if (stmt.op === "motor") code = `${names[stmt.port]}.run_angle(${stmt.speed}, ${stmt.deg})`;
  else if (stmt.op === "gears") {
    const parts = [];
    if (stmt.left) parts.push(`left=${pyList(stmt.left)}`);
    if (stmt.right) parts.push(`right=${pyList(stmt.right)}`);
    code = `${names.gears}(${parts.join(", ")})`;
  } else if (stmt.op === "wait") code = `wait(${stmt.ms})`;
  else throw new Error(`unknown statement ${stmt.op}`);
  return stmt.comment ? `${code}  # ${stmt.comment}` : code;
}

// A stored line (RunForge's own names) as the team's code shows it.
export function displayLine(line, names) {
  if (names.robot === INTERNAL_NAMES.robot && names.C === INTERNAL_NAMES.C && names.D === INTERNAL_NAMES.D && names.gears === INTERNAL_NAMES.gears) {
    return line;
  }
  const parsed = parseLine(line, INTERNAL_NAMES);
  return parsed.ok ? renderLine(parsed.stmt, names) : line;
}

// Does this line make the hub do something (not a note, not empty)?
export const isCodeLine = (line) => line.trim() !== "" && !line.trim().startsWith("#");

const gearsWire = (gears) => (gears ? trains(gears).map((t) => t.join(",")).join("/") : "-");

// What to send the debug program for this line (a list of words), or null for a note
// or an empty line.
export function wireCommand(stmt) {
  switch (stmt.op) {
    case "straight":
      return ["F", stmt.mm];
    case "turn":
      return [stmt.absolute ? "H" : "T", stmt.deg];
    case "arc":
      return ["R", stmt.radius, stmt.angle];
    case "motor":
      return ["A", stmt.port, stmt.speed, stmt.deg];
    case "gears":
      return ["GG", gearsWire(stmt.left), gearsWire(stmt.right)];
    case "wait":
      return ["W", stmt.ms];
    default:
      return null;
  }
}

// Two lines in a row that are the same kind of move add up to one, the way stepsCode()
// merges a run of moves: straight + straight, one absolute turn after another (the
// second one wins), the same motor at the same speed. Lines are in RunForge's own names.
// Returns undefined when they don't merge, "" when they cancel out (200 then -200), or
// the one line they make.
export function mergeLines(before, after) {
  const a = parseLine(before, INTERNAL_NAMES);
  const b = parseLine(after, INTERNAL_NAMES);
  if (!a.ok || !b.ok || a.stmt.op !== b.stmt.op) return undefined;
  const [x, y] = [a.stmt, b.stmt];
  if (x.op === "straight") {
    const mm = x.mm + y.mm;
    return mm === 0 ? "" : renderLine({ ...x, mm });
  }
  if (x.op === "turn" && x.absolute && y.absolute) return renderLine({ ...x, deg: y.deg });
  if (x.op === "motor" && x.port === y.port && x.speed === y.speed) {
    const deg = x.deg + y.deg;
    return deg === 0 ? "" : renderLine({ ...x, deg });
  }
  return undefined;
}

// ---------------------------------------------------------------- changing a number

// The numbers a kid may change, per kind of line: [the statement's field, its unit].
const FIELDS = {
  straight: [["mm", "mm"]],
  turn: [["deg", "deg"]],
  arc: [["radius", "mm"], ["angle", "deg"]],
  motor: [["speed", "speed"], ["deg", "deg"]],
  wait: [["ms", "ms"]],
};

// Where those numbers are in a line as shown: [{ start, end, value, unit }], in order.
// (Gears are picked in the app, not typed, so a set_gears line has none.)
export function lineNumbers(text, names = INTERNAL_NAMES) {
  const parsed = parseLine(text, names);
  const fields = parsed.ok && FIELDS[parsed.stmt.op];
  if (!fields) return [];
  const hash = text.indexOf("#");
  const stop = hash < 0 ? text.length : hash;
  const number = /-?\d+/g;
  number.lastIndex = text.indexOf("(");
  const found = [];
  for (let m; found.length < fields.length && (m = number.exec(text)) && m.index < stop; ) {
    found.push({ start: m.index, end: m.index + m[0].length, value: Number(m[0]), unit: fields[found.length][1] });
  }
  return found;
}

// Change number n of a line: { ok: true, line } or { ok: false, error } saying what to
// type instead. value is a number, or the text a kid typed.
export function setLineNumber(text, n, value, names = INTERNAL_NAMES) {
  const parsed = parseLine(text, names);
  const fields = parsed.ok && FIELDS[parsed.stmt.op];
  if (!fields || !fields[n]) return fail("That number can't be changed.");
  const typed = String(value ?? "").trim();
  if (typed === "") return fail("Type a whole number, like 200.");
  if (!/^[+-]?[\d.]+$/.test(typed)) return fail(`"${typed}" isn't a number. Type a whole number, like 200.`);
  // Written into the line and read back, so it gets the same checks as any line.
  const checked = parseLine(renderLine({ ...parsed.stmt, [fields[n][0]]: typed }, names), names);
  return checked.ok ? { ok: true, line: renderLine(checked.stmt, names) } : checked;
}

// ---------------------------------------------------------------- arcs from step code

const SPOT = /^spot \d+(?:: (.*))?$/;

// The step code read back as moves (see codegen.js), so arcCode() can smooth it: where
// each line leaves the robot comes from simulate(). "# spot 2: bridge" notes are the
// must-hit spots. Lines are in RunForge's own names. Returns { moves, end }.
export function movesFromLines(lines) {
  const ends = simulate(lines).lineEnds;
  const moves = [];
  let gears = { C: null, D: null };
  let before = [0, 0, 0];
  lines.forEach((line, i) => {
    const parsed = parseLine(line);
    const stmt = parsed.ok ? parsed.stmt : { op: "blank" };
    const pose = ends[i];
    if (stmt.op === "straight") moves.push(["F", stmt.mm, pose.slice()]);
    else if (stmt.op === "turn") moves.push(["T", pose[2], before[2]]);
    else if (stmt.op === "motor") moves.push(["M", stmt.port, stmt.deg, pose.slice(), stmt.speed, { ...gears }]);
    else if (stmt.op === "gears") {
      // "left: lift arm, right: crane" after the line says what the gears are called
      const called = Object.fromEntries((stmt.comment || "").split(", ").map((part) => part.split(": ")));
      const on = (side) => (stmt[side] ? { name: called[side] || "gears", gears: stmt[side] } : null);
      gears = { C: on("right"), D: on("left") };
    } else if (stmt.op === "note") {
      const spot = SPOT.exec(stmt.text);
      moves.push(spot ? ["P", pose.slice(), spot[1] || ""] : ["#", stmt.text]);
    }
    before = pose;
  });
  return { moves, end: before };
}

// ---------------------------------------------------------------- a line in motion

// About how long the hub takes over a line, in ms, at the speeds given ({ mm, deg }:
// mm/s and deg/s, with the acceleration programs.js sets: twice the speed, a second).
// It speeds up, cruises and slows down, so a short move never reaches full speed. The
// map uses it to drive the robot along the line while the hub is doing it, and the
// pretend hub to take as long as a real one would.
export function moveTime(stmt, speed) {
  const ramp = (amount, top) => {
    const d = Math.abs(amount);
    const a = 2 * top;
    return 1000 * (d < (top * top) / a ? 2 * Math.sqrt(d / a) : d / top + top / a);
  };
  switch (stmt.op) {
    case "straight":
      return ramp(stmt.mm, speed.mm);
    case "turn":
      return ramp(stmt.absolute ? stmt.swing ?? stmt.deg : stmt.deg, speed.deg);
    case "arc":
      return ramp((stmt.radius * stmt.angle * Math.PI) / 180, speed.mm);
    case "motor":
      return (Math.abs(stmt.deg) / stmt.speed) * 1000;
    case "wait":
      return stmt.ms;
    default:
      return 0;
  }
}

// The heading equal to target (give or take whole turns) nearest to current: an
// absolute turn goes the short way round.
export function nearestHeading(target, current) {
  let angle = target;
  while (angle - current > 180) angle -= 360;
  while (angle - current < -180) angle += 360;
  return angle;
}

// Line i of the code as it is being driven: { from, to, ms, at(fraction) }, where
// at(0..1) is the pose [x, y, heading] that far along the line's own shape (a straight,
// a turn on the spot, an arc) and ms is about how long the hub takes over it. Lines are
// in RunForge's own names. null for a line that isn't there.
export function lineMotion(lines, i, speed) {
  if (!(i >= 0 && i < lines.length)) return null;
  const ends = simulate(lines.slice(0, i + 1)).lineEnds;
  const from = i ? ends[i - 1] : [0, 0, 0];
  const to = ends[i];
  const parsed = parseLine(lines[i]);
  const stmt = parsed.ok ? parsed.stmt : { op: "blank" };
  const head = lines.slice(0, i);
  // The pose after the lines before it and this much of the line, by replaying it.
  const part = (line) => simulate([...head, line]).lineEnds[i];
  let at = () => to.slice();
  let swing = 0;
  if (stmt.op === "straight") {
    at = (f) => part(renderLine({ ...stmt, comment: "", mm: stmt.mm * f }));
  } else if (stmt.op === "arc") {
    at = (f) => part(renderLine({ ...stmt, comment: "", angle: stmt.angle * f }));
  } else if (stmt.op === "turn") {
    swing = stmt.absolute ? nearestHeading(stmt.deg, from[2]) - from[2] : stmt.deg;
    at = (f) => [from[0], from[1], from[2] + swing * f];
  }
  const clamp = (f) => Math.max(0, Math.min(1, f));
  return { from, to, ms: moveTime({ ...stmt, swing }, speed), at: (f) => at(clamp(f)) };
}
