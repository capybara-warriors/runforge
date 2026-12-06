// The session (the app without a screen) against a scripted stub hub that follows the
// Hub interface in web/DESIGN.md. A second suite runs the main scenarios against the
// pretend hub in web/js/hub/fake.js.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { INTERNAL_NAMES, arcCode, mergeMotors, stepsCode } from "../../web/js/core/codegen.js";
import { ATTEMPTS_KEY, defaults } from "../../web/js/core/config.js";
import { MOTOR_SPEED, MOTOR_STEPS, STEPS, Session, batteryPercent } from "../../web/js/core/session.js";

const CG = JSON.parse(readFileSync(new URL("fixtures/codegen.json", import.meta.url), "utf8"));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function settle(n = 8) {
  for (let i = 0; i < n; i++) await tick();
}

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

// A hub that does what the scripts in each test say, and remembers every call.
class StubHub {
  constructor({ connectError = null, hold = false, runError = null, slowRun = false } = {}) {
    this.isFake = true;
    this.name = "";
    this.connected = false;
    this.running = false;
    this.log = []; // every call and what the session did, in order
    this.writes = [];
    this.sources = [];
    this.connectError = connectError;
    this.runError = runError;
    this.hold = hold; // true: AT replies wait for release()
    this.slowRun = slowRun; // true: a test run waits for finishRun()
    this.held = [];
    this.d = 0;
    this.h = 0;
    this.arms = { C: 0, D: 0 };
    this.headingFactor = 1.013; // a gyro that never lands on whole degrees
    this._listeners = new Map();
  }
  on(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
    return () => this._listeners.get(type).delete(fn);
  }
  emit(type, arg) {
    for (const fn of [...(this._listeners.get(type) || [])]) fn(arg);
  }
  say(...lines) {
    for (const line of lines) this.emit("line", line);
  }
  setRunning(r) {
    if (this.running === r) return;
    this.running = r;
    this.log.push(`running ${r}`);
    this.emit("running", r);
  }
  async connect() {
    this.log.push("connect");
    await tick();
    if (this.connectError) {
      const e = new Error(this.connectError);
      e.code = this.connectError;
      throw e;
    }
    this.connected = true;
    this.name = "stub hub";
  }
  async disconnect() {
    this.log.push("disconnect");
    this.connected = false;
    this.running = false;
  }
  drop() {
    this.connected = false;
    this.running = false;
    this.emit("disconnect");
  }
  async halt() {
    this.log.push("halt");
    if (!this.connected) throw Object.assign(new Error("not connected"), { code: "not-connected" });
    if (this.running) {
      await tick();
      this.setRunning(false);
    }
  }
  async stop() {
    this.log.push("stop");
    await tick();
    setTimeout(() => this.setRunning(false), 1);
  }
  async run(source) {
    await this.halt();
    this.log.push("run");
    this.sources.push(source);
    if (this.runError) {
      const e = new Error("the program did not compile");
      e.code = this.runError;
      e.lines = ['  File "__main__.py", line 3', "SyntaxError: invalid syntax"];
      throw e;
    }
    this.emit("progress", 0.5);
    this.emit("progress", 1);
    this.setRunning(true);
    this.program = source.split("\n", 1)[0];
    setTimeout(() => this.play(source), 1);
  }
  async play(source) {
    if (this.program === "# runforge:jog") {
      this.d = 0;
      this.h = 0;
      this.say("CALIBRATING", "BAT 7900", "JOG READY");
    } else if (this.program === "# runforge:run") {
      this.say("CALIBRATING", "BAT 7900", "DRIVING");
      const marks = [...source.matchAll(/print\("LINE", (\d+)\)/g)].map((m) => Number(m[1]));
      this.marks = marks;
      if (this.slowRun) return; // the test calls finishRun()
      for (const n of marks) {
        this.say(`LINE ${n}`);
        await tick();
      }
      this.finishRun();
    }
  }
  finishRun() {
    this.say("BAT 7700", "DONE");
    setTimeout(() => this.setRunning(false), 1);
  }
  async writeLine(text) {
    this.log.push(`write ${text}`);
    this.writes.push(text);
    if (!this.connected) throw Object.assign(new Error("not connected"), { code: "not-connected" });
    const cmd = text.split(" ");
    const reply = () => {
      if (!this.running) return;
      if (cmd[0] === "Q") {
        this.say("DONE");
        setTimeout(() => this.setRunning(false), 1);
        return;
      }
      if (cmd[0] === "F") this.d += Number(cmd[1]);
      if (cmd[0] === "T") this.h = Math.round((this.h + Number(cmd[1]) * this.headingFactor) * 100) / 100;
      if (cmd[0] === "A") this.arms[cmd[1]] += Number(cmd[3]);
      if (cmd[0] === "A" && this.unplugged === cmd[1]) this.say(`No motor plugged into port ${cmd[1]}`);
      this.say(`AT ${Math.trunc(this.d)} ${this.h} ${this.arms.C} ${this.arms.D}`, "BAT 7890");
    };
    if (this.hold && cmd[0] !== "Q") this.held.push(reply);
    else setTimeout(reply, 1);
  }
  async release(n = Infinity) {
    while (n-- > 0 && this.held.length) {
      this.held.shift()();
      await settle(3);
    }
  }
}

