// The pretend hub. The programs here are tiny stand-ins with the right marker line;
// the real ones are made by js/core/programs.js. Every stand-in still has to compile.

import assert from "node:assert/strict";
import { test } from "node:test";
import { moveTime } from "../../web/js/core/lines.js";
import { FakeHub, pyRound2 } from "../../web/js/hub/fake.js";
import { HubError } from "../../web/js/hub/errors.js";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const isCode = (code) => (e) => e instanceof HubError && e.code === code;

// The debug program's stand-in: the real one is debugProgram() in js/core/programs.js.
// _set_gears is called the way the real one calls it (indented, with no gears in it).
const DEBUG = `# runforge:debug
def _set_gears(left=None, right=None):
    pass

def do(cmd):
    if cmd[0] == "GG":
        _set_gears(None, None)
print("DEBUG READY")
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
  await assert.rejects(hub.run(DEBUG), isCode("not-connected"));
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
  await assert.rejects(hub.run("# runforge:debug\nx = (\n"), (e) => isCode("compile")(e) && e.lines.length > 0);
  assert.equal(hub.running, false);
});

// --- debug ---------------------------------------------------------------------------

async function debugging() {
  const c = await connected();
  await c.hub.run(DEBUG);
  assert.deepEqual(c.ev.line, [], "replies come later, never inside run()");
  await lineCount(c.ev, 4);
  assert.deepEqual(c.ev.line, ["CALIBRATING", "BAT 7900", "TOL 13 13", "DEBUG READY"], "TOL: the drive base's own done tolerances");
  return c;
}

// The AT line's numbers: [distance, heading, arm C, arm D].
const atOf = (reply) => {
  assert.match(reply[0], /^AT -?\d+ -?\d+\.\d+ -?\d+ -?\d+$/, reply[0]);
  assert.match(reply[1], /^BAT \d+$/, reply[1]);
  return reply[0].split(" ").slice(1).map(Number);
};

test("debug: CALIBRATING, BAT, TOL, DEBUG READY, then AT and BAT after every command", async () => {
  const { hub, ev } = await debugging();
  assert.equal(hub.running, true);
  assert.deepEqual(await ask(hub, ev, "F 200", 2), ["AT 200 0.0 0 0", "BAT 7850"]);
  assert.deepEqual(await ask(hub, ev, "T 90", 2), ["AT 200 91.17 0 0", "BAT 7849"], "a relative turn, like an arrow key's");
  assert.deepEqual(await ask(hub, ev, "F -50", 2), ["AT 150 91.17 0 0", "BAT 7848"]);
  // the distance is printed as a whole mm, cut towards 0 like Python's int()
  assert.deepEqual((await ask(hub, ev, "F -15.5", 2))[0], "AT 134 91.17 0 0");
  assert.deepEqual((await ask(hub, ev, "F 15.5", 2))[0], "AT 150 91.17 0 0");
  for (const cmd of ["W 500", "S 500 400", "X", "W 0"]) {
    assert.deepEqual((await ask(hub, ev, cmd, 2))[0], "AT 150 91.17 0 0", `${cmd} doesn't move anything`);
  }
  await hub.writeLine("Q");
  await until(ev, () => !hub.running);
  assert.equal(ev.line.at(-1), "DONE");
  assert.deepEqual(ev.running, [true, false]);
});

test("debug: a move that lands short holds there, and the next starts from the target", async () => {
  const { hub, ev } = await debugging();
  hub.landing.short = { mm: 1, deg: 2 };
  let [d, h] = atOf(await ask(hub, ev, "T 15", 2));
  assert.ok(Math.abs(h - 13.2) < 0.01, `2 degrees short (and the gyro's 1.3%): ${h}`);
  [d, h] = atOf(await ask(hub, ev, "F 10", 2));
  assert.equal(d, 9, "1 mm short");
  assert.ok(Math.abs(h - 13.2) < 0.01, "a straight keeps the heading it holds");
  [d, h] = atOf(await ask(hub, ev, "T 15", 2));
  assert.ok(Math.abs(h - 28.39) < 0.01, `from the target (15), not from 13: ${h}`);
  [d] = atOf(await ask(hub, ev, "F 10", 2));
  assert.equal(d, 19, "from the target (10), not from 9");
});

