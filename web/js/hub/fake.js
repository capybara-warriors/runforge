// A pretend hub, for trying the app without a robot (and for the tests). It has the
// same methods and events as the real one. It can't run MicroPython, so it looks at
// the marker comment on the program's first line and acts out what that program
// would print, the way the terminal app's FakeHub does.
//
// It still compiles every program first, so a program with a mistake in it fails
// here just as it would on a real hub.

import { moveTime } from "../core/lines.js";
import { HubBase, compileForHub } from "./base.js";

const encoder = new TextEncoder();

export class FakeHub extends HubBase {
  // delayScale: 1 = moves take about as long as on a robot, 0 = no waiting (tests).
  // Even at 0 every reply comes a moment later, never during the call that caused it,
  // because that's how a real hub behaves and the app must cope with it.
  constructor({ delayScale = 1 } = {}) {
    super();
    this.isFake = true;
    this._scale = delayScale;
    this._program = null; // the program "running" now: { alive, inbox, wake }
    // How the pretend robot's drive moves land, to try the app's landing rule (tests):
    //   short   { mm, deg }: every move stops this far short of its target and holds there,
    //           the way a real one stops inside the drive base's tolerance (gear lash,
    //           friction). The target stays the reference: the next move starts from it.
    //   blocked true: a move gets stuck (a wall) after 40% of the way. With the arrow keys'
    //           S ... 1 it says STALLED and holds where it is; the target is lost.
    this.landing = { short: { mm: 0, deg: 0 }, blocked: false };
  }

  _wait(ms) {
    const t = ms * this._scale;
    return new Promise((resolve) => setTimeout(resolve, t > 0 ? t : 0));
  }

  async connect() {
    if (this.connected) return;
    await this._wait(300);
    this.name = "pretend hub";
    this.running = false;
    this.connected = true;
  }

  async disconnect() {
    this._kill();
    this.connected = false;
    this.running = false;
  }

  // Pretend the Bluetooth link dropped (hub switched off, out of range), so the app's
  // "lost the hub" screen can be tried without a robot.
  drop() {
    this._kill();
    this._lost();
  }

  async stop() {
    this._requireConnected();
    await this._wait(0);
    // Like the real hub: the command is taken at once, the "stopped" report comes a
    // moment later.
    const program = this._program;
    if (program) this._wait(20).then(() => this._end(program));
  }

  async writeLine(text) {
    this._requireConnected();
    await this._wait(0);
    const program = this._program;
    if (!program) return; // no program running: a real hub throws the text away too
    program.inbox.push(String(text));
    program.wake?.();
  }

  async run(source) {
    this._requireConnected();
    await this.halt();
    const bytes = await compileForHub(source);
    this._requireConnected();
    // Pretend to send it in pieces, so the progress bar has something to show.
    const pieces = Math.max(1, Math.ceil(bytes.length / 500));
    this._emit("progress", 0);
    for (let i = 1; i <= pieces; i++) {
      await this._wait(15);
      this._requireConnected();
      this._emit("progress", i / pieces);
    }
    const program = { alive: true, inbox: [], wake: null };
    this._program = program;
    this._setRunning(true);
    this._play(program, source).catch((e) => {
      console.error("pretend hub program failed:", e);
      this._end(program);
    });
  }

  // --- the program "running" on the pretend hub --------------------------------

  _kill() {
    const program = this._program;
    if (!program) return;
    program.alive = false;
    program.wake?.();
    this._program = null;
  }

  // The program ended: by itself, by Q, or by stop().
  _end(program) {
    if (this._program !== program) return;
    this._kill();
    this._setRunning(false);
  }

  // Print a line, through the same line-cutting as the real hub's output.
  _say(program, line) {
    if (this._program === program) this._stdout(encoder.encode(line + "\n"));
  }

  _sim(program, text) {
    if (this._program === program) this._emit("sim", text);
  }

  // Wait ms (scaled); false if the program was stopped meanwhile.
  async _pause(program, ms) {
    await this._wait(ms);
    return program.alive;
  }

