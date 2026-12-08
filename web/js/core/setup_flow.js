// The first-run setup without a screen. The hub runs the setup program (programs.js,
// "# runforge:setup"); SetupProbe sends it one command at a time and waits for the
// answer. The pure helpers below turn the team's answers ("the left wheel rolled
// forward") into a draft setup.
//
// How it goes, roughly: start() finds the ports with a motor; wiggle() turns each one a
// little, clockwise, and the team says what moved; buildDrive() makes a drive base from
// the answers; straight(calibrationDrive(units)) and turn(TURN_DEG) let the team measure
// how far it really went, for calibratedWheel() / calibratedAxle() in config.js (the
// turn is answered with a dial: turnTotal() below); finish() ends the program.

import { setupProbeProgram } from "./programs.js";
import { MM_PER_INCH, fmtLength } from "./units.js";

const ABBREVIATION = { clockwise: "cw", counterclockwise: "ccw" };

export class SetupProbe {
  constructor(hub) {
    this.hub = hub;
    this.ports = [];
    this.errors = []; // anything the hub printed that wasn't an answer (a traceback, say)
    this._waiter = null; // the one command waiting for its answer
    this._starting = false;
    this._off = [
      hub.on("line", (line) => this._line(line)),
      hub.on("running", (running) => {
        // (while uploading, a "stopped" is the OLD program's, not this one's)
        if (!running && !this._starting) this._fail(new Error("The setup program stopped on the hub. Start the setup again."));
      }),
      hub.on("disconnect", () => this._fail(new Error("Lost the hub! Turn it on (blinking blue) and connect again."))),
    ];
  }

  // Stop listening to the hub (finish() does this too).
  close() {
    for (const off of this._off) off();
    this._off = [];
    this._fail(new Error("The setup was closed."));
  }

  _line(line) {
    const word = line.trim();
    if (this._waiter && this._waiter.match(word)) return;
    const expected = ["PROGRAM", "PORTS", "SETUP READY", "OK", "AT ", "DONE"].some((w) => word.startsWith(w));
    if (word && !expected && !word.includes("program was stopped")) {
      this.errors.push(line);
      this.errors.splice(0, Math.max(0, this.errors.length - 15));
    }
  }

  _fail(error) {
    const waiter = this._waiter;
    if (waiter) waiter.reject(error);
  }

