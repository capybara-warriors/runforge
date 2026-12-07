// The session (the app without a screen) against a scripted stub hub that follows the
// Hub interface in web/DESIGN.md. A second suite runs the main scenarios against the
// pretend hub in web/js/hub/fake.js.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { INTERNAL_NAMES, arcCode, mergeMotors, stepsCode } from "../../web/js/core/codegen.js";
import { ATTEMPTS_KEY, defaults } from "../../web/js/core/config.js";
import { parseLine, wireCommand } from "../../web/js/core/lines.js";
import { STARTER_NAMES, completeProgram, movesText, starterKit } from "../../web/js/core/programs.js";
import { compileFile } from "../../web/js/hub/compiler.js";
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
  constructor({ connectError = null, hold = false, runError = null } = {}) {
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
    this.fail = {}; // command letter -> what the debug program's ERR says when it fails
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
  async play() {
    if (this.program === "# runforge:jog" || this.program === "# runforge:debug") {
      this.d = 0;
      this.h = 0;
      this.arms = { C: 0, D: 0 };
      this.say("CALIBRATING", "BAT 7900", this.program === "# runforge:debug" ? "DEBUG READY" : "JOG READY");
    }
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
      if (this.fail[cmd[0]]) {
        this.say(`ERR ${this.fail[cmd[0]]}`); // the debug program: the command failed, AT follows
      } else {
        if (cmd[0] === "F") this.d += Number(cmd[1]);
        if (cmd[0] === "T") this.h = Math.round((this.h + Number(cmd[1]) * this.headingFactor) * 100) / 100;
        if (cmd[0] === "H") this.h = Number(cmd[1]); // turn(n, absolute=True)
        if (cmd[0] === "R") {
          // arc(radius, angle): + radius curves right, - angle drives backwards
          const [r, a] = [Number(cmd[1]), Number(cmd[2])];
          this.d += (Math.abs(r) * a * Math.PI) / 180;
          this.h = Math.round((this.h + Math.sign(r) * a) * 100) / 100;
        }
        if (cmd[0] === "A") this.arms[cmd[1]] += Number(cmd[3]);
        if (cmd[0] === "A" && this.unplugged === cmd[1]) this.say(`No motor plugged into port ${cmd[1]}`);
      }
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

// Wait until the session's state passes a check (the stub hub answers a moment later).
async function until(session, check, ms = 3000) {
  const start = Date.now();
  while (!check(session.state)) {
    if (Date.now() - start > ms) assert.fail(`timed out: phase ${session.state.phase}, ${session.state.message}`);
    await tick(2);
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
    await session.go("steps");
    await until(session, (s) => s.debug && s.debug.status === "finished");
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
    const mark = hub.writes.length;
    await session.go("steps");
    await until(session, (s) => s.debug && s.debug.status === "finished");
    assert.ok(!/\bbot\./.test(hub.sources.at(-1)), "the debug program uses RunForge's names");
    assert.equal(hub.writes[mark], "F 10");
  });

  test("a compile error goes to errors, and nothing throws", async () => {
    const { hub, session } = await connected();
    await drive(session, "forward");
    await session.done();
    await settle();
    hub.runError = "compile";
    assert.equal(await session.go("steps"), false);
    assert.ok(session.state.errors.includes("SyntaxError: invalid syntax"));
    assert.equal(session.state.phase, "ready");
    assert.match(session.state.message, /mistake/);
    assert.equal(session.state.attempts[0].runs.steps, 0, "a run that never went isn't counted");
    assert.equal(session.state.debug, null);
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

// ---------------------------------------------------------------- the debugger, with the stub hub

// Attempt A: straight(20), turn(5, absolute=True), straight(10).
const A_CODE = ["robot.straight(20)", "robot.turn(5, absolute=True)", "robot.straight(10)"];
const TEAM_CFG = () => ({ ...defaults(), names: { robot: "bot.robot", left: "bot.left_arm", right: "bot.right_arm", gears: "bot.set_gears" } });

async function attemptA(options = {}, sessionOptions = {}) {
  const c = await connected(options, sessionOptions);
  await drive(c.session, "forward", "forward", "right", "forward");
  await c.session.done();
  await settle();
  assert.deepEqual(c.session.code("steps", INTERNAL_NAMES), A_CODE);
  return c;
}

const stopped = (s) => s.debug && (s.debug.status === "paused" || s.debug.status === "finished") && !s.jog.busy && !s.jog.waiting;
// Run or Step, and wait until the robot has stopped (paused or finished).
async function act(session, fn) {
  const ok = await fn();
  await until(session, stopped);
  return ok;
}
const since = (hub, mark) => hub.writes.slice(mark);

// What the session says and which phase it is in, after every line the hub prints.
function watch(hub, session) {
  const seen = { phases: [], callouts: [] };
  const note = () => {
    if (seen.phases.at(-1) !== session.state.phase) seen.phases.push(session.state.phase);
    if (seen.callouts.at(-1) !== session.state.callout) seen.callouts.push(session.state.callout);
  };
  hub.on("progress", note);
  hub.on("line", note);
  hub.on("running", note);
  session.on("change", note);
  return seen;
}

describe("the debugger with a stub hub", () => {
  test("go() from ready: the debug program, then each line as a command, then X", async () => {
    const { hub, session } = await attemptA();
    const seen = watch(hub, session);
    const mark = hub.writes.length;
    const runs = hub.sources.length;
    assert.equal(session.state.debug, null);
    assert.ok(await act(session, () => session.go("steps")));
    assert.equal(hub.sources.length, runs + 1);
    const src = hub.sources.at(-1);
    assert.ok(src.startsWith("# runforge:debug\n"));
    assert.ok(!src.includes("robot.straight(20)"), "the hub never holds the code");
    assert.deepEqual(since(hub, mark), ["F 20", "H 5", "F 10", "X", "S 150 90"]);
    const order = ["uploading", "calibrating", "driving", "paused"];
    assert.deepEqual(seen.phases.filter((p) => order.includes(p)), order, seen.phases.join(" "));
    assert.ok(seen.callouts.includes("UPLOADING") && seen.callouts.includes("HANDS OFF"));
    assert.ok(seen.callouts.indexOf("DRIVING") < seen.callouts.indexOf("DONE"), seen.callouts.join(" "));
    assert.deepEqual(session.state.debug, { index: 0, kind: "steps", status: "finished", cursor: 3, current: null, jogged: 0 });
    assert.equal(session.state.phase, "paused");
    assert.equal(session.state.callout, "DONE");
    assert.match(session.state.message, /Attempt A run 1 done/);
    assert.equal(session.state.attempts[0].runs.steps, 1);
    assert.equal(session.state.lastKind, "steps");
    assert.deepEqual(session.state.errors, []);
  });

  test("while a line moves: phase driving, status running, current is that line", async () => {
    const { hub, session } = await attemptA();
    hub.hold = true; // from here on the robot's replies wait for release()
    await session.go("steps");
    await until(session, (s) => s.debug && s.debug.status === "running");
    assert.equal(session.state.phase, "driving");
    assert.equal(session.state.callout, "DRIVING");
    assert.match(session.state.message, /Attempt A, run 1: line 1 of 3/);
    assert.equal(session.state.debug.current, 0);
    assert.equal(session.state.debug.cursor, 0);
    await hub.release(1);
    await until(session, (s) => s.debug.current === 1);
    assert.match(session.state.message, /line 2 of 3/);
    await hub.release();
    await until(session, stopped);
    assert.equal(session.state.debug.status, "finished");
  });

  test("go() again from the end starts at the top with a new upload, and counts the run", async () => {
    const { hub, session } = await attemptA();
    await act(session, () => session.go("steps"));
    const runs = hub.sources.length;
    const mark = hub.writes.length;
    await act(session, () => session.go());
    assert.equal(hub.sources.length, runs + 1, "sent again");
    assert.deepEqual(since(hub, mark), ["F 20", "H 5", "F 10", "X", "S 150 90"]);
    assert.equal(session.state.attempts[0].runs.steps, 2);
    assert.match(session.state.message, /run 2 done/);
    assert.equal(session.state.callout, "DONE");
    assert.notEqual(session.state.callout, "STOPPED");
  });

  test("step() runs exactly one line, then pauses (jog speed set at the pause)", async () => {
    const { hub, session } = await attemptA();
    let mark = hub.writes.length;
    assert.ok(await act(session, () => session.step("steps")));
    assert.deepEqual(since(hub, mark), ["F 20", "S 150 90"]);
    assert.deepEqual(session.state.debug, { index: 0, kind: "steps", status: "paused", cursor: 1, current: null, jogged: 0 });
    assert.equal(session.state.phase, "paused");
    assert.equal(session.state.callout, "PAUSED");
    assert.match(session.state.message, /Paused before line 2/);
    assert.equal(session.state.attempts[0].runs.steps, 1, "a step from the top is a run");
    mark = hub.writes.length;
    await act(session, () => session.step());
    assert.deepEqual(since(hub, mark), ["S 350 350", "H 5", "S 150 90"], "run speed for the line, jog speed after");
    assert.equal(session.state.debug.cursor, 2);
    mark = hub.writes.length;
    await act(session, () => session.step());
    assert.deepEqual(since(hub, mark), ["S 350 350", "F 10", "X", "S 150 90"]);
    assert.equal(session.state.debug.status, "finished");
    assert.equal(session.state.attempts[0].runs.steps, 1, "stepping on is the same run");
    assert.equal(hub.sources.filter((x) => x.startsWith("# runforge:debug")).length, 1, "one upload for the whole run");
  });

  test("step() while a line moves pauses after that line", async () => {
    const { hub, session } = await attemptA();
    hub.hold = true; // from here on the robot's replies wait for release()
    const mark = hub.writes.length;
    await session.go("steps");
    await until(session, (s) => s.debug && s.debug.status === "running");
    assert.ok(await session.step());
    assert.match(session.state.message, /pause after this line/);
    assert.equal(session.state.debug.status, "running");
    await hub.release(1);
    await until(session, (s) => s.debug.status === "paused");
    await hub.release();
    assert.deepEqual(since(hub, mark), ["F 20", "S 150 90"]);
    assert.equal(session.state.debug.cursor, 1);
    // ...and go() while running carries on to the end instead
    await session.go();
    await until(session, (s) => s.debug.status === "running");
    await session.step();
    await session.go();
    await hub.release();
    await until(session, stopped);
    await hub.release();
    assert.equal(session.state.debug.status, "finished");
  });

  test("notes and empty lines are skipped: never sent, never paused on", async () => {
    const { hub, session } = await attemptA();
    assert.ok(session.insertLine(1, "# check here").ok);
    assert.ok(session.insertLine(2, "").ok);
    assert.deepEqual(session.code("steps"), ["robot.straight(20)", "# check here", "", "robot.turn(5, absolute=True)", "robot.straight(10)"]);
    let mark = hub.writes.length;
    await act(session, () => session.step("steps"));
    assert.deepEqual(since(hub, mark), ["F 20", "S 150 90"]);
    assert.equal(session.state.debug.cursor, 3, "paused before the next line that does something");
    assert.match(session.state.message, /before line 4/);
    mark = hub.writes.length;
    await act(session, () => session.go());
    assert.deepEqual(since(hub, mark), ["S 350 350", "H 5", "F 10", "X", "S 150 90"]);
    assert.equal(session.state.debug.cursor, 5);
    // code that is only notes has nothing to run
    assert.ok(session.deleteLine(0));
    assert.ok(session.deleteLine(2));
    assert.ok(session.deleteLine(2));
    assert.deepEqual(session.code("steps"), ["# check here", ""]);
    await session.restart();
    await until(session, (s) => s.debug === null);
    assert.equal(await session.go(), false);
    assert.match(session.state.message, /no code to run/);
  });

  test("a breakpoint pauses before its line; go() from there doesn't stop on it again", async () => {
    const { hub, session } = await attemptA();
    assert.equal(session.toggleBreak(1, "steps"), true);
    assert.deepEqual(session.breaks("steps"), [1]);
    let mark = hub.writes.length;
    await act(session, () => session.go("steps"));
    assert.deepEqual(since(hub, mark), ["F 20", "S 150 90"]);
    assert.equal(session.state.debug.status, "paused");
    assert.equal(session.state.debug.cursor, 1);
    assert.equal(session.state.callout, "PAUSED");
    mark = hub.writes.length;
    await act(session, () => session.go());
    assert.deepEqual(since(hub, mark), ["S 350 350", "H 5", "F 10", "X", "S 150 90"]);
    assert.equal(session.state.debug.status, "finished");
    // two in a row: Run from the first stops at the second
    session.toggleBreak(2);
    assert.deepEqual(session.breaks(), [1, 2]);
    await act(session, () => session.go());
    assert.equal(session.state.debug.cursor, 1);
    mark = hub.writes.length;
    await act(session, () => session.go());
    assert.deepEqual(since(hub, mark), ["S 350 350", "H 5", "S 150 90"]);
    assert.equal(session.state.debug.cursor, 2);
    // a step from a breakpoint runs it too
    mark = hub.writes.length;
    await act(session, () => session.step());
    assert.deepEqual(since(hub, mark), ["S 350 350", "F 10", "X", "S 150 90"]);
  });

  test("a breakpoint on the first line pauses before anything moves", async () => {
    const { hub, session } = await attemptA();
    session.toggleBreak(0);
    const mark = hub.writes.length;
    await act(session, () => session.go("steps"));
    assert.deepEqual(since(hub, mark), ["S 150 90"], "only the jog speed");
    assert.equal(session.state.debug.cursor, 0);
    assert.equal(session.state.phase, "paused");
    assert.match(session.state.message, /Paused before line 1/);
  });

  test("toggleBreak on a note lands on the next code line; breaks persist", async () => {
    const storage = new MemoryStorage();
    const { session } = await attemptA({}, { storage });
    session.insertLine(1, "# a note");
    session.insertLine(4, "# at the end");
    assert.equal(session.toggleBreak(1), true);
    assert.deepEqual(session.breaks("steps"), [2]);
    assert.equal(session.toggleBreak(1), true);
    assert.deepEqual(session.breaks("steps"), [], "the same note toggles it off again");
    assert.equal(session.toggleBreak(4), false, "nothing to run after it");
    assert.equal(session.toggleBreak(9), false);
    assert.equal(session.toggleBreak(-1), false);
    session.toggleBreak(0);
    session.toggleBreak(3);
    assert.deepEqual(session.breaks(), [0, 3]);
    const again = new Session({ config: defaults(), storage });
    assert.deepEqual(again.breaks("steps"), [0, 3]);
    assert.deepEqual(again.code("steps"), session.code("steps"));
  });

  test("editLine / insertLine / deleteLine: checked, stored in RunForge's names, shown in the team's", async () => {
    const storage = new MemoryStorage();
    const cfg = TEAM_CFG();
    const { session } = await attemptA({}, { storage, config: cfg });
    assert.deepEqual(session.code("steps"), ["bot.robot.straight(20)", "bot.robot.turn(5, absolute=True)", "bot.robot.straight(10)"]);
    assert.equal(session.isEdited("steps"), false);
    assert.deepEqual(session.checkLine("bot.robot.straight(300)"), { ok: true });
    assert.match(session.checkLine("robot.straight(300)").error, /called bot\.robot/);

    assert.deepEqual(session.editLine(0, "bot.robot.straight( 300 )  # longer", "steps"), { ok: true });
    const a = session.state.attempts[0];
    assert.equal(a.code.steps[0], "robot.straight(300)  # longer", "stored the standard way, RunForge's names");
    assert.equal(session.code("steps")[0], "bot.robot.straight(300)  # longer");
    assert.equal(session.code("steps", INTERNAL_NAMES)[0], "robot.straight(300)  # longer");
    assert.equal(session.isEdited("steps"), true);

    const wrong = session.editLine(1, "robot.turn(90)");
    assert.equal(wrong.ok, false);
    assert.match(wrong.error, /called bot\.robot/);
    assert.match(session.editLine(1, "bot.robot.turn(9.5)").error, /whole number/);
    assert.match(session.editLine(7, "wait(5)").error, /isn't there any more/);
    assert.equal(a.code.steps[1], "robot.turn(5, absolute=True)", "a refused edit changes nothing");

    assert.deepEqual(session.insertLine(3, "wait(500)"), { ok: true }, "at the end");
    assert.deepEqual(session.insertLine(0, "bot.left_arm.run_angle(200, 90)"), { ok: true });
    assert.equal(session.insertLine(9, "wait(5)").ok, false);
    assert.equal(session.insertLine(0, "fly()").ok, false);
    assert.deepEqual(session.code("steps"), [
      "bot.left_arm.run_angle(200, 90)", "bot.robot.straight(300)  # longer", "bot.robot.turn(5, absolute=True)", "bot.robot.straight(10)", "wait(500)",
    ]);
    assert.equal(session.deleteLine(3), true);
    assert.equal(session.deleteLine(9), false);
    const lines = ["left_arm.run_angle(200, 90)", "robot.straight(300)  # longer", "robot.turn(5, absolute=True)", "wait(500)"];
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), lines);

    // the three copy outputs are made from code(): they have the edits
    assert.equal(movesText(session.code("steps")), "bot.left_arm.run_angle(200, 90)\nbot.robot.straight(300)  # longer\nbot.robot.turn(5, absolute=True)\nwait(500)\n");
    const complete = completeProgram(cfg, session.code("steps", INTERNAL_NAMES));
    assert.ok(complete.includes(lines.join("\n")));
    await compileFile(complete, "main.py");
    const kit = starterKit(cfg, session.code("steps", STARTER_NAMES));
    assert.ok(kit["run_A.py"].includes("    bot.left_arm.run_angle(200, 90)\n    robot.straight(300)  # longer\n"));
    assert.ok(kit["run_A.py"].includes("from pybricks.tools import wait"));
    await compileFile(kit["run_A.py"], "run_A.py");

    // kept in storage, loaded again
    const again = new Session({ config: cfg, storage });
    assert.deepEqual(again.code("steps", INTERNAL_NAMES), lines);
    assert.equal(again.isEdited("steps"), true);

    // revert: back to what was driven
    assert.equal(session.revertCode("steps"), true);
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), A_CODE);
    assert.equal(session.isEdited("steps"), false);
    assert.equal(session.revertCode("steps"), false, "nothing to revert");
    assert.deepEqual(JSON.parse(storage.getItem(ATTEMPTS_KEY))[0].code?.steps, undefined);
  });

  test("edits move the breakpoints with their lines", async () => {
    const { session } = await attemptA();
    session.toggleBreak(1);
    session.toggleBreak(2);
    session.insertLine(0, "# start");
    assert.deepEqual(session.breaks(), [2, 3]);
    session.insertLine(3, "wait(100)"); // before the line with the second breakpoint
    assert.deepEqual(session.breaks(), [2, 4]);
    session.deleteLine(2); // the first breakpoint's line
    assert.deepEqual(session.breaks(), [3]);
    session.editLine(3, "# not any more");
    assert.deepEqual(session.breaks(), [], "a line made a note can't have a breakpoint");
    session.editLine(1, "robot.straight(50)"); // still code: nothing moves
    session.toggleBreak(1);
    session.editLine(1, "robot.straight(60)");
    assert.deepEqual(session.breaks(), [1]);
  });

  test("editing at a pause: the cursor moves with the lines, an edit before it runs is what the hub gets", async () => {
    const { hub, session } = await attemptA();
    await act(session, () => session.step("steps"));
    assert.equal(session.state.debug.cursor, 1);
    assert.ok(session.insertLine(0, "# top").ok);
    assert.equal(session.state.debug.cursor, 2, "a line above where the robot is");
    assert.ok(session.deleteLine(0));
    assert.equal(session.state.debug.cursor, 1);
    assert.ok(session.editLine(1, "robot.turn(45, absolute=True)").ok, "the next line, not run yet");
    assert.ok(session.insertLine(1, "wait(250)").ok, "inserted at the cursor: it runs next");
    assert.equal(session.state.debug.cursor, 1);
    assert.ok(session.editLine(0, "robot.straight(999)").ok, "a line that has run can be changed too");
    const mark = hub.writes.length;
    await act(session, () => session.go());
    assert.deepEqual(since(hub, mark), ["S 350 350", "W 250", "H 45", "F 10", "X", "S 150 90"]);
    assert.ok(!hub.writes.includes("F 999"));
    assert.equal(session.state.debug.status, "finished");
  });

  test("code can't change while a line moves, during a jog, or with no attempt", async () => {
    const { hub, session } = await attemptA();
    hub.hold = true; // from here on the robot's replies wait for release()
    const before = session.code("steps");
    await session.go("steps");
    await until(session, (s) => s.debug && s.debug.status === "running");
    for (const r of [session.editLine(1, "wait(5)"), session.insertLine(1, "wait(5)")]) {
      assert.equal(r.ok, false);
      assert.match(r.error, /Wait until the robot stops/);
    }
    assert.equal(session.deleteLine(1), false);
    assert.match(session.state.message, /Wait until the robot stops/);
    assert.deepEqual(session.code("steps"), before);
    await hub.release();
    await until(session, stopped);
    await hub.release();
    assert.ok(session.editLine(1, "wait(5)").ok, "fine once it has stopped");

    // during a jog
    await session.newAttempt();
    await settle();
    assert.equal(session.state.phase, "jog");
    const r = session.editLine(0, "wait(5)");
    assert.equal(r.ok, false);
    assert.match(r.error, /Finish this drive first/);

    // nothing to edit
    const fresh = new Session({ config: defaults() });
    assert.match(fresh.editLine(0, "wait(5)").error, /Drive an attempt first/);
    assert.equal(fresh.deleteLine(0), false);
  });

  test("jogging at a pause: straight merges into the straight before (200 -> 220), undo takes it back", async () => {
    const { hub, session } = await attemptA();
    session.editLine(0, "robot.straight(200)");
    session.toggleBreak(2);
    let mark = hub.writes.length;
    await act(session, () => session.step("steps"));
    assert.deepEqual(since(hub, mark), ["F 200", "S 150 90"], "jog speed is set at the pause");
    mark = hub.writes.length;
    await drive(session, "forward", "forward");
    assert.deepEqual(since(hub, mark), ["F 10", "F 10"]);
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), ["robot.straight(220)", "robot.turn(5, absolute=True)", "robot.straight(10)"]);
    assert.equal(session.state.debug.cursor, 1);
    assert.equal(session.state.debug.jogged, 1);
    assert.deepEqual(session.breaks(), [2]);
    assert.equal(session.state.phase, "paused");

    // a turn after a straight is a new line, at the cursor
    await drive(session, "right");
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), ["robot.straight(220)", "robot.turn(5, absolute=True)", "robot.turn(5, absolute=True)", "robot.straight(10)"]);
    assert.equal(session.state.debug.cursor, 2);
    assert.equal(session.state.debug.jogged, 2);
    assert.deepEqual(session.breaks(), [3], "the breakpoint moved down with its line");

    // undo, one move at a time: the robot moves back and the code comes back
    mark = hub.writes.length;
    await session.undo();
    await settle();
    assert.deepEqual(since(hub, mark), ["T -5.1"]);
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), ["robot.straight(220)", "robot.turn(5, absolute=True)", "robot.straight(10)"]);
    assert.equal(session.state.debug.cursor, 1);
    assert.deepEqual(session.breaks(), [2]);
    await session.undo();
    await settle();
    await session.undo();
    await settle();
    assert.deepEqual(since(hub, mark), ["T -5.1", "F -10", "F -10"]);
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), ["robot.straight(200)", "robot.turn(5, absolute=True)", "robot.straight(10)"]);
    assert.equal(session.state.debug.jogged, 0);
    mark = hub.writes.length;
    await session.undo();
    await settle();
    assert.deepEqual(since(hub, mark), [], "nothing sent");
    assert.match(session.state.message, /Nothing to undo here/);

    // Run carries on at run speed with the rest, and stops at the breakpoint
    await drive(session, "forward");
    mark = hub.writes.length;
    await act(session, () => session.go());
    assert.deepEqual(since(hub, mark), ["S 350 350", "H 5", "S 150 90"]);
    assert.equal(session.state.debug.cursor, 2);
    assert.deepEqual(session.code("steps", INTERNAL_NAMES)[0], "robot.straight(210)");
  });

  test("jogging at a pause: an absolute turn replaces the absolute turn before it", async () => {
    const { hub, session } = await attemptA();
    await act(session, () => session.step("steps"));
    await act(session, () => session.step());
    assert.equal(session.state.debug.cursor, 2);
    await drive(session, "right"); // the stub hub faces 5 after H 5: one more 5 x 1.013 is 10.07
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), ["robot.straight(20)", "robot.turn(10, absolute=True)", "robot.straight(10)"]);
    assert.equal(session.state.debug.cursor, 2);
    assert.equal(session.state.debug.jogged, 1);
    await drive(session, "forward"); // a different kind of move: a new line
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), [
      "robot.straight(20)", "robot.turn(10, absolute=True)", "robot.straight(10)", "robot.straight(10)",
    ]);
    assert.equal(session.state.debug.cursor, 3);
    assert.ok(hub.writes.includes("T 5"));
  });

  test("note() at a pause writes # text at the cursor; undo takes it out", async () => {
    const { session } = await attemptA();
    await act(session, () => session.step("steps"));
    assert.equal(session.note("arm up here"), true);
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), ["robot.straight(20)", "# arm up here", "robot.turn(5, absolute=True)", "robot.straight(10)"]);
    assert.equal(session.state.debug.cursor, 2);
    assert.equal(session.note("  "), false);
    await session.undo();
    await settle();
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), A_CODE);
    assert.equal(session.state.debug.cursor, 1);
  });

  test("motor keys at a pause write run_angle lines, with no set_gears line when the gears are the same", async () => {
    const { hub, session } = await attemptA();
    await act(session, () => session.step("steps"));
    session.setKeys("motor");
    await session.nudge(1);
    await settle();
    assert.equal(hub.writes.at(-1), "A C 200 15");
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), [
      "robot.straight(20)", "right_arm.run_angle(200, 15)  # motor degrees", "robot.turn(5, absolute=True)", "robot.straight(10)",
    ]);
    await session.nudge(1);
    await settle();
    assert.equal(session.code("steps", INTERNAL_NAMES)[1], "right_arm.run_angle(200, 30)  # motor degrees", "the same motor adds up");
    assert.equal(session.state.debug.cursor, 2);
  });

  test("motor keys at a pause after the code put gears on: arm degrees, still no set_gears line", async () => {
    const { hub, session } = await attemptA();
    session.insertLine(0, "set_gears(right=[12, 36])");
    let mark = hub.writes.length;
    await act(session, () => session.step("steps"));
    await act(session, () => session.step());
    assert.deepEqual(since(hub, mark).filter((w) => !w.startsWith("S")), ["GG - 12,36", "F 20"]);
    session.setKeys("motor");
    mark = hub.writes.length;
    await session.nudge(-1);
    await settle();
    assert.deepEqual(since(hub, mark), ["A C 200 -15"]);
    const code = session.code("steps", INTERNAL_NAMES);
    assert.deepEqual(code.slice(0, 3), ["set_gears(right=[12, 36])", "robot.straight(20)", "right_arm.run_angle(200, -15)"]);
    assert.equal(code.filter((l) => l.startsWith("set_gears")).length, 1);
  });

  test("finished: X lets go, the arrow keys add moves at the end, go() starts from the top", async () => {
    const { hub, session } = await attemptA();
    await act(session, () => session.go("steps"));
    assert.equal(session.state.debug.status, "finished");
    assert.ok(hub.writes.includes("X"));
    await drive(session, "right");
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), [...A_CODE, "robot.turn(10, absolute=True)"]);
    assert.equal(session.state.debug.cursor, 4);
    await drive(session, "forward");
    assert.deepEqual(session.code("steps", INTERNAL_NAMES).slice(3), ["robot.turn(10, absolute=True)", "robot.straight(10)"]);
    assert.equal(session.state.debug.cursor, 5);
    const runs = hub.sources.length;
    const mark = hub.writes.length;
    await act(session, () => session.go());
    assert.equal(hub.sources.length, runs + 1, "a new upload");
    assert.deepEqual(since(hub, mark), ["F 20", "H 5", "F 10", "H 10", "F 10", "X", "S 150 90"]);
  });

  test("stop() mid-line ends the program: STOPPED, and the next go() starts at the top", async () => {
    const { hub, session } = await attemptA();
    hub.hold = true; // from here on the robot's replies wait for release()
    await session.go("steps");
    await until(session, (s) => s.debug && s.debug.status === "running");
    await session.stop();
    await until(session, (s) => s.debug === null);
    assert.ok(hub.log.includes("stop"));
    assert.equal(session.state.phase, "ready");
    assert.equal(session.state.callout, "STOPPED");
    assert.match(session.state.message, /Stopped at line 1/);
    const runs = hub.sources.length;
    const mark = hub.writes.length;
    session.go();
    await until(session, (s) => s.debug && s.debug.status === "running");
    assert.equal(hub.sources.length, runs + 1);
    assert.deepEqual(since(hub, mark), ["F 20"]);
    await hub.release();
    await until(session, stopped);
    await hub.release();
  });

  test("restart() at a pause: back to the start, READY", async () => {
    const { hub, session } = await attemptA();
    await act(session, () => session.step("steps"));
    await session.restart();
    await until(session, (s) => s.debug === null);
    assert.equal(session.state.phase, "ready");
    assert.equal(session.state.callout, "READY");
    assert.match(session.state.message, /Back at the start/);
    assert.equal(hub.running, false);
    await session.restart();
    assert.match(session.state.message, /Already at the start/);
  });

  test("picking another attempt, or a new one, ends a debug session quietly", async () => {
    const { hub, session } = await attemptA();
    await session.newAttempt();
    await settle();
    await drive(session, "back");
    await session.done();
    await settle();
    assert.equal(session.state.selected, 1);
    await act(session, () => session.step("steps"));
    assert.equal(session.state.debug.index, 1);
    session.select(1); // the same one: carries on
    assert.ok(session.state.debug);
    session.select(0);
    await until(session, (s) => s.debug === null);
    assert.equal(session.state.phase, "ready");
    assert.notEqual(session.state.callout, "STOPPED");
    assert.doesNotMatch(session.state.message, /Stopped/);
    assert.equal(session.state.selected, 0);

    await act(session, () => session.step("steps"));
    await drive(session, "forward"); // jogged in at the pause
    await session.newAttempt();
    await until(session, (s) => s.phase === "jog");
    assert.equal(session.state.debug, null);
    assert.equal(session.state.callout, "JOG");
    assert.equal(session.state.attempts.length, 2, "a pause's jog isn't kept as an attempt");
    assert.deepEqual(session.state.jog.moves, []);
    assert.ok(hub);
  });

  test("the hub dropping during a run: lost, no debug session", async () => {
    const { hub, session } = await attemptA();
    hub.hold = true; // from here on the robot's replies wait for release()
    await session.go("steps");
    await until(session, (s) => s.debug && s.debug.status === "running");
    hub.drop();
    await settle();
    assert.equal(session.state.phase, "lost");
    assert.equal(session.state.callout, "LOST");
    assert.equal(session.state.debug, null);
    assert.equal(await session.go(), false);
    assert.match(session.state.message, /Connect to the hub first/);
  });

  test("the hub's button ending the program at a pause: STOPPED at that line", async () => {
    const { hub, session } = await attemptA();
    await act(session, () => session.step("steps"));
    hub.setRunning(false);
    await settle();
    assert.equal(session.state.debug, null);
    assert.equal(session.state.callout, "STOPPED");
    assert.match(session.state.message, /Stopped at line 2/);
  });

  test("ERR from the hub pauses the run with a message naming the line", async () => {
    const { hub, session } = await attemptA();
    hub.fail.H = "the motor is stalled";
    const mark = hub.writes.length;
    await act(session, () => session.go("steps"));
    assert.equal(session.state.debug.status, "paused");
    assert.equal(session.state.callout, "PAUSED");
    assert.match(session.state.message, /couldn't do line 2: the motor is stalled/);
    assert.equal(session.state.debug.cursor, 1, "the failed line is still the next line");
    assert.deepEqual(session.state.errors, []);
    delete hub.fail.H;
    await act(session, () => session.go());
    assert.deepEqual(since(hub, mark), ["F 20", "H 5", "S 150 90", "S 350 350", "H 5", "F 10", "X", "S 150 90"]);
  });

  test("an absolute turn failing with a keyword-argument error says Pybricks is too old", async () => {
    const { hub, session } = await attemptA();
    hub.fail.H = "unexpected keyword argument 'absolute'";
    await act(session, () => session.go("steps"));
    assert.equal(session.state.debug.status, "paused");
    assert.match(session.state.message, /Line 2 didn't run: .*Pybricks is too old for turn\(\.\.\., absolute=True\).*4\.0/);
    // a relative turn failing the same way is just an error
    hub.fail.T = "unexpected keyword argument 'absolute'";
    session.editLine(1, "robot.turn(10)"); // the failed line is still next: fix it and it runs again
    await act(session, () => session.go());
    assert.match(session.state.message, /couldn't do line 2/);
  });

  test("no motor plugged into the port of a run_angle line pauses with a message", async () => {
    const { hub, session } = await attemptA();
    hub.unplugged = "C";
    session.insertLine(1, "right_arm.run_angle(200, 90)");
    await act(session, () => session.go("steps"));
    assert.equal(session.state.debug.status, "paused");
    assert.equal(session.state.debug.cursor, 1, "the failed line is still the next line");
    assert.match(session.state.message, /Line 2 turned nothing: there's no motor plugged into the right attachment port/);
    assert.deepEqual(session.state.errors, []);
  });

  test("go() refuses: no attempt, during a jog, a line that needs fixing", async () => {
    const storage = new MemoryStorage();
    storage.setItem(ATTEMPTS_KEY, JSON.stringify([{
      letter: "A", moves: [], pose: [0, 0, 0], trail: [[0, 0]], runs: { steps: 0, arc: 0 }, stoppedEarly: false,
      code: { steps: ["robot.straight(10)", "robot.fly(5)"] },
    }]));
    const { hub, session } = await connected({}, { storage });
    assert.equal(await session.go("steps"), false);
    assert.match(session.state.message, /Finish this drive first/);
    await session.done();
    await settle();
    const runs = hub.sources.length;
    assert.equal(await session.go("steps"), false);
    assert.match(session.state.message, /Line 2 needs fixing/);
    assert.equal(hub.sources.length, runs, "nothing sent");
    session.select(null);
    assert.equal(await session.go("steps"), false);
    assert.match(session.state.message, /Drive an attempt first/);
  });

  // ---- found while writing these tests, and fixed ----

  test("a breakpoint toggled while jogging at a pause survives the next jogged move", async () => {
    // session.js _writeJogged() rebuilds the breakpoints from the copy it took when the
    // jogging started (_dbg.jogging.breaks), and toggleBreak() doesn't update that copy
    // (nor settle the jogged moves the way editLine() does). So a breakpoint set or
    // cleared between two arrow presses is undone by the second press.
    const { session } = await attemptA();
    await act(session, () => session.step("steps"));
    await drive(session, "forward");
    assert.equal(session.toggleBreak(2), true);
    assert.deepEqual(session.breaks(), [2]);
    await drive(session, "forward");
    assert.deepEqual(session.code("steps", INTERNAL_NAMES)[0], "robot.straight(40)");
    assert.deepEqual(session.breaks(), [2], "the breakpoint set between the two presses is still there");
  });

  test("an ERR for an arrow-key move at a pause isn't blamed on the next code line", async () => {
    // session.js _handle() keeps any ERR in _dbg.err, but only _lineDone() (a code line,
    // kind "L") clears it. An ERR answering a jog move at a pause (a stalled arm, say)
    // stays there, and the next code line that runs fine is reported as failed.
    const { hub, session } = await attemptA();
    await act(session, () => session.step("steps"));
    hub.fail.A = "the arm is stuck";
    session.setKeys("motor");
    await session.nudge(1);
    await settle();
    delete hub.fail.A;
    await act(session, () => session.go());
    assert.equal(session.state.debug.status, "finished", session.state.message);
    assert.doesNotMatch(session.state.message, /couldn.t do line/);
  });

  test("code can be edited as soon as the run pauses (no line is moving)", async () => {
    // DESIGN.md "The debugger": "Code can be edited whenever no line is moving." At a
    // pause the session sends S (jog speed) and _codeLocked() refuses edits while any
    // command is in flight (this._jog.busy), so an edit made in the moment after a pause,
    // before the hub answers that S, is refused with "Wait until the robot stops".
    const { hub, session } = await attemptA();
    session.toggleBreak(1);
    hub.hold = true;
    session.go("steps");
    await until(session, (s) => s.debug && s.debug.status === "running");
    await hub.release(1); // F 20 lands: paused at the breakpoint, S 150 90 in flight
    await until(session, (s) => s.debug.status === "paused");
    assert.equal(hub.writes.at(-1), "S 150 90");
    const r = session.editLine(1, "robot.turn(45, absolute=True)");
    await hub.release();
    assert.deepEqual(r, { ok: true }, r.error);
  });

  test("arcs on: go('arc') runs the arc code, and its edits are separate from the step code's", async () => {
    const storage = new MemoryStorage();
    const c = CG.cases.find((x) => x.arc.some((l) => l.startsWith("robot.arc(")) && x.arc.every((l) => !l.includes("run_angle")));
    storage.setItem(ATTEMPTS_KEY, JSON.stringify([{
      letter: "A", moves: c.moves, pose: c.pose, trail: [[0, 0]], runs: { steps: 0, arc: 0 }, stoppedEarly: false,
    }]));
    const { hub, session } = await connected({}, { storage, config: { ...defaults(), arcs: true } });
    await session.done();
    await settle();
    assert.deepEqual(session.code("arc", INTERNAL_NAMES), c.arc);
    const mark = hub.writes.length;
    await act(session, () => session.go("arc"));
    const wire = c.arc.map((l) => parseLine(l).stmt).map(wireCommand).filter(Boolean).map((w) => w.join(" "));
    assert.ok(wire.some((w) => w.startsWith("R ")), c.name);
    assert.deepEqual(since(hub, mark), [...wire, "X", "S 150 90"], c.name);
    assert.equal(session.state.debug.kind, "arc");
    assert.equal(session.state.attempts[0].runs.arc, 1);
    assert.equal(session.state.attempts[0].runs.steps, 0);
    assert.equal(session.state.lastKind, "arc");

    await session.restart();
    await until(session, (s) => s.debug === null);
    assert.ok(session.editLine(0, "robot.straight(5)", "arc").ok);
    assert.equal(session.code("arc", INTERNAL_NAMES)[0], "robot.straight(5)");
    assert.deepEqual(session.code("steps", INTERNAL_NAMES), c.steps, "the step code isn't touched");
    assert.equal(session.isEdited("arc"), true);
    assert.equal(session.isEdited("steps"), false);
    assert.ok(session.editLine(0, "robot.straight(7)", "steps").ok);
    assert.equal(session.code("arc", INTERNAL_NAMES)[0], "robot.straight(5)");
    session.toggleBreak(0, "arc");
    assert.deepEqual(session.breaks("arc"), [0]);
    assert.deepEqual(session.breaks("steps"), []);
    const m2 = hub.writes.length;
    await act(session, () => session.go("steps"));
    assert.equal(hub.writes[m2], "F 7");
    assert.equal(session.state.debug.kind, "steps");
  });

  test("arcs off: there is no arc code, so go('arc') runs the step code", async () => {
    const { hub, session } = await attemptA();
    assert.deepEqual(session.code("arc"), []);
    const mark = hub.writes.length;
    await act(session, () => session.go("arc"));
    assert.equal(session.state.debug.kind, "steps");
    assert.equal(hub.writes[mark], "F 20");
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

  test("connect, drive, undo, done, run the arc code", async () => {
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
    const seen = [];
    session.on("change", (s) => s.debug && s.debug.current !== null && seen.push(s.debug.current));
    assert.ok(await session.go("arc"));
    await waitFor(session, (s) => s.callout === "DONE");
    assert.equal(session.state.debug.status, "finished");
    assert.equal(session.state.debug.cursor, session.code("arc").length);
    assert.equal(session.state.attempts[0].runs.arc, 1);
    assert.ok(seen.length > 0);
    assert.equal(session.state.errors.length, 0, session.state.errors.join("\n"));
  });

  test("debugger: step, breakpoint, jog at the pause, run on to the end", async () => {
    const { hub, session } = await fakeSession();
    const writes = [];
    const write = hub.writeLine.bind(hub);
    hub.writeLine = (t) => (writes.push(t), write(t));
    await step(session, () => session.move("forward"));
    await step(session, () => session.move("forward"));
    await step(session, () => session.move("right"));
    await step(session, () => session.move("forward"));
    await session.done();
    await waitFor(session, (s) => s.phase === "ready");
    assert.deepEqual(session.code("steps"), ["robot.straight(20)", "robot.turn(5, absolute=True)", "robot.straight(10)"]);
    const paused = (s) => s.debug && (s.debug.status === "paused" || s.debug.status === "finished") && !s.jog.busy && !s.jog.waiting;

    session.toggleBreak(2);
    writes.length = 0;
    assert.ok(await session.step("steps"));
    await waitFor(session, paused);
    assert.deepEqual(writes, ["F 20", "S 150 90"]);
    assert.equal(session.state.debug.cursor, 1);
    await step(session, () => session.move("forward"));
    assert.deepEqual(session.code("steps"), ["robot.straight(30)", "robot.turn(5, absolute=True)", "robot.straight(10)"]);
    assert.ok(await session.go());
    await waitFor(session, paused);
    assert.equal(session.state.debug.status, "paused", "the breakpoint");
    assert.equal(session.state.debug.cursor, 2);
    assert.ok(writes.includes("H 5"));
    assert.ok(await session.go());
    await waitFor(session, paused);
    assert.equal(session.state.debug.status, "finished");
    assert.deepEqual(writes, ["F 20", "S 150 90", "F 10", "S 350 350", "H 5", "S 150 90", "S 350 350", "F 10", "X", "S 150 90"]);
    assert.equal(session.state.callout, "DONE");
    assert.equal(session.state.errors.length, 0, session.state.errors.join("\n"));
    // an absolute turn jogged at the end: the pretend gyro faces 5.3 after H 5
    await step(session, () => session.move("right"));
    assert.equal(session.code("steps").at(-1), "robot.turn(10, absolute=True)");
    await session.restart();
    await waitFor(session, (s) => s.debug === null && s.callout === "READY");
    assert.equal(hub.running, false);
  });

  test("debugger: stop mid-run, then a new attempt", async () => {
    const { session } = await fakeSession();
    await step(session, () => session.move("forward"));
    await session.done();
    await waitFor(session, (s) => s.phase === "ready");
    session.insertLine(1, "wait(30000)");
    assert.ok(await session.go("steps"));
    await waitFor(session, (s) => s.debug && s.debug.status === "running");
    await session.stop();
    await waitFor(session, (s) => s.debug === null);
    assert.equal(session.state.callout, "STOPPED");
    assert.equal(session.state.phase, "ready");
    await session.newAttempt();
    await waitFor(session, (s) => s.phase === "jog");
    assert.equal(session.state.debug, null);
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
