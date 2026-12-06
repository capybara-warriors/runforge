// The pretend hub. The programs here are tiny stand-ins with the right marker line;
// the real ones are made by js/core/programs.js. Every stand-in still has to compile.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeHub, pyRound2 } from "../../web/js/hub/fake.js";
import { HubError } from "../../web/js/hub/errors.js";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const isCode = (code) => (e) => e instanceof HubError && e.code === code;

const JOG = `# runforge:jog
def _set_gears(left=None, right=None):
    pass

_set_gears(left=[12, 36], right=[[12, 28], [12, 20]])  # left: lift (x3), right: two trains
print("JOG READY")
`;

const RUN = `# runforge:run
def spin(port, deg_s, deg=None):
    m.run_angle(deg_s, deg)  # a helper, not a move

print("DRIVING")
print("LINE", 0)
robot.straight(300)
print("LINE", 1)
robot.turn(-90)
print("LINE", 2)
right_arm.run_angle(500, 180)
print("LINE", 3)
robot.arc(200, 90)
`;

const SETUP = `# runforge:setup
print("PORTS")
`;

async function connected() {
  const hub = new FakeHub({ delayScale: 0 });
  const ev = { line: [], running: [], sim: [], progress: [], disconnect: 0 };
  hub.on("line", (l) => ev.line.push(l));
  hub.on("running", (r) => ev.running.push(r));
  hub.on("sim", (s) => ev.sim.push(s));
  hub.on("progress", (p) => ev.progress.push(p));
  hub.on("disconnect", () => ev.disconnect++);
  await hub.connect();
  return { hub, ev };
}

// Wait until a line arrives (the pretend hub answers a moment after it is asked).
async function until(ev, predicate, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (predicate()) return;
    await tick(2);
  }
  assert.fail(`timed out; lines so far: ${JSON.stringify(ev.line)}`);
}
const lineCount = (ev, n) => until(ev, () => ev.line.length >= n);

async function ask(hub, ev, text, replies = 1) {
  const before = ev.line.length;
  await hub.writeLine(text);
  await lineCount(ev, before + replies);
  return ev.line.slice(before);
}

test("the pretend hub looks like a hub", async () => {
  const hub = new FakeHub({ delayScale: 0 });
  assert.equal(hub.isFake, true);
  assert.equal(hub.name, "");
  assert.equal(hub.connected, false);
  await assert.rejects(hub.run(JOG), isCode("not-connected"));
  await assert.rejects(hub.writeLine("F 1"), isCode("not-connected"));
  await hub.connect();
  assert.equal(hub.name, "pretend hub");
  assert.equal(hub.connected, true);
  assert.equal(hub.running, false);
});

test("connect takes about 300 ms at delayScale 1", async () => {
  const hub = new FakeHub();
  const started = Date.now();
  await hub.connect();
  assert.ok(Date.now() - started >= 280);
});

test("a program with a mistake fails to compile here too", async () => {
  const { hub } = await connected();
  await assert.rejects(hub.run("# runforge:jog\nx = (\n"), (e) => isCode("compile")(e) && e.lines.length > 0);
  assert.equal(hub.running, false);
});

test("jog: the Python FakeHub's replies, in the same number format", async () => {
  const { hub, ev } = await connected();
  await hub.run(JOG);
  assert.equal(hub.running, true);
  assert.deepEqual(ev.running, [true]);
  assert.equal(ev.progress.at(-1), 1);
  assert.deepEqual(ev.line, []); // replies come later, never inside run()
  await lineCount(ev, 3);
  assert.deepEqual(ev.line, ["CALIBRATING", "BAT 7900", "JOG READY"]);

  assert.deepEqual(await ask(hub, ev, "F 10", 2), ["AT 10 0.0 0 0", "BAT 7850"]);
  assert.deepEqual(await ask(hub, ev, "T 5", 2), ["AT 10 5.06 0 0", "BAT 7849"]);
  assert.deepEqual((await ask(hub, ev, "T -10", 2))[0], "AT 10 -5.06 0 0");
  assert.deepEqual((await ask(hub, ev, "F -15.5", 2))[0], "AT -5 -5.06 0 0");
  assert.deepEqual((await ask(hub, ev, "S 80 45", 2))[0], "AT -5 -5.06 0 0");
  // Arm C has the two gear trains (28/12 * 20/12), arm D the 12:36: angles are at the arm.
  assert.deepEqual((await ask(hub, ev, "A C 200 -90", 2))[0], "AT -5 -5.06 -90 0");
  assert.deepEqual((await ask(hub, ev, "A D 200 45", 2))[0], "AT -5 -5.06 -90 45");
  // New gears on D: like a motor made again, its angle jumps (77 arm degrees here).
  assert.deepEqual((await ask(hub, ev, "G D -", 2))[0], "AT -5 -5.06 -90 77");
  // 76, not 77: (motor - zero) / gear lands a hair under 77 and int() cuts it down.
  // Python's FakeHub prints 76 for the same moves too.
  assert.deepEqual((await ask(hub, ev, "G C 12,36", 2))[0], "AT -5 -5.06 76 77");

  await hub.writeLine("Q");
  await until(ev, () => !hub.running);
  assert.equal(ev.line.at(-1), "DONE");
  assert.deepEqual(ev.running, [true, false]);
});