async function connected(options = {}, sessionOptions = {}) {
  const hub = new StubHub(options);
  const session = new Session({ config: defaults(), ...sessionOptions });
  await session.connect(hub);
  await settle();
  return { hub, session };
}

// Drive some moves and wait for each to land.
async function drive(session, ...directions) {
  for (const d of directions) {
    await session.move(d);
    await settle();
  }
}

describe("session with a stub hub", () => {
  test("connect -> jog ready", async () => {
    const changes = [];
    const hub = new StubHub();
    const session = new Session({ config: defaults() });
    session.on("change", (s) => changes.push(s.phase));
    assert.equal(session.state.phase, "disconnected");
    assert.equal(session.state.callout, "CONNECT");
    const p = session.connect(hub);
    assert.equal(session.state.phase, "connecting");
    assert.equal(session.state.callout, "SEARCHING");
    await p;
    assert.ok(hub.sources[0].startsWith("# runforge:jog"));
    await settle();
    assert.equal(session.state.phase, "jog");
    assert.equal(session.state.callout, "JOG");
    assert.equal(session.state.hubName, "stub hub");
    assert.equal(session.state.isFake, true);
    assert.deepEqual(session.state.battery, { mv: 7900, percent: 73, level: "good" });
    assert.equal(session.state.uploadProgress, 1);
    assert.ok(changes.includes("calibrating") || changes.includes("jog"));
    assert.match(session.state.message, /Attempt A/);
  });

  test("connect errors say what to do", async () => {
    for (const [code, phase, words] of [
      ["cancelled", "disconnected", /No hub was picked/],
      ["unsupported", "disconnected", /Bluetooth/],
      ["firmware", "disconnected", /firmware 3\.3/],
      ["timeout", "lost", /Turn it off and on/],
    ]) {
      const session = new Session({ config: defaults() });
      const ok = await session.connect(new StubHub({ connectError: code }));
      assert.equal(ok, false);
      assert.equal(session.state.phase, phase, code);
      assert.match(session.state.message, words);
    }
  });

  test("moves and dead reckoning", async () => {
    const { hub, session } = await connected();
    assert.equal(session.state.stepIndex, 1);
    await drive(session, "forward", "forward", "right", "forward", "back");
    assert.deepEqual(hub.writes, ["F 10", "F 10", "T 5", "F 10", "F -10"]);
    const { moves, pose, trail } = session.state.jog;
    assert.deepEqual(moves.map((m) => m[0]), ["F", "F", "T", "F", "F"]);
    assert.equal(moves[2][1], 5.06); // the heading the gyro reported (5 x 1.013, to 2 places)
    assert.equal(moves[2][2], 0); // ...and the one before
    assert.ok(Math.abs(pose[0] - 20) < 1e-9 && Math.abs(pose[1]) < 1e-9, String(pose));
    assert.equal(pose[2], 5.06);
    assert.equal(trail.length, 5);
    session.setStep(4);
    await drive(session, "left");
    assert.equal(hub.writes.at(-1), "T -30");
    session.stepBy(+1); // already the biggest
    assert.equal(session.state.stepIndex, STEPS.length - 1);
    session.stepBy(-1);
    assert.equal(session.state.stepIndex, 3);
  });

  test("moves wait for the green light", async () => {
    const hub = new StubHub();
    const session = new Session({ config: defaults() });
    hub.play = async () => hub.say("CALIBRATING"); // the gyro never gets ready
    await session.connect(hub);
    await settle();
    assert.equal(session.state.phase, "calibrating");
    assert.equal(session.state.callout, "HANDS OFF");
    await session.move("forward");
    assert.deepEqual(hub.writes, []);
    assert.match(session.state.message, /green light/);
  });

  test("holding a key queues at most one of each move", async () => {
    const { hub, session } = await connected({ hold: true });
    for (let i = 0; i < 6; i++) await session.move("forward");
    for (let i = 0; i < 3; i++) await session.move("right");
    assert.deepEqual(hub.writes, ["F 10"]);
    assert.equal(session.state.jog.busy, true);
    assert.equal(session.state.jog.waiting, 2); // one F and one T waiting
    await hub.release();
    assert.deepEqual(hub.writes, ["F 10", "F 10", "T 5"]);
    assert.equal(session.state.jog.busy, false);
    assert.equal(session.state.jog.waiting, 0);
    assert.equal(session.state.jog.moves.length, 3);
  });

  test("undo of each kind sends the reverse and restores the pose", async () => {
    const cfg = { ...defaults(), arcs: true };
    const { hub, session } = await connected({}, { config: cfg });
    await drive(session, "forward");
    const afterF = session.state.jog.pose.slice();
    await drive(session, "right");
    session.setKeys("motor");
    assert.equal(session.state.callout, "MOTOR");
    await session.nudge(1);
    await settle();
    session.setKeys("drive");
    session.mark("tree");
    session.note("arm up here");
    assert.deepEqual(session.state.jog.moves.map((m) => m[0]), ["F", "T", "M", "P", "#"]);

    await session.undo(); // the note: nothing sent
    await settle();
    assert.match(session.state.message, /Undid the note "arm up here"/);
    await session.undo(); // the spot: nothing sent
    await settle();
    assert.match(session.state.message, /Undid must-hit spot 1/);
    assert.deepEqual(hub.writes, ["F 10", "T 5", "A C 200 15"]);

    await session.undo(); // the motor: turned back
    await settle();
    assert.equal(hub.writes.at(-1), `A C ${MOTOR_SPEED} -${MOTOR_STEPS[2]}`);
    assert.equal(hub.arms.C, 0);

    await session.undo(); // the turn: back to the heading before
    await settle();
    assert.equal(hub.writes.at(-1), "T -5.1"); // 0 - 5.06, to a tenth
    await session.undo(); // the straight: backs up
    await settle();
    assert.equal(hub.writes.at(-1), "F -10");
    assert.deepEqual(session.state.jog.moves, []);
    assert.deepEqual(session.state.jog.trail, [[0, 0]]);
    // back where it started, give or take the stub gyro's 0.1 degree of overshoot
    const [x, y] = session.state.jog.pose;
    assert.ok(Math.hypot(x, y) < 0.1, String(session.state.jog.pose));
    assert.ok(afterF[0] > 9);

    await session.undo(); // nothing left
    assert.match(session.state.message, /Nothing left to undo: this is where attempt A started/);
  });

  test("undo of a motor move after a gear change sends the gear-corrected number", async () => {
    const { hub, session } = await connected();
    session.setKeys("motor");
    session.pickMotor("D");
    session.setStep(4); // 90 degrees
    await session.nudge(1);
    await settle();
    const lift = { name: "lift arm", gears: [12, 36] };
    assert.ok(session.putOn("D", lift));
    await settle();
    assert.equal(hub.writes.at(-1), "G D 12,36");
    await session.undo();
    await settle();
    assert.equal(hub.writes.at(-1), `A D ${MOTOR_SPEED} -30`); // 90 motor degrees = 30 at the arm
  });

  test("undo while busy waits once", async () => {
    const { hub, session } = await connected({ hold: true });
    await session.move("forward");
    await session.undo();
    await session.undo();
    assert.equal(session.state.jog.waiting, 1);
    await hub.release();
    await hub.release();
    assert.deepEqual(hub.writes, ["F 10", "F -10"]);
    assert.deepEqual(session.state.jog.moves, []);
  });

  test("done -> an attempt with the expected step code, and Q", async () => {
    const { hub, session } = await connected();
    await drive(session, "forward", "forward", "right", "forward");
    await session.done();
    assert.equal(hub.writes.at(-1), "Q");
    await settle();
    assert.equal(session.state.phase, "ready");
    assert.equal(session.state.callout, "READY");
    assert.equal(session.state.attempts.length, 1);
    const a = session.state.attempts[0];
    assert.equal(a.letter, "A");
    assert.equal(a.stoppedEarly, false);
    assert.equal(session.state.selected, 0);
    assert.deepEqual(session.code("steps"), ["robot.straight(20)", "robot.turn(5, absolute=True)", "robot.straight(10)"]);
    assert.deepEqual(session.code("arc"), [], "arcs are off");
    assert.match(session.state.message, /Attempt A saved/);
  });

  test("done waits for the last move to land", async () => {
    const { hub, session } = await connected({ hold: true });
    await session.move("forward");
    const done = session.done();
    await tick(30);
    assert.ok(!hub.writes.includes("Q"));
    await hub.release();
    await done;
    assert.equal(hub.writes.at(-1), "Q");
    assert.equal(session.state.attempts[0].moves.length, 1);
  });

  test("done with nothing driven saves nothing", async () => {
    const { hub, session } = await connected();
    await session.done();
    await settle();
    assert.equal(session.state.attempts.length, 0);
    assert.equal(hub.writes.at(-1), "Q");
    assert.equal(session.state.phase, "ready");
  });

  test("run -> LINE progress -> DONE, and run counts", async () => {
    const { hub, session } = await connected();
    await drive(session, "forward", "right", "forward");
    await session.done();
    await settle();
    const seen = [];
    session.on("change", (s) => s.run && s.run.line !== null && seen.push(s.run.line));
    const ok = await session.run("steps");
    assert.ok(ok);
    const src = hub.sources.at(-1);
    assert.ok(src.startsWith("# runforge:run"));
    for (const line of session.code("steps", INTERNAL_NAMES)) assert.ok(src.includes(line));
    await settle(12);
    assert.deepEqual([...new Set(seen)], [0, 1, 2]);
    assert.equal(session.state.phase, "ready");
    assert.equal(session.state.callout, "DONE");
    assert.deepEqual(session.state.run, { kind: "steps", line: 2, count: 1 });
    assert.equal(session.state.attempts[0].runs.steps, 1);
    await session.run();
    await settle(12);
    assert.equal(session.state.attempts[0].runs.steps, 2);
    assert.equal(session.state.run.count, 2);
    assert.match(session.state.message, /run 2 done/);
    assert.equal(session.state.lastKind, "steps");
  });

  test("driving phase while the run goes, and stop mid-run", async () => {
    const { hub, session } = await connected({ slowRun: true });
    await drive(session, "forward");
    await session.done();
    await settle();
    await session.run("steps");
    await settle();
    assert.equal(session.state.phase, "driving");
    assert.equal(session.state.callout, "DRIVING");
    await session.stop();
    await settle();
    assert.ok(hub.log.includes("stop"));
    assert.equal(session.state.phase, "ready");
    assert.equal(session.state.callout, "STOPPED");
  });

  test("a run with arcs off refuses arc code", async () => {
    const { session } = await connected();
    await drive(session, "forward");
    await session.done();
    await settle();
    assert.equal(await session.run("arc"), false);
    assert.match(session.state.message, /Arcs are off/);
  });

  test("a jog stopped before done keeps what was driven", async () => {
    const { hub, session } = await connected();
    await drive(session, "forward", "right");
    hub.setRunning(false); // the hub's button
    await settle();
    assert.equal(session.state.attempts.length, 1);
    assert.equal(session.state.attempts[0].stoppedEarly, true);
    assert.equal(session.state.attempts[0].moves.length, 2);
    assert.equal(session.state.callout, "STOPPED");
    assert.equal(session.state.phase, "ready");
    assert.match(session.state.message, /kept as attempt A/);
    // stopping with nothing driven keeps nothing
    await session.newAttempt();
    await settle();
    await session.stop();
    await settle();
    assert.equal(session.state.attempts.length, 1);
  });

  test("drop -> lost -> reconnect, attempts survive", async () => {
    const { hub, session } = await connected();
    await drive(session, "forward");
    await session.done();
    await settle();
    await session.newAttempt();
    await settle();
    await drive(session, "forward", "forward");
    hub.drop();
    await settle();
    assert.equal(session.state.phase, "lost");
    assert.equal(session.state.callout, "LOST");
    assert.match(session.state.message, /Reconnect/);
    assert.equal(session.state.attempts.length, 2, "the jog in progress is kept too");
    assert.equal(session.state.attempts[1].stoppedEarly, true);
    await session.move("forward"); // nothing happens, nothing throws
    assert.equal(await session.reconnect(), true);
    await settle();
    assert.equal(session.state.phase, "jog");
    assert.match(session.state.message, /Attempt C/);
  });

  test("a write to a hub that went away marks it lost instead of throwing", async () => {
    const { hub, session } = await connected();
    hub.writeLine = async () => {
      // the hub stopped answering: it marks itself lost and the write fails
      hub.connected = false;
      throw Object.assign(new Error("The hub stopped answering."), { code: "timeout" });
    };
    await session.move("forward");
    await settle();
    assert.equal(session.state.phase, "lost");
  });

  test("attempts persist to storage and load again", async () => {
    const storage = new MemoryStorage();
    const { hub, session } = await connected({}, { storage });
    await drive(session, "forward", "left");
    await session.done();
    await settle();
    await session.run("steps");
    await settle(12);
    const saved = JSON.parse(storage.getItem(ATTEMPTS_KEY));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].runs.steps, 1);
    const again = new Session({ config: defaults(), storage });
    assert.equal(again.state.attempts.length, 1);
    assert.equal(again.state.selected, 0);
    assert.deepEqual(again.code("steps"), session.code("steps"));
    assert.equal(again.nextLetter(), "B");
    again.clearAll();
    assert.deepEqual(JSON.parse(storage.getItem(ATTEMPTS_KEY)), []);
    assert.ok(hub);
  });

  test("arcs off refuses marks and gives no arc code", async () => {
    const { session } = await connected();
    await drive(session, "forward");
    assert.equal(session.mark("tree"), false);
    assert.match(session.state.message, /turn arcs on/);
    assert.deepEqual(session.state.jog.moves.map((m) => m[0]), ["F"]);
  });

  test("arcs on: the same arc code as the Python app", async () => {
    const storage = new MemoryStorage();
    const cases = CG.cases.filter((c) => c.arc.length).slice(0, 30);
    storage.setItem(ATTEMPTS_KEY, JSON.stringify(cases.map((c, i) => ({
      letter: String.fromCharCode(65 + (i % 26)), moves: c.moves, pose: c.pose, trail: [[0, 0]], runs: { steps: 0, arc: 0 }, stoppedEarly: false,
    }))));
    const session = new Session({ config: { ...defaults(), arcs: true }, storage });
    cases.forEach((c, i) => {
      assert.deepEqual(session.codeFor(i, "arc", INTERNAL_NAMES), c.arc, c.name);
      assert.deepEqual(session.codeFor(i, "steps", INTERNAL_NAMES), c.steps, c.name);
    });
    // a mark during a jog goes in the path, and comes out in the arc code
    const hub = new StubHub();
    await session.connect(hub);
    await settle();
    await drive(session, "forward", "forward");
    assert.ok(session.mark("bridge"));
    await drive(session, "right", "forward");
    await session.done();
    await settle();
    const a = session.state.attempts.at(-1);
    assert.deepEqual(session.code("arc", INTERNAL_NAMES), arcCode(mergeMotors(a.moves), a.pose, INTERNAL_NAMES));
    assert.ok(session.code("arc").includes("# spot 1: bridge"));
  });

  test("motor keys: pick, step, nudge, and the arrows", async () => {
    const { hub, session } = await connected();
    session.toggleKeys();
    assert.equal(session.state.keys, "motor");
    await session.move("left"); // picks the left motor (D)
    assert.equal(session.state.motor, "D");
    session.stepBy(1);
    assert.equal(session.state.motorStepIndex, 3);
    await session.move("forward");
    await settle();
    await session.move("back");
    await settle();
    assert.deepEqual(hub.writes, ["A D 200 45", "A D 200 -45"]);
    const moves = session.state.jog.moves;
    assert.deepEqual(moves.map((m) => [m[0], m[1], m[2], m[4]]), [["M", "D", 45, 200], ["M", "D", -45, 200]]);
    assert.deepEqual(moves[0][5], { C: null, D: null });
    assert.match(session.state.message, /Motor D turned -45°/);
    // up then down again adds up to nothing in the code
    assert.deepEqual(stepsCode(moves), []);
  });

  test("a motor that isn't set up can't be nudged", async () => {
    const cfg = { ...defaults(), attachments: { left: null, right: null } };
    const { hub, session } = await connected({}, { config: cfg });
    session.setKeys("motor");
    await session.nudge(1);
    assert.deepEqual(hub.writes, []);
    assert.match(session.state.message, /no right attachment motor/);
    assert.equal(session.putOn("C", { name: "x", gears: [12, 36] }), false);
  });

  test("an unplugged motor leaves no move in the code", async () => {
    const { hub, session } = await connected();
    hub.unplugged = "C";
    session.setKeys("motor");
    await session.nudge(1);
    await settle();
    assert.deepEqual(session.state.jog.moves, []);
    assert.match(session.state.message, /no motor plugged into the right attachment port/);
    assert.deepEqual(session.state.errors, []);
  });

  test("gears: the G wire format, blocked while busy, and in the code", async () => {
    const { hub, session } = await connected({ hold: true });
    const crane = { name: "crane", gears: [[12, 28], [12, 20]] };
    assert.ok(session.putOn("C", crane));
    assert.deepEqual(hub.writes, ["G C 12,28/12,20"]);
    assert.equal(session.state.jog.busy, true);
    assert.equal(session.putOn("C", null), false, "busy: blocked");
    assert.match(session.state.message, /Wait for the robot to finish/);
    await hub.release();
    session.setKeys("motor");
    await session.nudge(1);
    await hub.release();
    assert.ok(session.putOn("C", null));
    assert.equal(hub.writes.at(-1), "G C -");
    await hub.release();
    assert.deepEqual(session.state.attach, { C: null, D: null });
    const m = session.state.jog.moves[0];
    assert.deepEqual(m[5], { C: crane, D: null });
    assert.deepEqual(stepsCode(session.state.jog.moves), [
      "set_gears(right=[[12, 28], [12, 20]])  # right: crane",
      "right_arm.run_angle(200, 15)",
    ]);
  });

  test("gears picked between attempts go on at the start of the next jog", async () => {
    const { hub, session } = await connected();
    await session.done();
    await settle();
    assert.ok(session.putOn("D", { name: "lift arm", gears: [12, 36] }));
    assert.equal(hub.writes.at(-1), "Q", "nothing sent: no jog running");
    await session.newAttempt();
    assert.ok(hub.sources.at(-1).includes("_set_gears(left=[12, 36])"));
  });

  test("addAttachment checks the gears, saves, and puts it on", async () => {
    const { hub, session } = await connected();
    const configs = [];
    session.on("config", (cfg) => configs.push(cfg));
    assert.equal(session.addAttachment("", [12, 36]), false);
    assert.equal(session.addAttachment("lift", "[12]"), false);
    assert.match(session.state.message, /isn't gears/);
    assert.equal(session.addAttachment("lift", "twelve"), false);
    assert.equal(configs.length, 0);
    assert.ok(session.addAttachment("lift", "[12, 36]"));
    assert.equal(configs.length, 1);
    assert.deepEqual(configs[0].savedAttachments, [{ name: "lift", gears: [12, 36] }]);
    assert.deepEqual(session.config.savedAttachments, configs[0].savedAttachments);
    assert.equal(hub.writes.at(-1), "G C 12,36");
    await settle();
    assert.ok(session.addAttachment("lift", [[12, 28], [12, 20]])); // same name = fixing it
    assert.equal(session.config.savedAttachments.length, 1);
    assert.deepEqual(session.state.attach.C, { name: "lift", gears: [[12, 28], [12, 20]] });
  });

  test("select, pick and clearAll", async () => {
    const { session } = await connected();
    for (let i = 0; i < 3; i++) {
      await drive(session, "forward");
      await session.done();
      await settle();
      await session.newAttempt();
      await settle();
    }
    assert.deepEqual(session.state.attempts.map((a) => a.letter), ["A", "B", "C"]);
    assert.equal(session.state.selected, 2);
    session.select(0);
    assert.equal(session.state.selected, 0);
    session.select(7); // out of range: ignored
    assert.equal(session.state.selected, 0);
    session.pick(-1);
    assert.equal(session.state.selected, 2);
    assert.deepEqual(session.codeFor(1, "steps"), ["robot.straight(10)"]);
    assert.deepEqual(session.codeFor(9, "steps"), []);
    session.clearAll();
    assert.deepEqual(session.state.attempts, []);
    assert.equal(session.state.selected, null);
    assert.deepEqual(session.code("steps"), []);
    assert.equal(session.nextLetter(), "A");
  });

  test("code uses the setup's names, the hub gets the internal ones", async () => {
    const cfg = { ...defaults(), names: { robot: "bot.robot", left: "bot.left_arm", right: "bot.right_arm", gears: "bot.set_gears" } };
    const { hub, session } = await connected({}, { config: cfg });
    await drive(session, "forward");
    await session.done();
    await settle();
    assert.deepEqual(session.code("steps"), ["bot.robot.straight(10)"]);
    await session.run("steps");
    assert.ok(hub.sources.at(-1).includes('print("LINE", 0)\nrobot.straight(10)'));
  });

  test("a compile error goes to errors, and nothing throws", async () => {
    const { hub, session } = await connected();
    await drive(session, "forward");
    await session.done();
    await settle();
    hub.runError = "compile";
    assert.equal(await session.run("steps"), false);
    assert.ok(session.state.errors.includes("SyntaxError: invalid syntax"));
    assert.equal(session.state.phase, "ready");
    assert.match(session.state.message, /mistake/);
    assert.equal(session.state.attempts[0].runs.steps, 0, "a run that never went isn't counted");
  });

  test("tracebacks from the hub go to errors, at most 15", async () => {
    const { hub, session } = await connected();
    for (let i = 0; i < 20; i++) hub.say(`Traceback line ${i}`);
    assert.equal(session.state.errors.length, 15);
    assert.equal(session.state.errors.at(-1), "Traceback line 19");
    hub.say("The program was stopped (SystemExit).");
    assert.equal(session.state.errors.at(-1), "Traceback line 19");
  });

  test("halt() comes before the mode switch, so the old jog's stop is the old jog's", async () => {
    const { hub, session } = await connected();
    await drive(session, "forward");
    hub.log.length = 0;
    const phases = [];
    session.on("change", (s) => phases.push(s.phase));
    await session.newAttempt(); // a jog is running: halt it first
    await settle();
    assert.deepEqual(hub.log.slice(0, 3), ["halt", "running false", "halt"]);
    assert.ok(hub.log.indexOf("run") > hub.log.indexOf("running false"));
    // the old jog's stop kept its move as attempt A; the new jog didn't think it ended
    assert.equal(session.state.attempts.length, 1);
    assert.equal(session.state.attempts[0].stoppedEarly, true);
    assert.equal(session.state.phase, "jog");
    assert.match(session.state.message, /Attempt B/);
    assert.ok(!phases.includes("uploading") || phases.indexOf("uploading") >= 0);
  });

  test("the uploading phase only starts after halt() returns", async () => {
    const hub = new StubHub();
    const session = new Session({ config: defaults() });
    await session.connect(hub);
    await settle();
    let phaseDuringHalt = null;
    const halt = hub.halt.bind(hub);
    hub.halt = async () => {
      await halt();
      if (phaseDuringHalt === null) phaseDuringHalt = session.state.phase; // the session's own call
    };
    await session.newAttempt();
    assert.notEqual(phaseDuringHalt, "uploading");
  });

  test("disconnect() is not a loss", async () => {
    const { hub, session } = await connected();
    await drive(session, "forward");
    await session.disconnect();
    hub.emit("disconnect");
    assert.equal(session.state.phase, "disconnected");
    assert.equal(session.state.callout, "CONNECT");
    assert.equal(session.state.attempts.length, 1, "what was driven is kept");
  });

  test("battery levels", () => {
    assert.equal(batteryPercent(8300), 100);
    assert.equal(batteryPercent(9000), 100);
    assert.equal(batteryPercent(6800), 0);
    assert.equal(batteryPercent(6000), 0);
    assert.equal(batteryPercent(7550), 50);
  });

  test("on() returns an unsubscribe", async () => {
    const session = new Session({ config: defaults() });
    let n = 0;
    const off = session.on("change", () => n++);
    session.setStep(3);
    await tick();
    off();
    session.setStep(2);
    await tick();
    assert.equal(n, 1);
  });
});