  // The next line typed into the program, or null once it has ended.
  async _nextLine(program) {
    while (program.alive) {
      if (program.inbox.length) return program.inbox.shift();
      await new Promise((resolve) => (program.wake = resolve));
      program.wake = null;
    }
    return null;
  }

  async _play(program, source) {
    if (!(await this._pause(program, 50))) return; // the hub takes a moment to start
    const marker = source.split("\n", 1)[0].trim();
    if (marker.startsWith("# runforge:debug")) await this._drive(program);
    else if (marker.startsWith("# runforge:setup")) await this._setup(program);
    else await this._pause(program, 200); // some other program: it prints nothing and ends
    this._end(program);
  }

  // --- # runforge:debug -----------------------------------------------------------

  // A perfect robot, except that the gyro never lands on whole degrees. Prints what
  // the real program prints, in the same number format; a move takes about as long as
  // it would on a robot at the speed last set.
  async _drive(program) {
    let speed = [350, 350]; // mm/s and deg/s, as the S command sets them
    // A move takes as long as it would on a robot (the same sum the map uses to drive
    // the robot along the line), and never no time at all.
    const took = (stmt) => Math.max(60, moveTime(stmt, { mm: speed[0], deg: speed[1] }));
    // The drive base's targets (what it holds and starts the next move from), and how
    // far the robot really is from them. The gyro never lands on whole degrees: each
    // relative turn comes out 1.3% more on the gyro, and an absolute one 0.3 degrees past.
    let target = { distance: 0, heading: 0 };
    let off = { distance: 0, heading: 0 }; // the robot is at target + off
    let gyro = 0; // what the gyro adds to the heading
    let jogging = false; // S ... 1: the arrow keys drive
    const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
    const gear = { C: 1, D: 1 }; // motor turns per arm turn
    const motor = { C: 0, D: 0 }; // motor degrees
    const zero = { C: 0, D: 0 }; // the motor angle where the arm reads 0
    let battery = 7850;

    this._say(program, "CALIBRATING");
    if (!(await this._pause(program, 1200))) return;
    this._say(program, "BAT 7900");
    this._say(program, "TOL 13 13");
    this._say(program, "DEBUG READY");

    for (;;) {
      const line = await this._nextLine(program);
      if (line === null) return;
      const cmd = line.trim().split(/\s+/);
      if (!cmd[0]) continue;
      const n1 = Number(cmd[1]) || 0;
      const n2 = Number(cmd[2]) || 0;
      // The move takes a moment: longer for a bigger one.
      let ms = 100;
      if (cmd[0] === "F") ms = took({ op: "straight", mm: n1 });
      else if (cmd[0] === "T") ms = took({ op: "turn", deg: n1 });
      else if (cmd[0] === "H") ms = took({ op: "turn", deg: nearest(n1, target.heading) - target.heading });
      else if (cmd[0] === "R") ms = took({ op: "arc", radius: n1, angle: n2 });
      else if (cmd[0] === "A") ms = took({ op: "motor", speed: Math.abs(n2) || 200, deg: Number(cmd[3]) || 0 });
      else if (cmd[0] === "W") ms = Math.max(0, n1);
      else if (cmd[0] === "S" || cmd[0] === "X" || cmd[0] === "N") ms = 20; // (N starts the song: it can't be heard here)
      if (!(await this._pause(program, ms))) return;
      if (cmd[0] === "Q") {
        this._say(program, "DONE");
        return;
      }
      const port = cmd[1];
      const isArm = port === "C" || port === "D";
      const { short, blocked } = this.landing;
      const drive = (dd, dh, gyroAfter) => {
        // a move from the targets (the drive base starts each move from them)
        const was = { distance: target.distance + off.distance, heading: target.heading + gyro + off.heading };
        target = { distance: target.distance + dd, heading: target.heading + dh };
        gyro = gyroAfter;
        if (blocked) {
          // stuck 40% of the way: holds where it really is, which is the new target
          const now = { distance: was.distance + 0.4 * dd, heading: was.heading + 0.4 * dh };
          target = { distance: now.distance, heading: now.heading - gyro };
          off = { distance: 0, heading: 0 };
          if (jogging) this._say(program, "STALLED");
        } else {
          off = { distance: dd ? -sign(dd) * short.mm : off.distance, heading: dh ? -sign(dh) * short.deg : off.heading };
        }
      };
      if (cmd[0] === "F") {
        drive(n1, 0, gyro);
      } else if (cmd[0] === "T") {
        drive(0, n1, gyro + n1 * 0.013);
      } else if (cmd[0] === "H") {
        // turn(n, absolute=True): the shortest way round to heading n, give or take
        drive(0, nearest(n1, target.heading) - target.heading, 0.3);
      } else if (cmd[0] === "R") {
        // arc(radius, angle): + radius curves right, - angle drives it backwards
        drive((Math.abs(n1) * n2 * Math.PI) / 180, (n1 > 0 ? 1 : -1) * n2, gyro);
      } else if (cmd[0] === "S") {
        if (n1 > 0 && n2 > 0) speed = [n1, n2];
        jogging = cmd[3] === "1";
      } else if (cmd[0] === "X") {
        // let go of the wheels: no targets any more, the robot is where it is
        target = { distance: target.distance + off.distance, heading: target.heading + off.heading };
        off = { distance: 0, heading: 0 };
      } else if (cmd[0] === "GG") {
        // set_gears(left, right): both motors are made again
        for (const [p, text] of [["D", cmd[1]], ["C", cmd[2]]]) {
          gear[p] = ratio(gearsFromText(text || "-"));
          zero[p] = motor[p] - 77 * gear[p];
        }
      } else if (cmd[0] === "A" && isArm) {
        motor[port] += (Number(cmd[3]) || 0) * gear[port];
      } else if (cmd[0] === "G" && isArm) {
        // Like a real Motor made again with gears: its angle jumps somewhere new.
        gear[port] = ratio(gearsFromText(cmd[2] || "-"));
        zero[port] = motor[port] - 77 * gear[port];
      }
      // (W waits: nothing to work out.)
      const arm = (p) => Math.trunc((motor[p] - zero[p]) / gear[p]);
      const distance = target.distance + off.distance;
      const heading = target.heading + gyro + off.heading;
      this._say(program, `AT ${Math.trunc(distance)} ${pyRound2(heading)} ${arm("C")} ${arm("D")}`);
      this._say(program, `BAT ${battery}`);
      battery = Math.max(7400, battery - 1);
    }
  }

