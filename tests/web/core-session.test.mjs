// The session (the app without a screen) against the pretend hub, following "The session"
// in web/DESIGN.md: one program, always in the debugger, the arrow keys write code at the
// cursor whenever nothing is moving.
//
// TestHub is the real pretend hub (web/js/hub/fake.js) with three test controls: hold()
// freezes every move until release(), fail[cmd] makes the hub answer ERR to a command,
// unplugged = "C" makes run_angle on C print what the real debug program prints for a
// motor that isn't there.
//
// Every session made here is watched: whenever it is paused, a line number in its message
// must be the line the cursor is on (round 3, item 6). check(session) asserts that.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { INTERNAL_NAMES, arcCode, mergeMotors } from "../../web/js/core/codegen.js";
import { PROGRAM_KEY, defaults } from "../../web/js/core/config.js";
import { movesFromLines } from "../../web/js/core/lines.js";
import { MOTOR_SPEED, MOTOR_STEPS, STEPS, Session, batteryPercent } from "../../web/js/core/session.js";
import { HubError } from "../../web/js/hub/errors.js";
import { FakeHub } from "../../web/js/hub/fake.js";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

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
}

class TestHub extends FakeHub {
  constructor({ connectError = null } = {}) {
    super({ delayScale: 0 });
    this.connectError = connectError;
    this.writes = [];
    this.sources = [];
    this.fail = {};
    this.unplugged = null;
    this._gate = null;
  }
  async connect() {
    if (this.connectError) throw new HubError(this.connectError);
    return super.connect();
  }
  async run(source) {
    this.sources.push(source);
    return super.run(source);
  }
  async writeLine(text) {
    this.writes.push(text);
    const cmd = text.split(" ");
    if (this.connected && this.running) {
      // the debug program prints these before its AT; the robot doesn't move
      if (this.fail[cmd[0]]) {
        this._emit("line", `ERR ${this.fail[cmd[0]]}`);
        return super.writeLine("W 0");
      }
      if (cmd[0] === "A" && cmd[1] === this.unplugged) {
        this._emit("line", `No motor plugged into port ${cmd[1]}`);
        return super.writeLine("W 0");
      }
    }
    return super.writeLine(text);
  }
  hold() {
    if (!this._gate) this._gate = new Promise((r) => (this._open = r));
  }
  release() {
    const open = this._open;
    this._gate = null;
    open?.();
  }
  async _pause(program, ms) {
    while (this._gate) await this._gate;
    return super._pause(program, ms);
  }
}

// Wait until the session passes a check; fail with where it got stuck.
async function until(session, check, what = "", ms = 4000) {
  const start = Date.now();
  while (!check(session.state)) {
    if (Date.now() - start > ms) {
      const s = session.state;
      assert.fail(`timed out${what && ` waiting for ${what}`}: ${s.phase} ${s.callout} ${JSON.stringify(s.debug)} ${s.message}`);
    }
    await tick(2);
  }
}
const idle = (s) => s.phase === "paused" && !s.jog.busy && !s.jog.waiting;
const atStart = (s) => s.debug === null && s.phase === "ready";
const settled = (session) => until(session, idle, "the robot to stop");

function watched(session) {
  session.lineSlips = [];
  session.on("change", (s) => {
    const m = /\bline (\d+)/i.exec(s.message);
    if (s.phase === "paused" && s.debug && m && Number(m[1]) !== s.debug.cursor + 1) {
      session.lineSlips.push(`cursor ${s.debug.cursor}: ${s.message}`);
    }
  });
  return session;
}
const check = (session) => {
  assert.deepEqual(session.lineSlips, [], "the message names the line the cursor is on");
  assert.deepEqual(session.state.errors, []);
};

// (No song unless a test asks for one: the song's N command would be in every list of hub writes.)
function makeSession({ lines = null, breaks = [], storage = new MemoryStorage(), config = {}, song = "off" } = {}) {
  if (lines) storage.setItem(PROGRAM_KEY, JSON.stringify({ lines, breaks: { steps: breaks, arc: [] } }));
  if (storage.getItem("runforge.song.v1") === null) storage.setItem("runforge.song.v1", JSON.stringify({ choice: song }));
  const session = watched(new Session({ config: { ...defaults(), ...config }, storage }));
  session.setStep(0); // 10 mm · 5° a press: the numbers these tests were written with
  return session;
}

// Connected, the debug program running, paused at line 1.
async function ready(options = {}) {
  const hub = options.hub || new TestHub();
  const session = makeSession(options);
  assert.equal(await session.connect(hub), true);
  await settled(session);
  return { hub, session, storage: session.storage };
}

async function press(session, ...directions) {
  for (const d of directions) {
    await session.move(d);
    await settled(session);
  }
}
async function run(session, fn = () => session.go()) {
  const result = await fn();
  await until(session, (s) => idle(s) || atStart(s), "the run to stop");
  return result;
}

const code = (session) => session.code("steps", INTERNAL_NAMES);
const since = (hub, n) => hub.writes.slice(n).filter((w) => !/^S /.test(w)); // speed changes aside
const THREE = ["robot.straight(100)", "robot.turn(90, absolute=True)", "robot.straight(50)"];
const TEAM = { names: { robot: "bot.robot", left: "bot.left_arm", right: "bot.right_arm", gears: "bot.set_gears" } };

// ---------------------------------------------------------------- connecting