test("jog: a motor left spinning keeps turning", async () => {
  const { hub, ev } = await connected();
  await hub.run("# runforge:jog\n");
  await lineCount(ev, 3);
  await ask(hub, ev, "M C 1000", 2);
  await tick(100);
  const at = (await ask(hub, ev, "M C 0", 2))[0].split(" ");
  assert.ok(Number(at[3]) >= 80, at.join(" ")); // ~0.1 s at 1000 deg/s, no gears
  const again = (await ask(hub, ev, "F 0", 2))[0].split(" ");
  await tick(50);
  assert.equal((await ask(hub, ev, "F 0", 2))[0].split(" ")[3], again[3]); // stopped
});

test("jog without a _set_gears line has no gears", async () => {
  const { hub, ev } = await connected();
  await hub.run("# runforge:jog\nprint('hi')\n");
  await lineCount(ev, 3);
  assert.deepEqual((await ask(hub, ev, "A C 100 30", 2))[0], "AT 0 0.0 30 0");
});

test("run: LINE n before each move, then BAT and DONE, and it ends", async () => {
  const { hub, ev } = await connected();
  await hub.run(RUN);
  await until(ev, () => !hub.running);
  assert.deepEqual(ev.line, ["CALIBRATING", "BAT 7900", "DRIVING", "LINE 0", "LINE 1", "LINE 2", "LINE 3", "BAT 7700", "DONE"]);
  assert.deepEqual(ev.running, [true, false]);
});

test("run: bigger moves take longer (delayScale 1), capped", async () => {
  const hub = new FakeHub({ delayScale: 1 });
  await hub.connect();
  const lines = [];
  hub.on("line", (l) => lines.push([l, Date.now()]));
  await hub.run('# runforge:run\nprint("DRIVING")\nprint("LINE", 0)\nrobot.straight(35)\nprint("LINE", 1)\nrobot.straight(3500)\nprint("LINE", 2)\n');
  await new Promise((r) => hub.on("running", (x) => x || r()));
  const t = Object.fromEntries(lines.map(([l, at]) => [l, at]));
  const small = t["LINE 1"] - t["LINE 0"];
  const big = t["LINE 2"] - t["LINE 1"];
  assert.ok(small < 300, `small move took ${small}`);
  assert.ok(big >= 1400 && big < 1700, `big move took ${big}`);
});

test("stop() ends the program; halt() waits for it", async () => {
  const { hub, ev } = await connected();
  await hub.run(JOG);
  await lineCount(ev, 3);
  await hub.stop();
  assert.equal(hub.running, true); // stop doesn't wait
  await until(ev, () => !hub.running);

  await hub.run(JOG);
  await hub.halt();
  assert.equal(hub.running, false);
  const count = ev.line.length;
  await hub.writeLine("F 10"); // no program: thrown away
  await tick(20);
  assert.equal(ev.line.length, count);
});

test("run() replaces the running program", async () => {
  const { hub, ev } = await connected();
  await hub.run(JOG);
  await lineCount(ev, 3);
  await hub.run(RUN);
  assert.deepEqual(ev.running, [true, false, true]);
  await until(ev, () => !hub.running);
  assert.equal(ev.line.at(-1), "DONE");
});

test("a program without a marker prints nothing and ends", async () => {
  const { hub, ev } = await connected();
  await hub.run("print('hello')\n");
  assert.equal(hub.running, true);
  await until(ev, () => !hub.running);
  assert.deepEqual(ev.line, []);
});

test("drop(): connected and running go false, one disconnect, the program is gone", async () => {
  const { hub, ev } = await connected();
  await hub.run(JOG);
  await lineCount(ev, 3);
  hub.drop();
  hub.drop();
  assert.equal(ev.disconnect, 1);
  assert.equal(hub.connected, false);
  assert.equal(hub.running, false);
  await assert.rejects(hub.writeLine("F 1"), isCode("not-connected"));
  await hub.connect();
  assert.equal(hub.running, false);
});

test("disconnect() is quiet", async () => {
  const { hub, ev } = await connected();
  await hub.run(JOG);
  await hub.disconnect();
  await tick(20);
  assert.equal(ev.disconnect, 0);
  assert.equal(hub.connected, false);
});

// --- setup ---------------------------------------------------------------------------

async function setup() {
  const c = await connected();
  await c.hub.run(SETUP);
  await lineCount(c.ev, 2);
  assert.deepEqual(c.ev.line, ["PORTS ABCD", "SETUP READY"]);
  return c;
}

async function simOf(hub, ev, text) {
  const before = ev.sim.length;
  const reply = await ask(hub, ev, text);
  return { reply: reply[0], sim: ev.sim.slice(before) };
}