  // --- # runforge:setup ----------------------------------------------------------

  async _setup(program) {
    let drive = null; // what D said: { lp, ld, rp, rd, wheel, axle }
    this._say(program, `PORTS ${Object.keys(ROBOT).join("")}`);
    this._say(program, "SETUP READY");
    const say = (text) => this._say(program, text);
    const sim = (text) => this._sim(program, text);

    for (;;) {
      const line = await this._nextLine(program);
      if (line === null) return;
      const cmd = line.trim().split(/\s+/);
      if (!cmd[0]) continue;

      if (cmd[0] === "Q") {
        say("DONE");
        return;
      }

      if (cmd[0] === "W") {
        const port = (cmd[1] || "").toUpperCase();
        const deg = Number(cmd[2]) || 0;
        if (!ROBOT[port]) {
          sim(`Nothing is plugged into port ${port} on the pretend robot.`);
          say(`ERR no motor on port ${port}`);
          continue;
        }
        if (!(await this._pause(program, 300))) return;
        sim(describeMotorTurn(port, deg));
        say("OK");
        continue;
      }

      if (cmd[0] === "D") {
        const result = parseDrive(cmd.slice(1));
        if (typeof result === "string") {
          say(`ERR ${result}`);
        } else {
          drive = result;
          say("OK");
        }
        continue;
      }

      if (cmd[0] === "F" || cmd[0] === "T") {
        if (!drive) {
          say("ERR no drive base yet");
          continue;
        }
        const asked = Number(cmd[1]) || 0;
        if (!(await this._pause(program, Math.min(1500, (Math.abs(asked) / 300) * 1000)))) return;
        sim(cmd[0] === "F" ? describeDrive(drive, asked) : describeTurn(drive, asked));
        // The hub only knows what its motors did, so it reports what it was asked for.
        say(cmd[0] === "F" ? `AT ${Math.trunc(asked)} 0` : `AT 0 ${Math.trunc(asked)}`);
        continue;
      }

      say(`ERR unknown command ${cmd[0]}`);
    }
  }
}