  // Wait for the hub's answer: match(word) returns undefined for "not mine", or the
  // value to resolve with. An "ERR ..." line rejects.
  _expect(match, ms, what) {
    if (this._waiter) return Promise.reject(new Error("The hub is still busy with the last step."));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(reject, new Error(`The hub didn't answer in time (${what}). Is it still on?`)), ms);
      const finish = (fn, value) => {
        clearTimeout(timer);
        if (this._waiter === waiter) this._waiter = null;
        fn(value);
      };
      const waiter = {
        match: (word) => {
          if (word.startsWith("ERR")) {
            finish(reject, new Error(`The hub couldn't do that (${what}): ${word.slice(3).trim() || "no reason given"}.`));
            return true;
          }
          const value = match(word);
          if (value === undefined) return false;
          finish(resolve, value);
          return true;
        },
        reject: (error) => finish(reject, error),
      };
      this._waiter = waiter;
    });
  }

  // Send a command and wait for its answer.
  async _ask(text, match, ms, what) {
    const answer = this._expect(match, ms, what);
    try {
      await this.hub.writeLine(text);
    } catch (e) {
      this._fail(new Error(`Couldn't send to the hub (${e.message}).`));
    }
    return answer;
  }

  // Send the setup program; resolves with the port letters that have a motor.
  async start() {
    let ports = null;
    const ready = this._expect(
      (word) => {
        if (word.startsWith("PORTS")) {
          ports = word.slice(5).trim().split("").filter((c) => /[A-F]/.test(c));
          return undefined; // keep waiting for SETUP READY
        }
        return word === "SETUP READY" ? true : undefined;
      },
      30000,
      "starting the setup program",
    );
    this._starting = true;
    try {
      await this.hub.run(setupProbeProgram());
    } catch (e) {
      this._fail(e);
    } finally {
      this._starting = false;
    }
    await ready;
    this.ports = ports || [];
    return this.ports;
  }

  // Turn the motor on that port, clockwise (negative degrees = the other way).
  async wiggle(port, degrees = 180) {
    await this._ask(`W ${port} ${Math.trunc(degrees)}`, (w) => (w === "OK" ? true : undefined), 5000, `turning port ${port}`);
  }

  // Build the drive base from the setup's drive object. Throws if the hub can't.
  async buildDrive(drive) {
    const words = [
      "D",
      drive.left.port,
      ABBREVIATION[drive.left.direction] || "cw",
      drive.right.port,
      ABBREVIATION[drive.right.direction] || "cw",
      drive.wheelDiameter,
      drive.axleTrack,
    ];
    await this._ask(words.join(" "), (w) => (w === "OK" ? true : undefined), 5000, "building the drive base");
  }

  static _at(word) {
    if (!word.startsWith("AT ")) return undefined;
    const [, distance, angle] = word.split(/\s+/);
    return { distance: parseFloat(distance), angle: parseFloat(angle) };
  }

  // Drive straight; resolves with what the wheels counted: {distance, angle}.
  async straight(mm) {
    const ms = Math.max(15000, (Math.abs(mm) / 150) * 1000 * 3);
    return this._ask(`F ${Math.trunc(mm)}`, SetupProbe._at, ms, "driving straight");
  }

  // Turn in place; resolves with what the wheels counted: {distance, angle}.
  async turn(deg) {
    const ms = Math.max(15000, (Math.abs(deg) / 1440) * 40000);
    return this._ask(`T ${Math.trunc(deg)}`, SetupProbe._at, ms, "turning");
  }

  // End the setup program. Fine if it has already ended.
  async finish() {
    try {
      if (this.hub.connected && this.hub.running) {
        await this._ask("Q", (w) => (w === "DONE" ? true : undefined), 5000, "finishing");
      }
    } catch {
      // it stopped on its own, or the hub went away: either way it's finished
    } finally {
      for (const off of this._off) off();
      this._off = [];
    }
  }
}

// ---------------------------------------------------------------- the team's answers

const copy = (value) => JSON.parse(JSON.stringify(value));

// A draft to start the setup from: everything from the current setup except which motor
// is where, which the wiggles find out.
export function newDraft(config) {
  const draft = copy(config);
  draft.drive.left = null;
  draft.drive.right = null;
  draft.attachments = { left: null, right: null };
  return draft;
}

// Where each answer puts the port. A wiggle turns the motor clockwise, so a wheel that
// rolled forward has direction "clockwise" and one that rolled backward
// "counterclockwise". Attachments start as clockwise = "up"; flipAttachment() fixes that.
const ROLES = {
  "left-forward": ["drive", "left", "clockwise"],
  "left-backward": ["drive", "left", "counterclockwise"],
  "right-forward": ["drive", "right", "clockwise"],
  "right-backward": ["drive", "right", "counterclockwise"],
  "attachment-left": ["attachments", "left", "clockwise"],
  "attachment-right": ["attachments", "right", "clockwise"],
};

function clearPort(draft, port) {
  for (const group of ["drive", "attachments"]) {
    for (const side of ["left", "right"]) {
      if (draft[group][side] && draft[group][side].port === port) draft[group][side] = null;
    }
  }
}

// The team says what moved when `port` turned. Returns a new draft: a port has one job,
// and a job has one port (giving a job to a new port takes it off the old one).
export function applyWiggleAnswer(draft, port, answer) {
  const next = copy(draft);
  next.attachments = next.attachments || { left: null, right: null };
  clearPort(next, port);
  const role = ROLES[answer];
  if (role) {
    const [group, side, direction] = role;
    next[group][side] = { port, direction };
  }
  return next;
}

const flip = (direction) => (direction === "clockwise" ? "counterclockwise" : "clockwise");

// The arm went the wrong way for "up".
export function flipAttachment(draft, side) {
  const next = copy(draft);
  const arm = next.attachments && next.attachments[side];
  if (arm) arm.direction = flip(arm.direction);
  return next;
}

// The check drive went backward: both wheels were the wrong way round.
export function flipBothDrive(draft) {
  const next = copy(draft);
  for (const side of ["left", "right"]) if (next.drive[side]) next.drive[side].direction = flip(next.drive[side].direction);
  return next;
}

