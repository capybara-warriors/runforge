// The first-run setup: the probe that talks to the setup program, and the helpers that
// turn a team's answers into a setup.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, test } from "node:test";
import { calibratedAxle, calibratedWheel, defaults, validate } from "../../web/js/core/config.js";
import {
  SetupProbe,
  applyWiggleAnswer,
  driveReady,
  flipAttachment,
  flipBothDrive,
  newDraft,
  nextPortToWiggle,
  swapDriveSides,
} from "../../web/js/core/setup_flow.js";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// A hub whose setup program answers the way the script says.
class StubHub {
  constructor({ ports = "ABCD", answers = {} } = {}) {
    this.connected = true;
    this.running = false;
    this.ports = ports;
    this.answers = answers; // first word -> reply line, or null for "say nothing"
    this.writes = [];
    this.sources = [];
    this._l = new Map();
  }
  on(type, fn) {
    if (!this._l.has(type)) this._l.set(type, new Set());
    this._l.get(type).add(fn);
    return () => this._l.get(type).delete(fn);
  }
  emit(type, arg) {
    for (const fn of [...(this._l.get(type) || [])]) fn(arg);
  }
  setRunning(r) {
    this.running = r;
    this.emit("running", r);
  }
  async run(source) {
    if (this.running) this.setRunning(false); // the old program's stop report
    this.sources.push(source);
    this.setRunning(true);
    setTimeout(() => {
      this.emit("line", `PORTS ${this.ports}`);
      this.emit("line", "SETUP READY");
    }, 1);
  }
  async writeLine(text) {
    this.writes.push(text);
    const cmd = text.split(" ");
    const answer = cmd[0] in this.answers ? this.answers[cmd[0]] : { W: "OK", D: "OK", F: `AT ${cmd[1]} 0`, T: `AT 0 ${cmd[1]}`, Q: "DONE" }[cmd[0]];
    if (answer === null) return;
    setTimeout(() => {
      this.emit("line", answer);
      if (cmd[0] === "Q") this.setRunning(false);
    }, 1);
  }
}

describe("SetupProbe with a stub hub", () => {
  test("start, wiggle, build, drive, turn, finish", async () => {
    const hub = new StubHub({ ports: "ABDF" });
    const probe = new SetupProbe(hub);
    assert.deepEqual(await probe.start(), ["A", "B", "D", "F"]);
    assert.ok(hub.sources[0].startsWith("# runforge:setup"));
    await probe.wiggle("A");
    await probe.wiggle("B", -90);
    const drive = { ...defaults().drive, wheelDiameter: 55.1 };
    await probe.buildDrive(drive);
    assert.deepEqual(await probe.straight(500), { distance: 500, angle: 0 });
    assert.deepEqual(await probe.turn(1440), { distance: 0, angle: 1440 });
    await probe.finish();
    assert.deepEqual(hub.writes, ["W A 180", "W B -90", "D A ccw B cw 55.1 112", "F 500", "T 1440", "Q"]);
    assert.deepEqual(probe.errors, [], "answers aren't errors");
  });

  test("an old program stopping during the upload isn't this one stopping", async () => {
    const hub = new StubHub();
    hub.running = true;
    const probe = new SetupProbe(hub);
    assert.deepEqual(await probe.start(), ["A", "B", "C", "D"]);
  });

  test("ERR rejects with the hub's reason", async () => {
    const hub = new StubHub({ answers: { D: "ERR no motor on port E", W: "ERR no motor on port Z" } });
    const probe = new SetupProbe(hub);
    await probe.start();
    await assert.rejects(probe.buildDrive(defaults().drive), /couldn't do that.*no motor on port E/);
    await assert.rejects(probe.wiggle("Z"), /no motor on port Z/);
    hub.answers.W = "OK";
    await probe.wiggle("A"); // still usable after an error
  });

  test("the program stopping or the hub dropping rejects the waiting step", async () => {
    const hub = new StubHub({ answers: { F: null, T: null } });
    const probe = new SetupProbe(hub);
    await probe.start();
    const drive = probe.straight(500);
    hub.setRunning(false);
    await assert.rejects(drive, /stopped on the hub/);
    const turn = probe.turn(90);
    hub.emit("disconnect");
    await assert.rejects(turn, /Lost the hub/);
    hub.running = false;
    await probe.finish(); // already ended: fine
  });

  test("a step that gets no answer times out", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const hub = new StubHub({ answers: { W: null } });
    const probe = new SetupProbe(hub);
    const started = probe.start();
    t.mock.timers.tick(5);
    await started;
    const wiggle = probe.wiggle("A");
    await Promise.resolve();
    t.mock.timers.tick(5001);
    await assert.rejects(wiggle, /didn't answer in time/);
  });

  test("timeouts scale: a 1440 degree turn gets 40 s", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const hub = new StubHub({ answers: { T: null } });
    const probe = new SetupProbe(hub);
    const started = probe.start();
    t.mock.timers.tick(5);
    await started;
    let failed = false;
    const turn = probe.turn(1440).catch(() => (failed = true));
    t.mock.timers.tick(39000);
    await Promise.resolve();
    assert.equal(failed, false);
    t.mock.timers.tick(1001);
    await turn;
    assert.equal(failed, true);
  });
});