test("debug: a blocked move stops partway; with the arrow keys' S ... 1 it says STALLED", async () => {
  const { hub, ev } = await debugging();
  hub.landing.blocked = true;
  let [d] = atOf(await ask(hub, ev, "F 100", 2));
  assert.equal(d, 40, "40% of the way");
  await ask(hub, ev, "S 150 90 1", 2);
  assert.deepEqual(await ask(hub, ev, "F 100", 3), ["STALLED", "AT 80 0.0 0 0", "BAT 7848"]);
  hub.landing.blocked = false;
  [d] = atOf(await ask(hub, ev, "F 10", 2));
  assert.equal(d, 90, "the next move starts from where it got stuck");
});

test("debug: H turns to a heading the short way round and lands within half a degree", async () => {
  const { hub, ev } = await debugging();
  let [, h] = atOf(await ask(hub, ev, "H 90", 2));
  assert.ok(Math.abs(h - 90) <= 0.5, String(h));
  [, h] = atOf(await ask(hub, ev, "H -45", 2));
  assert.ok(Math.abs(h - -45) <= 0.5, String(h));
  // facing 172 (170 x 1.013): -170 is 18 degrees on clockwise, so it goes on to 190
  atOf(await ask(hub, ev, "H 0", 2));
  [, h] = atOf(await ask(hub, ev, "T 170", 2));
  assert.ok(h > 172 && h < 173, String(h));
  [, h] = atOf(await ask(hub, ev, "H -170", 2));
  assert.ok(Math.abs(h - 190) <= 0.5, `went the short way round: ${h}`);
  // and from there 0 is 190 back the other way, not 170 on
  [, h] = atOf(await ask(hub, ev, "H 0", 2));
  assert.ok(Math.abs(h - 0) <= 0.5 || Math.abs(h - 360) <= 0.5, String(h));
  // whole turns past the target: 365 from 0 is 5
  [, h] = atOf(await ask(hub, ev, "H 365", 2));
  assert.ok(Math.abs(h - 5) <= 0.5 || Math.abs(h - 365) <= 0.5, String(h));
  // H doesn't drive
  assert.equal(atOf(await ask(hub, ev, "H 45", 2))[0], 0);
});

test("debug: R adds the arc's length to the distance and its sweep to the heading", async () => {
  const { hub, ev } = await debugging();
  const len = (r, a) => (Math.abs(r) * a * Math.PI) / 180;
  let d = 0;
  let h = 0;
  for (const [r, a, turn] of [
    [150, 45, 45], // + radius curves right: clockwise, heading up
    [-150, 45, -45], // - radius curves left
    [150, -45, -45], // - angle drives it backwards: the distance goes down, the heading back
    [-150, -45, 45],
    [200, 90, 90],
  ]) {
    d += len(r, a);
    h += turn;
    const [dist, heading] = atOf(await ask(hub, ev, `R ${r} ${a}`, 2));
    assert.equal(dist, Math.trunc(d), `R ${r} ${a}: distance`);
    assert.ok(Math.abs(heading - h) < 0.01, `R ${r} ${a}: heading ${heading}, wanted ${h}`);
  }
  assert.equal(atOf(await ask(hub, ev, "R 150 45", 2))[0], Math.trunc(d + len(150, 45)));
});

test("debug: A turns an arm, GG makes both motors again with new gears", async () => {
  const { hub, ev } = await debugging();
  assert.deepEqual(atOf(await ask(hub, ev, "A C 200 -90", 2)), [0, 0, -90, 0]);
  assert.deepEqual(atOf(await ask(hub, ev, "A D 500 45", 2)), [0, 0, -90, 45]);
  // set_gears(left=[12, 36]): both motors are made again, so both arms read somewhere new
  // (77 here), and from now on D counts arm degrees at 3 motor turns per arm turn
  const after = atOf(await ask(hub, ev, "GG 12,36 -", 2));
  assert.deepEqual(after, [0, 0, 77, 77]);
  assert.deepEqual(atOf(await ask(hub, ev, "A D 200 30", 2)), [0, 0, 77, 107], "arm degrees with the gears on");
  assert.deepEqual(atOf(await ask(hub, ev, "A C 200 30", 2)), [0, 0, 107, 107]);
  // two trains on C, none on D
  assert.deepEqual(atOf(await ask(hub, ev, "GG - 12,28/12,20", 2)), [0, 0, 77, 77]);
  const [, , c] = atOf(await ask(hub, ev, "A C 200 90", 2));
  assert.ok(c === 166 || c === 167, `90 arm degrees on from 77: ${c}`);
  // G puts gears on one motor (picked in the app at a pause): like a motor made again, its angle jumps
  assert.deepEqual(atOf(await ask(hub, ev, "G D 12,36", 2)).slice(3), [77]);
});