describe("connecting", () => {
  test("connect sends the debug program and pauses at line 1: with no code the arrow keys drive at once", async () => {
    const hub = new TestHub();
    const session = makeSession();
    const callouts = [];
    session.on("change", (s) => callouts.at(-1) !== s.callout && callouts.push(s.callout));
    const connecting = session.connect(hub);
    assert.equal(session.state.phase, "connecting");
    assert.equal(session.state.callout, "SEARCHING");
    await connecting;
    await settled(session);
    assert.equal(hub.sources.length, 1);
    assert.ok(hub.sources[0].startsWith("# runforge:debug\n"));
    assert.deepEqual(callouts.slice(-3), ["UPLOADING", "HANDS OFF", "DRIVE"]);
    assert.deepEqual(session.state.debug, { kind: "steps", status: "paused", cursor: 0, current: null, jogged: 0 });
    assert.equal(session.state.hubName, "pretend hub");
    assert.equal(session.state.uploadProgress, 1);
    assert.equal(session.state.battery.level, "good");
    assert.deepEqual(session.state.attach, { C: null, D: null });
    assert.match(session.state.message, /arrow keys/);
    await press(session, "forward");
    assert.deepEqual(code(session), ["robot.straight(10)"]);
    assert.equal(session.state.debug.cursor, 1);
    assert.equal(session.state.callout, "DRIVE");
    check(session);
  });

  test("with code, connect pauses before line 1: READY", async () => {
    const { session } = await ready({ lines: THREE });
    assert.equal(session.state.callout, "READY");
    assert.equal(session.state.debug.cursor, 0);
    check(session);
  });

  test("connect errors say what to do", async () => {
    for (const [code, phase, words] of [
      ["canceled", "disconnected", /No hub was picked/],
      ["unsupported", "disconnected", /Bluetooth/],
      ["firmware", "disconnected", /firmware 3\.3/],
      ["timeout", "lost", /Turn it off and on/],
    ]) {
      const session = makeSession();
      assert.equal(await session.connect(new TestHub({ connectError: code })), false);
      assert.equal(session.state.phase, phase, code);
      assert.match(session.state.message, words);
    }
  });

  test("a reload keeps the code and the breakpoints; an empty or damaged save starts empty", async () => {
    const storage = new MemoryStorage();
    const { session } = await ready({ storage });
    await press(session, "forward", "right", "forward");
    session.toggleBreak(1);
    const again = new Session({ config: defaults(), storage });
    assert.deepEqual(again.code(), code(session));
    assert.deepEqual(again.breaks(), [1]);
    storage.setItem(PROGRAM_KEY, "{broken");
    assert.deepEqual(new Session({ config: defaults(), storage }).code(), []);
  });

  test("a drop mid-run: LOST, the code kept; Reconnect pauses at line 1 again", async () => {
    const { hub, session } = await ready({ lines: THREE });
    hub.hold();
    session.go();
    await until(session, (s) => s.phase === "driving");
    hub.drop();
    hub.release();
    assert.equal(session.state.phase, "lost");
    assert.equal(session.state.callout, "LOST");
    assert.equal(session.state.debug, null);
    assert.match(session.state.message, /code is kept/);
    assert.deepEqual(code(session), THREE);
    assert.equal(await session.reconnect(), true);
    await settled(session);
    assert.equal(session.state.debug.cursor, 0);
    assert.deepEqual(code(session), THREE);
    check(session);
  });

  test("disconnect() is not a loss", async () => {
    const { session } = await ready({ lines: THREE });
    await session.disconnect();
    assert.equal(session.state.phase, "disconnected");
    assert.equal(session.state.callout, "CONNECT");
    assert.equal(session.state.debug, null);
  });

  test("a program that doesn't compile goes to errors; nothing throws", async () => {
    const hub = new TestHub();
    hub.run = async () => {
      throw new HubError("compile", "no", { lines: ["SyntaxError: invalid syntax"] });
    };
    const session = makeSession();
    await session.connect(hub);
    assert.equal(session.state.phase, "ready");
    assert.equal(session.state.callout, "STOPPED");
    assert.deepEqual(session.state.errors, ["SyntaxError: invalid syntax"]);
  });

  test("tracebacks from the hub go to errors, the newest 15", async () => {
    const { hub, session } = await ready();
    for (let i = 0; i < 20; i++) hub._emit("line", `Traceback ${i}`);
    assert.equal(session.state.errors.length, 15);
    assert.equal(session.state.errors.at(-1), "Traceback 19");
  });
});

// ---------------------------------------------------------------- the arrow keys