test("setup: W says which part of the pretend robot moved", async () => {
  const { hub, ev } = await setup();
  assert.deepEqual(await simOf(hub, ev, "W A 180"), { reply: "OK", sim: ["The pretend robot's LEFT wheel rolled BACKWARD."] });
  assert.deepEqual(await simOf(hub, ev, "W A -180"), { reply: "OK", sim: ["The pretend robot's LEFT wheel rolled FORWARD."] });
  assert.deepEqual(await simOf(hub, ev, "W B 180"), { reply: "OK", sim: ["The pretend robot's RIGHT wheel rolled FORWARD."] });
  assert.deepEqual(await simOf(hub, ev, "W C 90"), { reply: "OK", sim: ["The pretend robot's RIGHT attachment arm moved."] });
  assert.deepEqual(await simOf(hub, ev, "W D 90"), { reply: "OK", sim: ["The pretend robot's LEFT attachment arm moved."] });
  assert.equal((await simOf(hub, ev, "W E 90")).reply, "ERR no motor on port E");
  assert.equal((await simOf(hub, ev, "W F 90")).reply, "ERR no motor on port F");
});

test("setup: right directions drive 98.4% and turn 99% (something to calibrate)", async () => {
  const { hub, ev } = await setup();
  assert.equal((await ask(hub, ev, "F 500"))[0], "ERR no drive base yet");
  assert.equal((await ask(hub, ev, "D A ccw B cw 56 112"))[0], "OK");
  assert.deepEqual(await simOf(hub, ev, "F 500"), { reply: "AT 500 0", sim: ["It drove forward, and really went 492 mm."] });
  assert.deepEqual(await simOf(hub, ev, "T 1440"), { reply: "AT 0 1440", sim: ["It really turned 1426°."] });
  // Calibrated numbers come out exact.
  await ask(hub, ev, `D A ccw B cw ${56 * 0.984} ${(112 * 0.984) / 0.99}`);
  assert.equal((await simOf(hub, ev, "F 500")).sim[0], "It drove forward, and really went 500 mm.");
  assert.equal((await simOf(hub, ev, "T 1440")).sim[0], "It really turned 1440°.");
});

test("setup: wrong directions drive backward or spin", async () => {
  const { hub, ev } = await setup();
  await ask(hub, ev, "D A cw B ccw 56 112");
  assert.deepEqual(await simOf(hub, ev, "F 500"), {
    reply: "AT 500 0",
    sim: ["It drove BACKWARD instead of forward, 492 mm."],
  });
  assert.match((await simOf(hub, ev, "T 90")).sim[0], /turned the wrong way: 89° to the left/);
  await ask(hub, ev, "D A ccw B ccw 56 112");
  assert.deepEqual(await simOf(hub, ev, "F 500"), {
    reply: "AT 500 0",
    sim: ["It spun in place instead of driving: one wheel turned the wrong way."],
  });
  assert.match((await simOf(hub, ev, "T 90")).sim[0], /instead of turning/);
  await ask(hub, ev, "D C ccw B cw 56 112");
  assert.match((await simOf(hub, ev, "F 100")).sim[0], /port C turns an attachment arm/);
});

test("setup: D checks what it is given; Q ends", async () => {
  const { hub, ev } = await setup();
  assert.equal((await ask(hub, ev, "D A ccw E cw 56 112"))[0], "ERR no motor on port E");
  assert.equal((await ask(hub, ev, "D A ccw A cw 56 112"))[0], "ERR port A can't be both wheels");
  assert.match((await ask(hub, ev, "D A up B cw 56 112"))[0], /^ERR /);
  assert.match((await ask(hub, ev, "D A ccw B cw 0 112"))[0], /^ERR /);
  assert.match((await ask(hub, ev, "D A ccw"))[0], /^ERR /);
  assert.equal((await ask(hub, ev, "D A counterclockwise B clockwise 56 112"))[0], "OK");
  await hub.writeLine("Q");
  await until(ev, () => !hub.running);
  assert.equal(ev.line.at(-1), "DONE");
});

// --- Python's number format ----------------------------------------------------------------

test("pyRound2 prints like Python's round(x, 2)", () => {
  // Expected values printed by Python 3 for the same inputs.
  const cases = [
    [0, "0.0"],
    [-0, "-0.0"],
    [5 * 1.013, "5.06"],
    [-5 * 1.013, "-5.06"],
    [90 * 1.013, "91.17"],
    [0.125, "0.12"],
    [-0.125, "-0.12"],
    [0.375, "0.38"],
    [2.675, "2.67"],
    [1.005, "1.0"],
    [1e-9, "0.0"],
    [-1e-9, "-0.0"],
    [1440 * 1.013, "1458.72"],
    [3 * 1.013 * 7, "21.27"],
  ];
  for (const [x, want] of cases) assert.equal(pyRound2(x), want, String(x));
});