// --- the pretend robot used by the setup ---------------------------------------------

// What is plugged in where. A drive wheel's `forward` is the way its motor turns when
// the robot drives forward: the left one counterclockwise, the right one clockwise,
// because the two motors face opposite ways.
const ROBOT = {
  A: { kind: "wheel", side: "LEFT", forward: "ccw" },
  B: { kind: "wheel", side: "RIGHT", forward: "cw" },
  C: { kind: "arm", side: "RIGHT" },
  D: { kind: "arm", side: "LEFT" },
};

// The pretend wheels are a little smaller than the 56 mm printed on the tire and the
// wheels a little closer together than 112 mm, like real ones always are, so with
// those numbers it drives 98.4% of the way and turns 99% of the way. That gives
// calibration something to correct. Tell it the right sizes and it comes out exact.
const TRUE_WHEEL = 56 * 0.984;
const TRUE_AXLE = (112 * 0.984) / 0.99;

function direction(word) {
  const w = String(word).toLowerCase();
  if (w === "cw" || w === "clockwise") return "cw";
  if (w === "ccw" || w === "counterclockwise" || w === "counterclockwise") return "ccw";
  return null;
}

// "W A 180": positive degrees = clockwise.
function describeMotorTurn(port, deg) {
  const part = ROBOT[port];
  if (deg === 0) return `The pretend robot's motor on port ${port} didn't move.`;
  if (part.kind === "arm") return `The pretend robot's ${part.side} attachment arm moved.`;
  const turned = deg > 0 ? "cw" : "ccw";
  return `The pretend robot's ${part.side} wheel rolled ${turned === part.forward ? "FORWARD" : "BACKWARD"}.`;
}

// "D A ccw B cw 56 112" -> the drive base, or a string saying what's wrong.
function parseDrive(args) {
  if (args.length < 6) return "need: D left-port direction right-port direction wheel axle";
  const [lp, ldWord, rp, rdWord, wheelText, axleText] = args;
  const left = lp.toUpperCase();
  const right = rp.toUpperCase();
  for (const port of [left, right]) if (!ROBOT[port]) return `no motor on port ${port}`;
  if (left === right) return `port ${left} can't be both wheels`;
  const ld = direction(ldWord);
  const rd = direction(rdWord);
  if (!ld || !rd) return "a direction must be cw or ccw";
  const wheel = Number(wheelText);
  const axle = Number(axleText);
  if (!(wheel > 0) || !(axle > 0)) return "wheel and axle must be more than 0";
  return { left, ld, right, rd, wheel, axle };
}

// How far each real wheel rolls (mm, forward = +) when the drive base asks the motor
// it calls "left" for leftMm and the one it calls "right" for rightMm. A motor set the
// wrong way round rolls its wheel backward; one that isn't a wheel at all is reported.
function wheelsRoll(drive, leftMm, rightMm) {
  const roll = { A: 0, B: 0 };
  for (const [port, dir, mm] of [
    [drive.left, drive.ld, leftMm],
    [drive.right, drive.rd, rightMm],
  ]) {
    const part = ROBOT[port];
    if (part.kind !== "wheel") return { notWheel: port };
    roll[port] += mm * (TRUE_WHEEL / drive.wheel) * (part.forward === dir ? 1 : -1);
  }
  const forward = (roll.A + roll.B) / 2; // how far the middle of the robot went
  const turned = ((roll.A - roll.B) / TRUE_AXLE) * (180 / Math.PI); // + = clockwise
  return { forward, turned };
}