describe("the arrow keys at a pause", () => {
  test("they write step code at the cursor: merged into the line before, later lines and breakpoints move down", async () => {
    const { hub, session } = await ready({ lines: THREE, breaks: [2] });
    await run(session, () => session.step());
    assert.equal(session.state.debug.cursor, 1);
    const n = hub.writes.length;
    await press(session, "forward", "forward"); // straight(100) + 2 x 10 mm
    assert.deepEqual(since(hub, n), ["F 10", "F 10"]);
    assert.deepEqual(code(session), ["robot.straight(120)", ...THREE.slice(1)]);
    assert.equal(session.state.debug.cursor, 1);
    assert.equal(session.state.debug.jogged, 1);
    await press(session, "right", "forward");
    assert.deepEqual(code(session), ["robot.straight(120)", "robot.turn(5, absolute=True)", "robot.straight(10)", ...THREE.slice(1)]);
    assert.equal(session.state.debug.cursor, 3);
    assert.match(session.state.message, /Paused before line 4\b/);
    assert.deepEqual(session.breaks(), [4], "the breakpoint stays on straight(50)");
    // and the run carries on with the rest
    const m = hub.writes.length;
    await run(session);
    assert.deepEqual(since(hub, m), ["H 90"], "pauses at the breakpoint after turn(90)");
    assert.equal(session.state.debug.cursor, 4);
    check(session);
  });

  test("a key pressed while a move is in flight waits; holding it keeps at most one of each waiting", async () => {
    const { hub, session } = await ready();
    hub.hold();
    session.move("forward");
    session.move("forward");
    session.move("forward");
    session.move("right");
    session.move("right");
    await tick(5);
    assert.equal(session.state.jog.busy, true);
    assert.equal(session.state.jog.waiting, 2);
    assert.equal(session.canStop(), true, "something is moving");
    hub.release();
    await settled(session);
    assert.deepEqual(hub.writes.filter((w) => /^[FT] /.test(w)), ["F 10", "F 10", "T 5"]);
    assert.deepEqual(code(session), ["robot.straight(20)", "robot.turn(5, absolute=True)"]);
    check(session);
  });

  test("undo after a merge takes back one press at a time, then says there's nothing to undo", async () => {
    const { hub, session } = await ready({ lines: ["robot.straight(200)"] });
    await run(session); // DONE at the end; the arrow keys add on
    assert.equal(session.state.callout, "DONE");
    await press(session, "forward", "forward");
    assert.deepEqual(code(session), ["robot.straight(220)"]);
    await session.undo();
    await settled(session);
    assert.equal(hub.writes.at(-1), "F -10");
    assert.deepEqual(code(session), ["robot.straight(210)"]);
    await session.undo();
    await settled(session);
    assert.deepEqual(code(session), ["robot.straight(200)"]);
    await session.undo();
    await settled(session);
    assert.match(session.state.message, /Nothing to undo/);
    assert.deepEqual(code(session), ["robot.straight(200)"]);
    // a change to the code ends what undo can reach
    await press(session, "forward");
    assert.deepEqual(session.setNumber(0, 0, "300"), { ok: true });
    await session.undo();
    await settled(session);
    assert.match(session.state.message, /Nothing to undo/);
    assert.deepEqual(code(session), ["robot.straight(300)"]);
    check(session);
  });

  test("driving a line back to nothing removes it and its breakpoint; undo brings both back", async () => {
    const { session } = await ready({ lines: ["robot.straight(20)", "robot.turn(90, absolute=True)"], breaks: [0] });
    await run(session, () => session.step()); // runs straight(20) even with the breakpoint on it
    assert.equal(session.state.debug.cursor, 1);
    await press(session, "back", "back");
    assert.deepEqual(code(session), ["robot.turn(90, absolute=True)"]);
    assert.deepEqual(session.breaks(), []);
    assert.equal(session.state.debug.cursor, 0);
    await session.undo();
    await settled(session);
    assert.deepEqual(code(session), ["robot.straight(10)", "robot.turn(90, absolute=True)"]);
    assert.deepEqual(session.breaks(), [0]);
    assert.equal(session.state.debug.cursor, 1);
    check(session);
  });

  test("undo sends the reverse of a turn and of a motor move, corrected for gears put on since", async () => {
    const { hub, session } = await ready();
    await press(session, "right");
    await session.undo();
    await settled(session);
    assert.match(hub.writes.at(-1), /^T -5(\.\d)?$/);
    session.setKeys("motor");
    session.pickMotor("D");
    await press(session, "forward"); // 15 degrees on D, no gears
    assert.ok(session.putOn("D", { name: "lift arm", gears: [12, 36] }));
    await settled(session);
    await session.undo();
    await settled(session);
    assert.equal(hub.writes.at(-1), "A D 200 -5", "15 motor degrees back = 5 at an arm geared 3:1");
    assert.deepEqual(code(session), []);
  });

  test("with no program on the hub an arrow key sends it and pauses at line 1; that press doesn't drive", async () => {
    const { hub, session } = await ready({ lines: THREE });
    await session.finish();
    await until(session, atStart);
    assert.equal(session.state.callout, "CARRY BACK");
    const n = hub.writes.length;
    await session.move("forward");
    await settled(session);
    assert.equal(hub.sources.length, 2);
    assert.deepEqual(since(hub, n), []);
    assert.equal(session.state.debug.cursor, 0);
    assert.deepEqual(code(session), THREE);
    check(session);
  });

  test("they refuse, with a message, while a line moves, while the program is sent, and in the arc view", async () => {
    const { hub, session } = await ready({ lines: THREE, config: { arcs: true } });
    hub.hold();
    session.go();
    await until(session, (s) => s.phase === "driving");
    const n = hub.writes.length;
    await session.move("forward");
    assert.match(session.state.message, /when the robot has stopped/);
    hub.release();
    await run(session, () => {});
    await session.restart();
    await until(session, atStart);
    hub.hold();
    session.go();
    await until(session, (s) => s.debug?.status === "starting");
    await session.move("forward");
    assert.match(session.state.message, /green light/);
    hub.release();
    await run(session, () => {});
    assert.ok(!hub.writes.slice(n).some((w) => w === "F 10"), "no arrow-key move was sent");
    await session.restart();
    await until(session, atStart);
    assert.equal(session.setKind("arc"), true);
    await run(session, () => session.step());
    assert.ok(session.state.debug.cursor > 0 && session.state.debug.cursor < session.code("arc").length, "in the middle of an arcs run");
    const m = hub.writes.length;
    await session.move("forward");
    assert.match(session.state.message, /middle of a Smooth arcs run/);
    assert.equal(session.state.kind, "arc");
    assert.deepEqual(since(hub, m), [], "nothing was sent");
  });

  test("an arrow key in the arcs view at the start or the end switches back to the steps and drives", async () => {
    const { hub, session, storage } = await ready({ lines: THREE, config: { arcs: true } });
    assert.equal(session.setKind("arc"), true);
    assert.equal(JSON.parse(storage.getItem(PROGRAM_KEY)).kind, "arc", "the view is kept with the program");
    assert.equal(makeSession({ storage, config: { arcs: true } }).state.kind, "arc", "and comes back after a reload");
    assert.equal(makeSession({ storage }).code().length, THREE.length, "with arcs off it is the steps, whatever was kept");
    // at the start: the move goes in before line 1 of the steps
    await press(session, "forward");
    assert.equal(session.state.kind, "steps");
    assert.ok(session.switchedToSteps > 0);
    assert.deepEqual(session.state.debug, { kind: "steps", status: "paused", cursor: 1, current: null, jogged: 1 });
    assert.deepEqual(code(session), ["robot.straight(10)", ...THREE]);
    assert.equal(JSON.parse(storage.getItem(PROGRAM_KEY)).kind, "steps");
    // at the end of an arcs run: the move goes on the end of the steps
    await session.restart();
    await until(session, atStart);
    assert.equal(session.setKind("arc"), true);
    await run(session);
    assert.equal(session.state.debug.status, "finished");
    const n = hub.writes.length;
    await press(session, "forward");
    assert.equal(session.state.kind, "steps");
    assert.deepEqual(since(hub, n), ["F 10"]);
    assert.equal(code(session).length, THREE.length + 1, "merged into the last straight, or added after it");
    assert.equal(session.state.debug.cursor, code(session).length, "the cursor is at the end of the steps");
    check(session);
  });

  test("motor keys: left and right pick a motor, up and down turn it and write run_angle", async () => {
    const { hub, session } = await ready();
    session.setKeys("motor");
    assert.equal(session.state.callout, "MOTOR");
    await press(session, "left");
    assert.equal(session.state.motor, "D");
    assert.equal(MOTOR_STEPS[session.state.motorStepIndex], 15, "15 degrees to begin with");
    session.setStep(3);
    await press(session, "forward", "back", "back");
    assert.deepEqual(hub.writes.filter((w) => w.startsWith("A ")), [`A D ${MOTOR_SPEED} ${MOTOR_STEPS[3]}`, `A D ${MOTOR_SPEED} -90`, `A D ${MOTOR_SPEED} -90`]);
    assert.deepEqual(code(session), [`left_arm.run_angle(${MOTOR_SPEED}, -90)  # motor degrees`], "one line: the presses add up");
    session.setKeys("drive");
    assert.equal(session.state.stepIndex, 0, "the drive keys keep their own step");
    check(session);
  });

  test("a motor that isn't plugged in turns nothing and writes nothing; one that isn't set up can't be nudged", async () => {
    const { hub, session } = await ready({ config: { attachments: { left: null, right: { port: "C", direction: "clockwise" } } } });
    hub.unplugged = "C";
    session.setKeys("motor");
    await press(session, "right", "forward");
    assert.match(session.state.message, /no motor plugged into the right attachment port/);
    assert.deepEqual(code(session), []);
    const n = hub.writes.length;
    await press(session, "left", "forward");
    assert.match(session.state.message, /no left attachment motor/);
    assert.deepEqual(since(hub, n), []);
  });

  test("an ERR for an arrow-key move is said at once, not blamed on the next code line", async () => {
    const { hub, session } = await ready({ lines: THREE });
    hub.fail.F = "motor stalled";
    await press(session, "forward");
    assert.match(session.state.message, /couldn't do that: motor stalled/);
    delete hub.fail.F;
    await run(session, () => session.step());
    assert.match(session.state.message, /Paused before line 2/);
  });

  test("mark() writes a numbered # spot note at the pause; spots are numbered down the program", async () => {
    const off = await ready({ lines: THREE });
    assert.equal(off.session.mark(), false);
    assert.match(off.session.state.message, /turn arcs on/);

    const { session } = await ready({ lines: THREE, config: { arcs: true } });
    await run(session, () => session.step());
    await run(session, () => session.step());
    assert.equal(session.mark("bridge"), true);
    assert.equal(session.state.debug.cursor, 3);
    assert.deepEqual(code(session)[2], "# spot 1: bridge");
    await session.restart();
    await until(session, atStart);
    await session.move("forward"); // gets the robot ready
    await settled(session);
    assert.equal(session.mark(), true, "a spot at the launch spot, before the first one");
    assert.deepEqual(code(session).filter((l) => l.startsWith("# spot")), ["# spot 1", "# spot 2: bridge"]);
    check(session);
  });
});

// ---------------------------------------------------------------- running

describe("running", () => {
  test("Run from line 1: each code line is one command, notes are skipped, then X and DONE; Run at the end refuses until Finish", async () => {
    const lines = ["# start", "robot.straight(100)", "", "robot.turn(90, absolute=True)", "left_arm.run_angle(200, 90)", "wait(100)"];
    const { hub, session } = await ready({ lines });
    const n = hub.writes.length;
    const running = [];
    session.on("change", (s) => s.debug?.current != null && running.at(-1) !== s.debug.current && running.push(s.debug.current));
    assert.equal(await run(session), true);
    assert.deepEqual(since(hub, n), ["F 100", "H 90", "A D 200 90", "W 100", "X"]);
    assert.deepEqual(running, [1, 3, 4, 5]);
    assert.deepEqual(session.state.debug, { kind: "steps", status: "finished", cursor: 6, current: null, jogged: 0 });
    assert.equal(session.state.callout, "DONE");
    assert.equal(hub.sources.length, 1, "Run from a pause at line 1 doesn't send the program again");
    assert.equal(session.stage(), "plotting");
    assert.equal(session.primary(), "finish");
    const m = hub.writes.length;
    assert.equal(await session.go(), false, "Enter never re-runs from the end");
    assert.equal(await session.step(), false);
    assert.equal(hub.sources.length, 1);
    assert.deepEqual(hub.writes.slice(m), []);
    assert.match(session.state.message, /Finish/);
    await session.finish();
    await until(session, atStart);
    assert.equal(session.stage(), "released");
    await run(session);
    assert.equal(hub.sources.length, 2, "Run after Finish starts again from the top");
    assert.equal(session.state.debug.status, "finished");
    check(session);
  });

  test("while a line moves: driving, current is that line, Stop is live", async () => {
    const { hub, session } = await ready({ lines: THREE });
    assert.equal(session.canStop(), false);
    hub.hold();
    session.go();
    await until(session, (s) => s.phase === "driving");
    assert.equal(session.state.callout, "DRIVING");
    assert.equal(session.state.debug.status, "running");
    assert.equal(session.state.debug.current, 0);
    assert.match(session.state.message, /line 1 of 3/);
    assert.equal(session.canStop(), true);
    hub.release();
    await run(session, () => {});
  });

  test("Step runs one line; Step while a line moves pauses after it; Enter twice runs each line once", async () => {
    const { hub, session } = await ready({ lines: THREE });
    const n = hub.writes.length;
    await run(session, () => session.step());
    assert.equal(session.state.debug.cursor, 1);
    assert.equal(session.state.callout, "PAUSED");
    assert.equal(hub.writes.at(-1), "S 150 90 1", "the arrow keys' speed (and tight landing) is set as soon as it pauses");
    hub.hold();
    session.go();
    session.go();
    await until(session, (s) => s.phase === "driving");
    session.step();
    hub.release();
    await run(session, () => {});
    assert.equal(session.state.debug.cursor, 2, "paused after turn(90)");
    session.go();
    await session.go();
    await run(session, () => {});
    assert.deepEqual(since(hub, n), ["F 100", "H 90", "F 50", "X"]);
    check(session);
  });

  test("breakpoints: pause before the line; Run from there doesn't stop on it again; on a note it lands on the next code line", async () => {
    const lines = ["robot.straight(100)", "# here", "robot.turn(90, absolute=True)", "robot.straight(50)"];
    const { hub, session } = await ready({ lines });
    assert.equal(session.toggleBreak(1), true);
    assert.deepEqual(session.breaks(), [2]);
    assert.equal(session.toggleBreak(0), true);
    assert.equal(session.toggleBreak(9), false);
    await run(session);
    assert.equal(session.state.debug.cursor, 2, "Run from a pause on line 1 doesn't stop on line 1's breakpoint");
    assert.match(session.state.message, /Paused before line 3/);
    await session.restart();
    await until(session, atStart);
    const n = hub.writes.length;
    await run(session);
    assert.equal(session.state.debug.cursor, 0, "...but Run from the top pauses before anything moves");
    assert.deepEqual(since(hub, n), []);
    await run(session);
    assert.equal(session.state.debug.cursor, 2);
    await run(session);
    assert.equal(session.state.debug.status, "finished");
    session.toggleBreak(0);
    assert.deepEqual(session.breaks(), [2]);
    check(session);
  });

  test("a line the hub rejects pauses with that line still next; fix its number and Run tries it again", async () => {
    const { hub, session } = await ready({ lines: THREE });
    hub.fail.H = "angle out of range";
    await run(session);
    assert.equal(session.state.debug.cursor, 1);
    assert.equal(session.state.callout, "PAUSED");
    assert.match(session.state.message, /couldn't do line 2: angle out of range/);
    delete hub.fail.H;
    assert.deepEqual(session.setNumber(1, 0, "45"), { ok: true });
    const n = hub.writes.length;
    await run(session);
    assert.deepEqual(since(hub, n), ["H 45", "F 50", "X"]);
    check(session);
  });

  test("an absolute turn the hub's Pybricks is too old for says so", async () => {
    const { hub, session } = await ready({ lines: THREE });
    hub.fail.H = "unexpected keyword argument 'absolute'";
    await run(session);
    assert.match(session.state.message, /too old for turn\(\.\.\., absolute=True\)/);
  });

  test("a run_angle line on a motor that isn't plugged in pauses on that line", async () => {
    const { hub, session } = await ready({ lines: ["right_arm.run_angle(200, 90)", "robot.straight(10)"] });
    hub.unplugged = "C";
    await run(session);
    assert.equal(session.state.debug.cursor, 0);
    assert.match(session.state.message, /Line 1 turned nothing: there's no motor plugged into the right attachment port/);
    hub.unplugged = null;
    await run(session);
    assert.equal(session.state.debug.status, "finished");
  });

  test("gears: none at the start, a set_gears line or putOn() sets them, Run from a pause puts the code's gears back", async () => {
    const lines = ["set_gears(left=[12, 36])", "left_arm.run_angle(200, 30)", "robot.straight(10)"];
    const { hub, session } = await ready({ lines, config: { savedAttachments: [{ name: "lift arm", gears: [12, 36] }] } });
    assert.deepEqual(session.state.attach, { C: null, D: null });
    await run(session, () => session.step());
    assert.deepEqual(session.state.attach.D, { name: "lift arm", gears: [12, 36] });
    assert.equal(hub.writes.at(-2), "GG 12,36 -");
    assert.ok(session.putOn("D", null));
    assert.equal(session.state.attach.D, null);
    await settled(session);
    assert.equal(hub.writes.at(-1), "G D -");
    const n = hub.writes.length;
    await run(session, () => session.step());
    assert.deepEqual(since(hub, n), ["GG 12,36 -", "A D 200 30"], "the code's gears go back on before the next line");
    assert.deepEqual(session.state.attach.D.gears, [12, 36]);
    // a motor turned by hand after new gears writes a set_gears line before it
    assert.ok(session.putOn("D", { name: "crane", gears: [[12, 28], [12, 20]] }));
    session.setKeys("motor");
    session.pickMotor("D");
    await press(session, "forward");
    assert.deepEqual(code(session).slice(2, 4), ["set_gears(left=[[12, 28], [12, 20]])  # left: crane", "left_arm.run_angle(200, 15)"]);
    await session.restart();
    await until(session, atStart);
    await session.move("forward");
    await settled(session);
    assert.deepEqual(session.state.attach, { C: null, D: null }, "a fresh program has no gears on");
    check(session);
  });

  test("putOn() refuses while a move is on its way, or with no program on the hub", async () => {
    const { hub, session } = await ready();
    hub.hold();
    session.move("forward");
    await tick(5);
    assert.equal(session.putOn("C", { name: "x", gears: [12, 36] }), false);
    assert.match(session.state.message, /finish that move/);
    hub.release();
    await settled(session);
    await session.restart();
    await until(session, atStart);
    assert.equal(session.putOn("C", null), false);
    assert.match(session.state.message, /Press an arrow key/);
  });

  test("addAttachment checks the gears, saves them in the setup, and puts them on", async () => {
    const { session } = await ready();
    const saved = [];
    session.on("config", (c) => saved.push(c));
    assert.equal(session.addAttachment("", [12, 36]), false);
    assert.equal(session.addAttachment("lift", "[12, x]"), false);
    assert.match(session.state.message, /isn't gears/);
    session.pickMotor("C");
    assert.equal(session.addAttachment("lift", "[12, 36]"), true);
    assert.deepEqual(saved.at(-1).savedAttachments.at(-1), { name: "lift", gears: [12, 36] });
    assert.deepEqual(session.state.attach.C, { name: "lift", gears: [12, 36] });
  });
});

// ---------------------------------------------------------------- stop, back to start, start over

describe("Stop, Back to start, Start over", () => {
  test("Stop mid-line ends the program: STOPPED, no program, robot back on the launch spot; Run goes from the top", async () => {
    const { hub, session } = await ready({ lines: THREE });
    await session.stop();
    assert.match(session.state.message, /Nothing is moving.*Finish/);
    assert.notEqual(session.state.debug, null, "Stop at a pause changes nothing");
    hub.hold();
    session.go();
    await until(session, (s) => s.phase === "driving");
    await session.stop();
    hub.release();
    await until(session, atStart);
    assert.equal(session.state.callout, "STOPPED");
    assert.match(session.state.message, /launch spot/);
    assert.equal(session.canStop(), false);
    await run(session);
    assert.equal(hub.sources.length, 2);
    assert.equal(session.state.debug.status, "finished");
    check(session);
  });

  test("Finish at a pause: the program ends (released), nothing moves until Run; pressed again it says to carry the robot back", async () => {
    const { hub, session } = await ready({ lines: THREE });
    await run(session, () => session.step());
    assert.equal(session.stage(), "paused");
    assert.equal(session.primary(), "continue");
    await session.finish();
    await until(session, atStart);
    assert.equal(hub.running, false, "the hub program ended: Pybricks lets go of every motor");
    assert.equal(session.stage(), "released");
    assert.equal(session.primary(), "run");
    assert.equal(session.state.callout, "CARRY BACK");
    assert.equal(session.state.message, "Carry the robot back to the launch spot. Then press Enter to run it, or Space to go one line at a time.");
    assert.equal(await session.finish(), false);
    assert.match(session.state.message, /Carry the robot back/);
    const n = hub.writes.length;
    await tick(50);
    assert.deepEqual(hub.writes.slice(n), [], "nothing moves between Finish and Run");
    assert.equal(hub.sources.length, 1);
  });

  test("the hub's own button ends the program: STOPPED", async () => {
    const { hub, session } = await ready({ lines: THREE });
    await hub.stop();
    await until(session, atStart);
    assert.equal(session.state.callout, "STOPPED");
  });

  for (const [name, act, callout] of [
    ["Stop", (s) => s.stop(), "STOPPED"],
    ["Start over", (s) => s.startOver(), "READY"],
  ]) {
    for (const when of ["at once", "during the upload"]) test(`${name} pressed while the program is being sent (${when}) is applied when it starts`, async () => {
      const { hub, session } = await ready({ lines: THREE });
      await session.restart();
      await until(session, atStart);
      session.go();
      if (when !== "at once") await until(session, (s) => s.phase === "uploading");
      assert.equal(session.canStop(), true);
      await act(session);
      await until(session, (s) => atStart(s) && !hub.running, "the program to end");
      await tick(30);
      assert.equal(session.state.callout, callout);
      assert.equal(session.state.debug, null);
      assert.deepEqual(code(session), name === "Start over" ? [] : THREE);
    });
  }

  test(
    "once Stop is pressed during the upload, no code line is sent to the program that is ending",
    {},
    async () => {
      const { hub, session } = await ready({ lines: THREE });
      await session.restart();
      await until(session, atStart);
      const n = hub.writes.length;
      session.go();
      await session.stop();
      await until(session, (s) => atStart(s) && !hub.running);
      await tick(30);
      assert.deepEqual(since(hub, n), [], "nothing was sent after Stop");
    },
  );

  test("Clear run while a code line moves: the robot is stopped, nothing more is sent, the code stays empty", async () => {
    const { hub, session, storage } = await ready({ lines: THREE });
    hub.hold();
    session.go();
    await until(session, (s) => s.phase === "driving");
    assert.equal(session.canStop(), true);
    const n = hub.writes.length;
    session.startOver();
    assert.deepEqual(code(session), [], "empty at once");
    hub.release();
    await until(session, (s) => atStart(s) && !hub.running, "the program to end");
    await tick(30);
    assert.deepEqual(code(session), []);
    assert.equal(JSON.parse(storage.getItem(PROGRAM_KEY)).lines.length, 0);
    assert.deepEqual(since(hub, n).filter((w) => /^[FTHRAWG]/.test(w)), [], "no next line went out after the clear");
    assert.equal(session.state.callout, "READY");
    assert.match(session.state.message, /Cleared/);
    assert.equal(session.stage(), "released");
    assert.equal(session.canStop(), false);
    check(session);
  });

  test("Clear run while an arrow-key move lands: the move isn't written back, the waiting ones never go", async () => {
    const { hub, session } = await ready();
    await press(session, "forward", "right");
    hub.hold();
    session.move("forward");
    await tick(5);
    session.move("left"); // waits behind the first
    session.move("back");
    assert.equal(session.state.jog.busy, true);
    assert.equal(session.canStop(), true);
    const n = hub.writes.length;
    session.startOver();
    assert.equal(session.state.jog.waiting, 0, "the waiting moves are dropped");
    hub.release();
    await until(session, (s) => atStart(s) && !hub.running, "the program to end");
    await tick(30);
    assert.deepEqual(code(session), [], "the landing move didn't bring the old code back");
    assert.deepEqual(since(hub, n).filter((w) => /^[FTHRA]/.test(w)), [], "the waiting moves were never sent");
    // and the next drive starts a fresh program
    await session.move("forward"); // gets the robot ready (that press doesn't drive)
    await settled(session);
    await press(session, "forward");
    assert.deepEqual(code(session), ["robot.straight(10)"]);
    check(session);
  });

  test("Clear run at a pause, at the end and released: the code empties and the robot lets go", async () => {
    for (const where of ["paused", "plotting", "released"]) {
      const { hub, session } = await ready({ lines: THREE });
      if (where === "paused") await run(session, () => session.step());
      if (where === "plotting") await run(session);
      if (where === "released") {
        await session.finish();
        await until(session, atStart);
      }
      assert.equal(session.stage(), where, where);
      session.startOver();
      await until(session, (s) => atStart(s) && !hub.running, `${where}: the program to end`);
      assert.deepEqual(code(session), [], where);
      assert.equal(session.state.callout, "READY", where);
      await session.disconnect();
    }
  });

  test("Start over empties the program and its breakpoints, saved, and goes back to the start", async () => {
    const { session, storage } = await ready({ lines: THREE, breaks: [1] });
    await run(session, () => session.step());
    session.startOver();
    await until(session, atStart);
    assert.deepEqual(code(session), []);
    assert.deepEqual(session.breaks(), []);
    assert.deepEqual(JSON.parse(storage.getItem(PROGRAM_KEY)), { lines: [], breaks: { steps: [], arc: [] }, kind: "steps" });
    assert.match(session.state.message, /Cleared/);
    assert.equal(await session.go(), false);
    assert.match(session.state.message, /no code to run yet/);
  });

  test(
    "Run pressed right after Finish runs from the top",
    {},
    async () => {
      const { hub, session } = await ready({ lines: THREE });
      await run(session, () => session.step());
      await session.restart();
      await session.go();
      assert.notEqual(session.state.message, "Running line 2 of 3.", "it doesn't carry on from the old pause");
      await until(session, (s) => s.debug?.status === "finished", "a run from the top");
      assert.equal(hub.sources.length, 2);
    },
  );
});

// ---------------------------------------------------------------- changing the code

describe("changing the code", () => {
  test("numbers() and setNumber(): positions in the line as shown, kid-readable refusals, stored in RunForge's names", async () => {
    const { hub, session, storage } = await ready({ lines: THREE, config: TEAM });
    assert.deepEqual(session.code(), ["bot.robot.straight(100)", "bot.robot.turn(90, absolute=True)", "bot.robot.straight(50)"]);
    assert.deepEqual(session.numbers(0), [{ start: 19, end: 22, value: 100, unit: "mm" }]);
    assert.deepEqual(session.numbers(1)[0].unit, "deg");
    assert.deepEqual(session.numbers(7), []);
    assert.deepEqual(session.setNumber(0, 0, "120"), { ok: true });
    assert.match(session.setNumber(0, 0, "33.5").error, /whole number/);
    assert.match(session.setNumber(0, 0, "abc").error, /isn't a number/);
    assert.match(session.setNumber(0, 0, "99999").error, /the most is 5000/);
    assert.equal(session.setNumber(9, 0, "1").ok, false);
    assert.deepEqual(JSON.parse(storage.getItem(PROGRAM_KEY)).lines[0], "robot.straight(120)");
    const n = hub.writes.length;
    await run(session, () => session.step());
    assert.deepEqual(since(hub, n), ["F 120"], "the hub gets the internal command");
    check(session);
  });

  test("deleting a note before the cursor moves the cursor and the breakpoints up with it; a line the robot drove can't go while it is live", async () => {
    const lines = ["robot.straight(100)", "# a", "robot.turn(90, absolute=True)", "robot.straight(50)"];
    const { session } = await ready({ lines, breaks: [3] });
    await run(session, () => session.step());
    await run(session, () => session.step());
    assert.equal(session.state.debug.cursor, 3);
    assert.equal(session.deleteLine(1), true);
    assert.equal(session.state.debug.cursor, 2);
    assert.deepEqual(session.breaks(), [2]);
    assert.match(session.state.message, /Paused before line 3/);
    assert.equal(session.deleteLine(2), true, "the next line itself");
    assert.equal(session.state.debug.cursor, 2);
    assert.deepEqual(session.breaks(), []);
    assert.equal(session.deleteLine(5), false);
    assert.equal(session.stage(), "plotting");
    assert.equal(session.deleteLine(0), false, "the robot has driven it");
    assert.match(session.state.message, /Press Finish, then delete it/);
    check(session);
  });

  test("note(): where the robot is (the cursor moves past it) or before a line; breakpoints move down", async () => {
    const { session } = await ready({ lines: THREE, breaks: [2] });
    await run(session, () => session.step());
    assert.equal(session.note("at the wall"), true);
    assert.deepEqual(code(session).slice(0, 2), ["robot.straight(100)", "# at the wall"]);
    assert.equal(session.state.debug.cursor, 2);
    assert.equal(session.note("top", 0), true);
    assert.equal(session.state.debug.cursor, 3);
    assert.equal(session.note("last", 5), true);
    assert.equal(session.state.debug.cursor, 3);
    assert.deepEqual(session.breaks(), [4]);
    assert.equal(session.note("  "), false);
    assert.equal(session.note("x", 99), false);
    await run(session);
    assert.equal(session.state.debug.cursor, 4, "still pauses before straight(50)");
    check(session);
  });

  test("nothing changes the code while a line moves", async () => {
    const { hub, session } = await ready({ lines: THREE });
    hub.hold();
    session.go();
    await until(session, (s) => s.phase === "driving");
    assert.match(session.setNumber(0, 0, "5").error, /Wait until the robot stops/);
    assert.equal(session.deleteLine(0), false);
    assert.equal(session.note("x"), false);
    assert.match(session.state.message, /Wait until the robot stops/);
    hub.release();
    await run(session, () => {});
    assert.deepEqual(code(session), THREE);
  });

  test("the arc view: made from the step code, runs and steps, nothing can change it; it is picked with the robot let go", async () => {
    const { hub, session } = await ready({ config: { arcs: true } });
    await press(session, "forward", "forward", "right", "forward");
    session.mark("gate");
    const steps = code(session);
    const { moves, end } = movesFromLines(steps);
    assert.deepEqual(session.code("arc", INTERNAL_NAMES), arcCode(mergeMotors(moves), end, INTERNAL_NAMES));
    // After driving (the cursor is at the end, the robot live): Finish first.
    assert.equal(session.setKind("arc"), false, "after driving");
    assert.match(session.state.message, /Press Finish first/);
    assert.equal(session.state.kind, "steps");
    await session.finish();
    await until(session, atStart);
    assert.equal(session.setKind("arc"), true, "let go");
    assert.equal(session.state.kind, "arc");
    assert.deepEqual(session.code(), session.code("arc"));
    assert.deepEqual(session.numbers(0), []);
    assert.equal(session.setNumber(0, 0, "5").ok, false);
    assert.equal(session.deleteLine(0), false);
    assert.equal(session.note("x"), false);
    assert.match(session.state.message, /made from the step code/);
    session.toggleBreak(1);
    assert.deepEqual(session.breaks("arc"), [1]);
    assert.deepEqual(session.breaks("steps"), []);
    const n = hub.writes.length;
    await run(session);
    assert.equal(session.state.debug.kind, "arc");
    assert.equal(session.state.debug.cursor, 1);
    await run(session);
    assert.equal(session.state.debug.status, "finished");
    assert.ok(since(hub, n).length > 0);
    assert.deepEqual(code(session), steps, "running the arcs changed nothing");
    await session.restart();
    await until(session, atStart);
    assert.equal(session.setKind("steps"), true);
    session.deleteLine(0);
    assert.deepEqual(session.breaks("arc"), [], "new step code, new arc line numbers");
    // arcs off: there is no arc view
    const off = makeSession({ lines: THREE });
    assert.deepEqual(off.code("arc"), []);
    assert.equal(off.setKind("arc"), true);
    assert.equal(off.state.kind, "steps");
  });
});

// ---------------------------------------------------------------- small things

test("step sizes, battery, on() unsubscribes", async () => {
  const session = makeSession();
  session.setStep(99);
  assert.equal(session.state.stepIndex, STEPS.length - 1);
  session.stepBy(-1);
  assert.equal(session.state.stepIndex, STEPS.length - 2);
  assert.equal(batteryPercent(8300), 100);
  assert.equal(batteryPercent(6000), 0);
  assert.equal(batteryPercent(7550), 50);
  let n = 0;
  const off = session.on("change", () => n++);
  session.setStep(1);
  await tick();
  off();
  session.setStep(2);
  await tick();
  assert.equal(n, 1);
});

// ---------------------------------------------------------------- round 7: after a real-hub drive

describe("Finish, carry back, Run", () => {
  test("the cycle: plot, Finish (the hub program ends, nothing moves), Run from the top; Enter never re-runs from the end", async () => {
    const { hub, session } = await ready();
    assert.equal(session.stage(), "start");
    assert.equal(session.primary(), null, "no code yet: nothing to run");
    await press(session, "forward", "right", "forward");
    assert.equal(session.stage(), "plotting");
    assert.equal(session.primary(), "finish");
    assert.equal(await session.go(), false, "Enter while plotting doesn't run from here");
    assert.equal(hub.sources.length, 1);
    await session.finish();
    await until(session, atStart);
    assert.equal(hub.running, false);
    assert.equal(session.stage(), "released");
    assert.equal(session.primary(), "run");
    assert.equal(session.state.debug, null, "the cursor is back on line 1");
    const n = hub.writes.length;
    await tick(40);
    assert.deepEqual(hub.writes.slice(n), [], "no motion between Finish and Run");
    await run(session);
    assert.equal(hub.sources.length, 2, "Run sends the program: the gyro gets ready on the launch spot");
    assert.deepEqual(since(hub, n), ["F 10", "H 5", "F 10", "X"]);
    assert.equal(session.stage(), "plotting", "at the end of the run the robot is live, so the arrow keys add on");
    assert.equal(session.primary(), "finish");
    await press(session, "forward");
    assert.deepEqual(code(session), ["robot.straight(10)", "robot.turn(5, absolute=True)", "robot.straight(20)"]);
    check(session);
  });

  test("Finish while an arrow-key move is landing waits for it, so the move is in the code", async () => {
    const { hub, session } = await ready();
    hub.hold();
    session.move("forward");
    await tick(5);
    const finishing = session.finish();
    hub.release();
    await finishing;
    await until(session, atStart);
    assert.deepEqual(code(session), ["robot.straight(10)"]);
  });

  test("Finish from a pause part-way gives up the run; Stop is only for a moving robot", async () => {
    const { hub, session } = await ready({ lines: THREE });
    await run(session, () => session.step());
    assert.equal(session.stage(), "paused");
    assert.equal(session.canStop(), false);
    await session.finish();
    await until(session, atStart);
    assert.equal(session.state.callout, "CARRY BACK");
    assert.equal(hub.running, false);
    await session.move("forward"); // the robot back on the launch spot, ready
    await settled(session);
    hub.hold();
    session.go();
    await until(session, (s) => s.phase === "driving");
    assert.equal(session.stage(), "running");
    assert.equal(await session.finish(), false, "a moving robot is stopped with x, not finished");
    assert.match(session.state.message, /x stops it/);
    hub.release();
    await run(session, () => {});
  });

  test("Run as switches only with the robot let go or on the launch spot; live away from it, it is refused and nothing ends", async () => {
    const lines = ["robot.straight(100)", "# spot 1", "robot.turn(90, absolute=True)", "robot.straight(50)"];
    // released
    let { session } = await ready({ lines, config: { arcs: true } });
    await session.finish();
    await until(session, atStart);
    assert.equal(session.setKind("arc"), true);
    assert.equal(session.state.kind, "arc");
    assert.equal(session.setKind("steps"), true);
    // live on the launch spot: switches in place, the program stays
    await session.move("forward"); // gets the robot ready (that press doesn't drive)
    await settled(session);
    assert.equal(session.stage(), "start");
    assert.equal(session.setKind("arc"), true);
    assert.equal(session.stage(), "start");
    assert.equal(session.state.kind, "arc");
    session.setKind("steps");
    // paused part-way, at the end of a run, and plotting: refused, the robot stays live
    for (const where of ["paused", "end", "plotting"]) {
      let hub;
      ({ session, hub } = await ready({ lines, config: { arcs: true }, hub: new TestHub() }));
      if (where === "paused") await run(session, () => session.step());
      else await run(session);
      if (where === "plotting") await press(session, "forward");
      const stage = session.stage();
      assert.equal(stage, where === "paused" ? "paused" : "plotting", where);
      const n = hub.writes.length;
      assert.equal(session.setKind("arc"), false, where);
      assert.match(session.state.message, /Press Finish first/, where);
      await tick(30);
      assert.equal(session.stage(), stage, `${where}: nothing ended`);
      assert.equal(hub.running, true, where);
      assert.equal(session.state.kind, "steps", where);
      assert.deepEqual(since(hub, n), [], `${where}: nothing was sent`);
      // Finish, and then it switches
      await session.finish();
      await until(session, atStart, `${where}: the robot lets go`);
      assert.equal(session.setKind("arc"), true, where);
      assert.equal(session.state.kind, "arc", where);
      await session.disconnect();
    }
  });

  test("Run as after a run with the pretend hub at real-robot speed: Finish, then it switches", { timeout: 20000 }, async () => {
    const hub = new TestHub();
    hub.delayScale = 1;
    const session = makeSession({ lines: ["robot.straight(20)", "robot.turn(10)"], config: { arcs: true } });
    await session.connect(hub);
    await until(session, idle, "the green light", 8000);
    await session.go();
    await until(session, (s) => s.debug?.status === "finished" && idle(s), "the end of the run", 8000);
    assert.equal(session.setKind("arc"), false, "live at the end: Finish first");
    await session.finish();
    await until(session, atStart, "the robot to let go", 8000);
    assert.equal(session.setKind("arc"), true);
    assert.equal(session.state.kind, "arc");
    await session.disconnect();
  });

  test("Run as while the robot is letting go is refused, and nothing is switched afterwards", async () => {
    const { hub, session } = await ready({ lines: THREE, config: { arcs: true } });
    await run(session, () => session.step());
    const finishing = session.finish();
    assert.equal(session.stage(), "ending");
    assert.equal(session.setKind("arc"), false);
    assert.match(session.state.message, /letting go/);
    await finishing;
    await until(session, atStart);
    assert.equal(hub.running, false);
    assert.equal(session.state.kind, "steps");
    assert.equal(session.state.callout, "CARRY BACK");
  });

  test("Run as is refused only while the robot moves", async () => {
    const { hub, session } = await ready({ lines: THREE, config: { arcs: true } });
    hub.hold();
    session.go();
    await until(session, (s) => s.phase === "driving");
    assert.equal(session.setKind("arc"), false);
    assert.match(session.state.message, /Wait until the robot stops/);
    hub.release();
    await run(session, () => {});
  });
});

describe("changing a number keeps the robot and the code together", () => {
  test("live: the line just done moves the robot by the difference; lines it drove before can't change; lines ahead change without moving", async () => {
    const lines = ["robot.straight(99)", "robot.turn(30)", "robot.straight(40)", "robot.turn(90, absolute=True)", "left_arm.run_angle(200, 90)", "robot.straight(10)"];
    const { hub, session } = await ready({ lines });
    await run(session, () => session.step());
    let n = hub.writes.length;
    assert.deepEqual(session.canChange(0), { ok: true, moves: true });
    assert.deepEqual(session.setNumber(0, 0, "199"), { ok: true });
    await settled(session);
    assert.deepEqual(since(hub, n), ["F 100"], "straight(99) -> straight(199) drives 100 mm on");
    assert.equal(code(session)[0], "robot.straight(199)");
    // a line ahead: changed, nothing moves
    n = hub.writes.length;
    assert.deepEqual(session.canChange(2), { ok: true, moves: false });
    assert.deepEqual(session.setNumber(2, 0, "45"), { ok: true });
    assert.deepEqual(hub.writes.slice(n), []);
    await run(session, () => session.step());
    // the line before the one just done: no
    const before = session.canChange(0);
    assert.equal(before.ok, false);
    assert.match(before.error, /Press Finish/);
    assert.equal(session.setNumber(0, 0, "5").ok, false);
    n = hub.writes.length;
    assert.deepEqual(session.setNumber(1, 0, "45"), { ok: true });
    await settled(session);
    assert.deepEqual(since(hub, n), ["T 15"], "a relative turn turns by the difference");
    await run(session, () => session.step());
    await run(session, () => session.step());
    n = hub.writes.length;
    assert.deepEqual(session.setNumber(3, 0, "60"), { ok: true });
    await settled(session);
    assert.deepEqual(since(hub, n), ["H 60"], "an absolute turn turns to the new heading");
    await run(session, () => session.step());
    n = hub.writes.length;
    assert.deepEqual(session.setNumber(4, 1, "120"), { ok: true });
    await settled(session);
    assert.deepEqual(since(hub, n), ["A D 200 30"], "a motor line turns the motor by the difference");
    n = hub.writes.length;
    assert.deepEqual(session.setNumber(4, 0, "300"), { ok: true });
    assert.deepEqual(hub.writes.slice(n), [], "a new speed moves nothing");
    check(session);
  });

  test("an arc's radius can't change while live; at the end the last line still moves the robot", async () => {
    const { hub, session } = await ready({ lines: ["robot.arc(radius=150, angle=45)"] });
    await run(session);
    assert.equal(session.stage(), "plotting");
    assert.match(session.setNumber(0, 0, "200").error, /radius/);
    const n = hub.writes.length;
    assert.deepEqual(session.setNumber(0, 1, "60"), { ok: true });
    await settled(session);
    assert.deepEqual(since(hub, n), ["R 150 15"]);
  });

  test("released: any number and any line can change, and nothing moves", async () => {
    const { hub, session } = await ready({ lines: THREE });
    await run(session);
    await session.finish();
    await until(session, atStart);
    const n = hub.writes.length;
    for (const i of [0, 1, 2]) assert.deepEqual(session.canChange(i), { ok: true, moves: false });
    assert.deepEqual(session.setNumber(0, 0, "300"), { ok: true });
    assert.deepEqual(session.setNumber(2, 0, "70"), { ok: true });
    assert.equal(session.deleteLine(1), true);
    await tick(30);
    assert.deepEqual(hub.writes.slice(n), []);
    assert.deepEqual(code(session), ["robot.straight(300)", "robot.straight(70)"]);
  });
});

describe("step sizes and landing", () => {
  test("the presets: 10, 25, 50, 100 mm and 5, 10, 15, 30 degrees", () => {
    assert.deepEqual(STEPS.map((s) => s[0]), [10, 25, 50, 100]);
    assert.deepEqual(STEPS.map((s) => s[1]), [5, 10, 15, 30]);
    assert.equal(new Session({ config: defaults() }).state.stepIndex, 1, "25 mm · 10° to begin with");
  });

  test("a move that lands short and holds is written as asked: the drive base's target is the truth", async () => {
    const { hub, session } = await ready();
    // like a real robot: it stops inside the drive base's own tolerance (gear lash,
    // friction) and holds there; the next move starts from the target, not from there
    hub.landing.short = { mm: 2, deg: 2 };
    session.setStep(2); // 50 mm · 15°
    await press(session, "right");
    assert.deepEqual(code(session), ["robot.turn(15, absolute=True)"], "13.2 measured, 15 asked: 15");
    await press(session, "right");
    assert.deepEqual(code(session), ["robot.turn(30, absolute=True)"], "the next turn counts from 15, not from 13");
    await press(session, "forward");
    assert.deepEqual(code(session), ["robot.turn(30, absolute=True)", "robot.straight(50)"], "48 measured, 50 asked: 50");
    const [x, y, heading] = session.state.jog.pose;
    assert.equal(heading, 30, "the map faces where the code says");
    assert.ok(Math.abs(x - 50 * Math.cos(Math.PI / 6)) < 1e-9 && Math.abs(y - 25) < 1e-9, `the map is where the code says: ${x}, ${y}`);
    await press(session, "back");
    assert.deepEqual(code(session), ["robot.turn(30, absolute=True)"], "back 50 takes the 50 back exactly");
  });

  test("a move that gets stuck is written as far as it really went", async () => {
    const { hub, session } = await ready();
    hub.landing.blocked = true; // it gets 40% of the way, then the hub says STALLED
    session.setStep(3); // 100 mm · 30°
    await press(session, "forward");
    assert.deepEqual(code(session), ["robot.straight(40)"]);
    assert.match(session.state.message, /got stuck/);
    await press(session, "right");
    assert.deepEqual(code(session), ["robot.straight(40)", "robot.turn(12, absolute=True)"], "a turn that got stuck at 12 of 30");
    assert.equal(session.state.jog.pose[2], 12);
    hub.landing.blocked = false;
    await press(session, "right");
    assert.deepEqual(code(session), ["robot.straight(40)", "robot.turn(42, absolute=True)"], "free again: from where it really is");
  });

  test("a second press goes out as soon as the first move is done: no wait in between", async () => {
    const { hub, session } = await ready();
    hub.landing.short = { mm: 2, deg: 2 };
    session.setStep(1); // 25 mm
    const at = [];
    hub.on("line", (l) => l.startsWith("AT ") && at.push(Date.now()));
    const sent = [];
    const real = hub.writeLine.bind(hub);
    hub.writeLine = (text) => (text.startsWith("F ") && sent.push(Date.now()), real(text));
    const before = at.length;
    session.move("forward");
    session.move("forward"); // pressed while the first is moving: it waits its turn
    await settled(session);
    assert.equal(sent.length, 2);
    assert.ok(sent[1] - at[before] < 50, `the second went ${sent[1] - at[before]} ms after the first landed`);
    assert.deepEqual(code(session), ["robot.straight(50)"]);
  });

  test("the hub program keeps the drive base's own tolerances and gives up a stuck move", async () => {
    const { hub, session } = await ready({ lines: THREE });
    const source = hub.sources[0];
    assert.doesNotMatch(source, /target_tolerances\(speed=/, "no tighter landing than the drive base's own: the motors can't reach it, they hum");
    assert.doesNotMatch(source, /StopWatch|settle\(/, "no waiting after done()");
    assert.match(source, /robot\.stalled\(\)/);
    assert.match(source, /print\("TOL", robot\.distance_control\.target_tolerances\(\)\[1\]/);
    await run(session, () => session.step());
    assert.ok(hub.writes.includes("S 150 90 1"), "a pause sets the arrow keys' speed");
    await run(session);
    assert.ok(hub.writes.includes("S 350 350"), "code lines run as the copied code does");
  });

  test("the tolerance the hub reports is the one used", async () => {
    const { session } = await ready();
    assert.deepEqual(session._tol, { mm: 13, deg: 13 });
  });
});