const FAKE = new URL("../../web/js/hub/fake.js", import.meta.url);
describe("SetupProbe with the pretend hub (fake.js)", { skip: !existsSync(FAKE) && "fake.js isn't there yet" }, () => {
  test("the whole first-run setup, answers and calibration included", async () => {
    const { FakeHub } = await import(FAKE);
    const hub = new FakeHub({ delayScale: 0 });
    const said = [];
    hub.on("sim", (text) => said.push(text));
    await hub.connect();
    const probe = new SetupProbe(hub);
    const ports = await probe.start();
    let draft = newDraft(defaults());
    const asked = [];
    // What a kid watching the pretend robot would answer.
    const answerFor = (text) => {
      const m = /(LEFT|RIGHT) (wheel rolled (FORWARD|BACKWARD)|attachment arm moved)/.exec(text);
      if (!m) return "nothing";
      if (m[2].startsWith("attachment")) return `attachment-${m[1].toLowerCase()}`;
      return `${m[1].toLowerCase()}-${m[3] === "FORWARD" ? "forward" : "backward"}`;
    };
    for (let port = nextPortToWiggle(ports, draft, asked); port; port = nextPortToWiggle(ports, draft, asked)) {
      said.length = 0;
      await probe.wiggle(port);
      asked.push(port);
      draft = applyWiggleAnswer(draft, port, answerFor(said.join(" ")));
    }
    assert.ok(driveReady(draft));
    assert.deepEqual(draft.drive.left, { port: "A", direction: "counterclockwise" });
    assert.deepEqual(draft.drive.right, { port: "B", direction: "clockwise" });
    assert.deepEqual(draft.attachments, { left: { port: "D", direction: "clockwise" }, right: { port: "C", direction: "clockwise" } });
    await probe.buildDrive(draft.drive);
    said.length = 0;
    const went = await probe.straight(500);
    assert.equal(went.distance, 500);
    assert.match(said.join(" "), /drove forward, and really went 492 mm/);
    draft.drive.wheelDiameter = calibratedWheel(draft.drive.wheelDiameter, 500, 492);
    said.length = 0;
    await probe.turn(1440);
    const real = Number(/really turned (\d+)/.exec(said.join(" "))[1]);
    draft.drive.axleTrack = calibratedAxle(draft.drive.axleTrack, 1440, real);
    await probe.finish();
    assert.ok(validate(draft).ok, validate(draft).errors.join(" "));
    assert.equal(draft.drive.wheelDiameter, 55.1);
  });
});

// ---------------------------------------------------------------- the answers

test("a wiggle is clockwise: forward = clockwise, backward = counterclockwise", () => {
  let d = newDraft(defaults());
  assert.equal(d.drive.left, null);
  assert.deepEqual(d.attachments, { left: null, right: null });
  d = applyWiggleAnswer(d, "A", "left-backward");
  d = applyWiggleAnswer(d, "B", "right-forward");
  assert.deepEqual(d.drive.left, { port: "A", direction: "counterclockwise" });
  assert.deepEqual(d.drive.right, { port: "B", direction: "clockwise" });
  d = applyWiggleAnswer(d, "C", "attachment-right");
  d = applyWiggleAnswer(d, "D", "attachment-left");
  assert.deepEqual(d.attachments.right, { port: "C", direction: "clockwise" });
  assert.deepEqual(d.attachments.left, { port: "D", direction: "clockwise" });
});

test("answers never change the draft they were given", () => {
  const d = newDraft(defaults());
  const frozen = JSON.stringify(d);
  applyWiggleAnswer(d, "A", "left-forward");
  flipBothDrive(d);
  assert.equal(JSON.stringify(d), frozen);
});

test("re-assigning a job moves it off the old port, and a port has one job", () => {
  let d = newDraft(defaults());
  d = applyWiggleAnswer(d, "A", "left-forward");
  d = applyWiggleAnswer(d, "E", "left-backward"); // the left wheel is really on E
  assert.deepEqual(d.drive.left, { port: "E", direction: "counterclockwise" });
  d = applyWiggleAnswer(d, "E", "attachment-left"); // no: E is an arm
  assert.equal(d.drive.left, null);
  assert.deepEqual(d.attachments.left, { port: "E", direction: "clockwise" });
  d = applyWiggleAnswer(d, "E", "nothing");
  assert.equal(d.attachments.left, null);
});

test("flips and swaps", () => {
  let d = newDraft(defaults());
  d = applyWiggleAnswer(d, "A", "left-forward");
  d = applyWiggleAnswer(d, "B", "right-backward");
  d = applyWiggleAnswer(d, "C", "attachment-right");
  const flipped = flipBothDrive(d);
  assert.equal(flipped.drive.left.direction, "counterclockwise");
  assert.equal(flipped.drive.right.direction, "clockwise");
  assert.equal(flipAttachment(d, "right").attachments.right.direction, "counterclockwise");
  assert.equal(flipAttachment(d, "left").attachments.left, null, "no arm there: nothing to flip");
  const swapped = swapDriveSides(d);
  assert.equal(swapped.drive.left.port, "B");
  assert.equal(swapped.drive.right.port, "A");
});

test("driveReady and nextPortToWiggle", () => {
  let d = newDraft(defaults());
  assert.equal(driveReady(d), false);
  assert.equal(nextPortToWiggle(["A", "B", "C"], d, []), "A");
  assert.equal(nextPortToWiggle(["A", "B", "C"], d, ["A", "B"]), "C");
  assert.equal(nextPortToWiggle(["A", "B"], d, ["A", "B"]), null);
  d = applyWiggleAnswer(d, "A", "left-forward");
  assert.equal(driveReady(d), false);
  d = applyWiggleAnswer(d, "B", "right-forward");
  assert.equal(driveReady(d), true);
  d = applyWiggleAnswer(d, "C", "attachment-left");
  d = applyWiggleAnswer(d, "D", "attachment-right");
  assert.equal(nextPortToWiggle(["A", "B", "C", "D", "E"], d, ["A", "B", "C", "D"]), null, "every job has a motor");
});