test("debug: Q ends with DONE; a command after a pause is just the next command", async () => {
  const { hub, ev } = await debugging();
  await ask(hub, ev, "F 100", 2);
  await tick(30); // a pause: the program keeps running, nothing is printed
  assert.equal(hub.running, true);
  assert.equal(ev.line.length, 6);
  assert.deepEqual((await ask(hub, ev, "F 100", 2))[0], "AT 200 0.0 0 0");
  await hub.writeLine("Q");
  await until(ev, () => !hub.running);
  assert.deepEqual(ev.line.slice(-1), ["DONE"]);
  assert.ok(!ev.line.some((l) => l.startsWith("ERR")));
});

test("debug: a move's time depends on the speed last set (delayScale 1)", async () => {
  const hub = new FakeHub({ delayScale: 1 });
  await hub.connect();
  const lines = [];
  hub.on("line", (l) => lines.push(l));
  await hub.run(DEBUG);
  const ready = Date.now() + 3000;
  while (!lines.includes("DEBUG READY") && Date.now() < ready) await tick(10);
  const timed = async (cmd) => {
    const before = lines.length;
    const started = Date.now();
    await hub.writeLine(cmd);
    while (lines.length < before + 2) await tick(2);
    return Date.now() - started;
  };
  // It speeds up, cruises and slows down like a robot: 175 mm at 350 mm/s (and 700
  // mm/s/s) is 1 s, at half the speed 1.5 s. The same sum the map uses (moveTime).
  assert.equal(Math.round(moveTime({ op: "straight", mm: 175 }, { mm: 350, deg: 350 })), 1000);
  assert.equal(Math.round(moveTime({ op: "straight", mm: 175 }, { mm: 175, deg: 90 })), 1500);
  const fast = await timed("F 175");
  await timed("S 175 90"); // half the speed
  const slow = await timed("F 175");
  assert.ok(fast >= 950 && fast < 1350, `175 mm at 350 mm/s took ${fast}`);
  assert.ok(slow >= 1450 && slow < 1900, `175 mm at 175 mm/s took ${slow}`);
  // a small move still takes a moment
  const small = await timed("T 1");
  assert.ok(small >= 55 && small < 400, `a 1 degree turn took ${small}`);
  hub.stop();
  await new Promise((r) => (hub.running ? hub.on("running", (x) => x || r()) : r()));
});

test("debug: run() replaces the running program", async () => {
  const { hub, ev } = await debugging();
  await hub.run(SETUP);
  assert.deepEqual(ev.running, [true, false, true]);
  await lineCount(ev, 6);
  assert.deepEqual(ev.line.slice(4), ["PORTS ABCD", "SETUP READY"]);
});

test("stop() ends the program; halt() waits for it", async () => {
  const { hub, ev } = await connected();
  await hub.run(DEBUG);
  await lineCount(ev, 3);
  await hub.stop();
  assert.equal(hub.running, true); // stop doesn't wait
  await until(ev, () => !hub.running);

  await hub.run(DEBUG);
  await hub.halt();
  assert.equal(hub.running, false);
  const count = ev.line.length;
  await hub.writeLine("F 10"); // no program: thrown away
  await tick(20);
  assert.equal(ev.line.length, count);
});

test("only the debug and setup programs are played: any other prints nothing and ends", async () => {
  // "# runforge:jog" was a hub program until round 3: it is just "some other program" now
  for (const source of ["print('hello')\n", "# runforge:jog\nprint('JOG READY')\n"]) {
    const { hub, ev } = await connected();
    await hub.run(source);
    assert.equal(hub.running, true);
    await until(ev, () => !hub.running);
    assert.deepEqual(ev.line, [], source);
  }
});

test("drop(): connected and running go false, one disconnect, the program is gone", async () => {
  const { hub, ev } = await connected();
  await hub.run(DEBUG);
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
  await hub.run(DEBUG);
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