// The check turn went the wrong way: left and right are swapped.
export function swapDriveSides(draft) {
  const next = copy(draft);
  [next.drive.left, next.drive.right] = [next.drive.right, next.drive.left];
  return next;
}

// Both wheels found, on different ports: the drive base can be built.
export function driveReady(draft) {
  const { left, right } = draft.drive;
  return Boolean(left && right && left.port && right.port && left.port !== right.port);
}

// The next port to wiggle: the first one not asked about yet, or null when every port
// has been asked about or every job already has a motor.
export function nextPortToWiggle(ports, draft, asked = []) {
  const done = new Set(asked);
  const arms = draft.attachments || {};
  if (driveReady(draft) && arms.left && arms.right) return null;
  return ports.find((p) => !done.has(p)) ?? null;
}

// ---------------------------------------------------------------- the browser

// Why this browser can't drive a robot, or null when it can: "mobile" (a phone or a
// tablet: no keyboard for the arrow keys, and no Web Bluetooth on an iPad at all) or
// "bluetooth" (no Web Bluetooth: Safari, Firefox). nav is navigator, handed in for the tests.
export function browserProblem(nav = globalThis.navigator) {
  if (!nav) return "bluetooth";
  const ua = String(nav.userAgent || "");
  const iPad = /Macintosh/.test(ua) && Number(nav.maxTouchPoints) > 1; // iPadOS calls itself a Mac
  if (nav.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod|Mobile/.test(ua) || iPad) return "mobile";
  if (!nav.bluetooth) return "bluetooth";
  return null;
}

// ---------------------------------------------------------------- calibration

// How far the wheel-size drive goes, in mm: 500 mm, or a round 20 inches (508 mm) for a
// team that measures in inches, so the tape measure has a round number to check against.
export function calibrationDrive(units) {
  return units === "in" ? 20 * MM_PER_INCH : 500;
}

// The turn check: the robot spins 4 whole turns to the right and should end up facing
// the way it started.
export const TURN_DEG = 1440;

// Where it ended up, as the team shows it on the dial: the way it faces now, in degrees
// clockwise from the way it started, -180..180 (minus = it stopped short of 4 turns, plus
// = it went past). Two answers can face the same way (half a turn short and half a turn
// past), so the sign is the team's: the dial and the buttons keep it.
//
// count is the answer to "did it do all 4 turns?", asked when the wheel spacing has never
// been measured (then it could be off by more than half a turn):
//   "about"  4 turns, give or take: the dial says how much
//   "short"  it stopped before finishing the 4th turn: an angle "past" means past the 3rd
//   "more"   it carried on into a 5th: an angle "short" means short of the 5th
// Returns how far it really turned, in degrees.
export function turnTotal(angle, count = "about") {
  const a = Math.max(-180, Math.min(180, Number(angle) || 0));
  if (count === "short" && a > 0) return TURN_DEG + a - 360;
  if (count === "more" && a < 0) return TURN_DEG + a + 360;
  return TURN_DEG + a;
}

// The dial's angle in words: "back where it started", "20° short", "a quarter turn past".
export function facingWords(angle) {
  const a = Math.round(Number(angle) || 0);
  if (a === 0) return "back where it started";
  const way = a < 0 ? "short" : "past";
  const size = Math.abs(a);
  if (size === 90) return `a quarter turn ${way}`;
  if (size === 180) return `half a turn ${way}`;
  return `${size}° ${way}`;
}

// A size before and after a calibration, for people: { same, before, after } as text in
// the team's units. same = it didn't change at the precision shown (55.98 -> 56 is the
// same); a change shows with enough decimals to see it (2.20 in -> 2.17 in).
export function sizeChange(beforeMm, afterMm, units) {
  const show = (mm, d) => (units === "in" ? fmtLength(mm, "in", { decimals: d }) : `${Number(mm.toFixed(d))} mm`);
  const d = units === "in" ? 2 : 1; // the setup keeps sizes to 0.1 mm; 0.01 in is finer than that
  const before = show(beforeMm, d);
  const after = show(afterMm, d);
  return { same: before === after, before, after };
}