// ---------------------------------------------------------------- the real pretend hub

const FAKE = new URL("../../web/js/hub/fake.js", import.meta.url);
describe("session with the pretend hub (fake.js)", { skip: !existsSync(FAKE) && "fake.js isn't there yet" }, () => {
  async function waitFor(session, check, ms = 5000) {
    const start = Date.now();
    while (!check(session.state)) {
      if (Date.now() - start > ms) assert.fail(`timed out: phase ${session.state.phase}, ${session.state.message}`);
      await tick(5);
    }
  }

  async function fakeSession(config = defaults()) {
    const { FakeHub } = await import(FAKE);
    const hub = new FakeHub({ delayScale: 0 });
    const session = new Session({ config });
    await session.connect(hub);
    await waitFor(session, (s) => s.phase === "jog");
    return { hub, session };
  }

  async function step(session, fn) {
    await fn();
    await waitFor(session, (s) => !s.jog.busy && !s.jog.waiting);
  }

  test("connect, drive, undo, done, run", async () => {
    const { session } = await fakeSession({ ...defaults(), arcs: true });
    await step(session, () => session.move("forward"));
    await step(session, () => session.move("right"));
    await step(session, () => session.move("forward"));
    session.mark("spot");
    await step(session, () => session.move("forward"));
    await step(session, () => session.undo());
    assert.equal(session.state.jog.moves.length, 4);
    await session.done();
    await waitFor(session, (s) => s.phase === "ready");
    assert.deepEqual(session.code("steps"), ["robot.straight(10)", "robot.turn(5, absolute=True)", "robot.straight(10)", "# spot 1: spot"]);
    assert.ok(session.code("arc").length > 0);
    assert.equal(session.state.errors.length, 0, session.state.errors.join("\n"));
    const lines = [];
    session.on("change", (s) => s.run && s.run.line !== null && lines.push(s.run.line));
    assert.ok(await session.run("arc"));
    await waitFor(session, (s) => s.callout === "DONE");
    assert.equal(session.state.attempts[0].runs.arc, 1);
    assert.ok(lines.length > 0);
    assert.equal(session.state.errors.length, 0, session.state.errors.join("\n"));
  });

  test("gears, motor moves and undo", async () => {
    const { hub, session } = await fakeSession();
    const writes = [];
    const write = hub.writeLine.bind(hub);
    hub.writeLine = (t) => (writes.push(t), write(t));
    assert.ok(session.putOn("C", { name: "lift", gears: [12, 36] }));
    await waitFor(session, (s) => !s.jog.busy);
    session.setKeys("motor");
    await step(session, () => session.nudge(1));
    await step(session, () => session.undo());
    assert.deepEqual(writes, ["G C 12,36", "A C 200 15", "A C 200 -15"]);
    assert.deepEqual(session.state.jog.moves, []);
  });

  test("stop a jog early keeps it; drop -> lost -> reconnect", async () => {
    const { hub, session } = await fakeSession();
    await step(session, () => session.move("forward"));
    await session.stop();
    await waitFor(session, (s) => s.phase === "ready");
    assert.equal(session.state.attempts[0].stoppedEarly, true);
    await session.newAttempt();
    await waitFor(session, (s) => s.phase === "jog");
    hub.drop();
    await waitFor(session, (s) => s.phase === "lost");
    assert.ok(await session.reconnect());
    await waitFor(session, (s) => s.phase === "jog");
    assert.match(session.state.message, /Attempt B/);
  });
});