const tiny = (x) => Math.abs(x) < 0.5;

function describeDrive(drive, mm) {
  const r = wheelsRoll(drive, mm, mm);
  if (r.notWheel) return `It didn't drive: the motor on port ${r.notWheel} turns an attachment arm, not a wheel.`;
  if (tiny(r.forward) && tiny(r.turned)) return "It didn't move.";
  if (tiny(r.forward)) return "It spun in place instead of driving: one wheel turned the wrong way.";
  const went = Math.round(Math.abs(r.forward));
  const wanted = mm >= 0 ? 1 : -1;
  if (Math.sign(r.forward) === wanted) return `It drove ${mm >= 0 ? "forward" : "backward"}, and really went ${went} mm.`;
  return `It drove ${mm >= 0 ? "BACKWARD instead of forward" : "FORWARD instead of backward"}, ${went} mm.`;
}

function describeTurn(drive, deg) {
  // To turn, each wheel rolls along a circle as wide as the robot thinks it is.
  const arc = (deg * Math.PI * drive.axle) / 360;
  const r = wheelsRoll(drive, arc, -arc);
  if (r.notWheel) return `It didn't turn: the motor on port ${r.notWheel} turns an attachment arm, not a wheel.`;
  if (tiny(r.forward) && tiny(r.turned)) return "It didn't move.";
  if (tiny(r.turned)) {
    return `It drove ${r.forward > 0 ? "forward" : "backward"} instead of turning: one wheel turned the wrong way.`;
  }
  const turned = Math.round(Math.abs(r.turned));
  if (Math.sign(r.turned) === Math.sign(deg)) return `It really turned ${turned}°.`;
  return `It turned the wrong way: ${turned}° to the ${deg > 0 ? "left" : "right"} instead of the ${deg > 0 ? "right" : "left"}.`;
}

// --- reading the program --------------------------------------------------------------

// How many times the motor turns for one turn of the arm: for each gear train, the
// last gear's teeth over the first's (the gears in between just pass it on).
// [12, 36] -> 3; [[12, 28], [12, 20]] -> 28/12 * 20/12; nothing -> 1.
function ratio(gears) {
  if (!Array.isArray(gears) || gears.length === 0) return 1;
  const trains = Array.isArray(gears[0]) ? gears : [gears];
  let r = 1;
  for (const t of trains) if (t.length >= 2 && t[0] > 0) r *= t[t.length - 1] / t[0];
  return r > 0 ? r : 1;
}

// "12,28/12,20" (the G command) -> [[12, 28], [12, 20]]; "-" -> null.
function gearsFromText(text) {
  if (text === "-") return null;
  return text.split("/").map((train) => train.split(",").map(Number));
}

// The heading equal to target (give or take whole turns) that is nearest to where the
// robot faces now: an absolute turn goes the short way round.
function nearest(target, current) {
  let angle = target;
  while (angle - current > 180) angle -= 360;
  while (angle - current < -180) angle += 360;
  return angle;
}

// Python's round(x, 2), printed the way Python prints it: 5.06, 91.17, 0.0, -0.0.
// Python rounds the exact value the computer holds, and a true halfway case (only
// possible for numbers like 0.125) goes to the even neighbor. JavaScript's toFixed
// goes away from zero instead, so the halfway case is handled here.
export function pyRound2(x) {
  const negative = x < 0 || Object.is(x, -0);
  const exact = Math.abs(x).toFixed(100); // every digit of the value as stored
  const [whole, fraction] = exact.split(".");
  const kept = BigInt(whole + fraction.slice(0, 2)); // hundredths
  const rest = fraction.slice(2);
  let hundredths = kept;
  if (rest[0] > "5" || (rest[0] === "5" && (/[1-9]/.test(rest.slice(1)) || kept % 2n === 1n))) hundredths += 1n;
  const value = Number(hundredths) / 100;
  const text = Number.isInteger(value) ? value.toFixed(1) : String(value);
  return negative ? "-" + text : text;
}
