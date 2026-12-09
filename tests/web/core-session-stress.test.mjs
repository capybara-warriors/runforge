// The flake hunt (round 3, item 7): round 2's browser test failed 1 run in 10 waiting for
// a breakpoint pause. This drives one session against the pretend hub for a few hundred
// rounds, pressing keys at awkward moments, and asserts it never hangs: after every round
// it reaches a pause, the end or the start within a deadline, and a breakpoint run from
// the top always pauses on the breakpoint. A seeded random walk, so a failure names the
// seed and the exact keys that led to it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PROGRAM_KEY, defaults } from "../../web/js/core/config.js";
import { Session } from "../../web/js/core/session.js";
import { FakeHub } from "../../web/js/hub/fake.js";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// mulberry32: small, seeded, good enough to pick keys
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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

const PROGRAM = ["robot.straight(60)", "robot.turn(30, absolute=True)", "# here", "robot.straight(-40)", "left_arm.run_angle(200, 30)", "robot.turn(0, absolute=True)"];

async function hunt({ delayScale, rounds, seed, deadline }) {
  const rand = random(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const storage = new MemoryStorage();
  storage.setItem(PROGRAM_KEY, JSON.stringify({ lines: PROGRAM, breaks: { steps: [], arc: [] } }));
  const hub = new FakeHub({ delayScale });
  hub.__sent = []; // every line the session wrote to the hub, to check nothing moves after Clear run
  const write = hub.writeLine.bind(hub);
  hub.writeLine = (text) => (hub.__sent.push(text), write(text));
  const log = [];
  const slips = [];
  const errors = [];
  let session;
  let s;
  // a fresh page on the same browser storage
  async function open() {
    if (session) errors.push(...session.state.errors);
    session = new Session({ config: defaults(), storage }); // (the song is random here: its N command is part of the walk)
    s = session.state;
    session.on("change", () => {
      const m = /\bline (\d+)/i.exec(s.message);
      if (s.phase === "paused" && s.debug && m && Number(m[1]) !== s.debug.cursor + 1) slips.push(`${s.debug.cursor}: ${s.message}`);
    });
    assert.equal(await session.connect(hub), true);
    await settle();
  }

  const where = () =>
    `${s.phase}/${s.callout} ${JSON.stringify(s.debug)} jog=${s.jog.busy}+${s.jog.waiting} hub.running=${hub.running} "${s.message}"` +
    ` (inside: mode=${session._mode} running=${session._running} loading=${session._loading} ending=${session._dbgEnding} cancel=${session._cancel})`;
  const stuck = (what) =>
    assert.fail(`seed ${seed}, delayScale ${delayScale}: no ${what} within ${deadline} ms.\nkeys: ${log.join(" | ")}\nstate: ${where()}\ncode: ${JSON.stringify(session.code())} breaks ${JSON.stringify(session.breaks())}`);
  async function waitFor(check, what) {
    const end = Date.now() + deadline;
    while (!check()) {
      if (Date.now() > end) stuck(what);
      await tick(1);
    }
  }
  // canStop() is false only when nothing is moving or being sent
  const restful = () =>
    !session.canStop() &&
    ((s.phase === "paused" && s.debug && !s.jog.busy && !s.jog.waiting && hub.running) || (s.phase === "ready" && s.debug === null && !hub.running));
  const settle = () => waitFor(restful, "pause, end or start");
  const moving = () => waitFor(() => s.phase === "driving" || restful(), "line to start moving");

  const press = (label, fn) => {
    log.push(label);
    return fn();
  };
  const keys = {
    // the round-2 flake, as the browser test does it: back to start, a breakpoint, Run
    async breakpointFromTheTop() {
      press("r", () => session.restart());
      await waitFor(() => s.debug === null && s.phase === "ready", "start after r");
      const line = pick([1, 2, 3, 4]); // on a note, it lands on the next code line
      press(`break ${line}`, () => session.toggleBreak(line));
      const [at] = session.breaks();
      press("Enter", () => session.go());
      await waitFor(() => s.phase === "paused" && s.debug && s.debug.cursor === at && s.debug.status === "paused", `pause at the breakpoint on line ${at + 1}`);
      press(`break ${at} off`, () => session.toggleBreak(at));
      assert.deepEqual(session.breaks(), []);
    },
    async runRightAfterBackToStart() {
      press("r", () => session.restart());
      press("Enter", () => session.go());
    },
    async stepDuringAMove() {
      press("Enter", () => session.go());
      await moving();
      press("Space", () => session.step());
    },
    async arrowWhileTheSpeedChangeIsInFlight() {
      // a pause sends the arrow keys' speed at once: press before its AT is back
      press("Space", () => session.step());
      await waitFor(() => s.phase === "paused" || restful(), "a pause");
      press("Up", () => session.move("forward"));
      if (rand() < 0.5) press("Up", () => session.move("forward"));
    },
    async enterTwice() {
      press("Enter", () => session.go());
      press("Enter", () => session.go());
    },
    async stopDuringTheUpload() {
      press("r", () => session.restart());
      await settle();
      press("Enter", () => session.go());
      if (rand() < 0.5) await waitFor(() => s.phase === "uploading" || s.phase === "calibrating" || restful(), "upload");
      press("Esc", () => session.stop());
    },
    async stopMidLine() {
      press("Enter", () => session.go());
      await moving();
      press("Esc", () => session.stop());
    },
    async arrowsAndUndoInARush() {
      for (let i = 0; i < 4; i++) {
        const k = pick(["forward", "back", "right", "left", "undo"]);
        press(k, () => (k === "undo" ? session.undo() : session.move(k)));
      }
    },
    async runThenArrow() {
      press("Enter", () => session.go());
      await tick(Math.floor(rand() * 5));
      press("Up", () => session.move("forward"));
    },
    // Clear run (round 8): at any moment, moving or not; the code must stay empty and the
    // robot end up let go, with no move sent after the clear
    async clearRunAtAnAwkwardMoment() {
      const how = pick(["line", "arrow", "upload", "pause"]);
      if (how === "line") {
        press("Enter", () => session.go());
        await moving();
      } else if (how === "arrow") {
        press("Up", () => session.move("forward"));
        if (rand() < 0.5) press("Right", () => session.move("right"));
      } else if (how === "upload") {
        press("r", () => session.restart());
        await settle();
        press("Enter", () => session.go());
      }
      await tick(Math.floor(rand() * 3));
      press("n", () => session.startOver());
      const sentAt = hub.__sent ? hub.__sent.length : 0;
      await waitFor(() => s.phase === "ready" && s.debug === null && !hub.running && !session.canStop(), "start after Clear run");
      assert.deepEqual(session.code(), [], `seed ${seed}: the code stays empty after Clear run (keys: ${log.join(" | ")})`);
      if (hub.__sent) assert.deepEqual(hub.__sent.slice(sentAt).filter((w) => /^[FTHRA] /.test(w)), [], `seed ${seed}: nothing moved after Clear run`);
    },
    async backToStartDuringAMove() {
      press("Up", () => session.move("forward"));
      press("r", () => session.restart());
    },
  };
  const names = Object.keys(keys);

  await open();
  const counts = {};
  for (let round = 0; round < rounds; round++) {
    const name = pick(names);
    counts[name] = (counts[name] || 0) + 1;
    log.splice(0, Math.max(0, log.length - 30)); // the keys of the last few rounds
    log.push(`[round ${round}: ${name}]`);
    await keys[name]();
    await settle();
    // the program shouldn't drift away from something runnable: put it back now and then
    if (session.code().length > 14 || !session.code().length) {
      await session.disconnect();
      storage.setItem(PROGRAM_KEY, JSON.stringify({ lines: PROGRAM, breaks: { steps: [], arc: [] } }));
      await open();
    }
  }
  errors.push(...s.errors);
  await hub.disconnect();
  return { slips, errors, counts };
}

for (const [delayScale, rounds, deadline] of [
  [0, 300, 3000],
  [0.02, 150, 6000],
]) {
  test(`a few hundred rounds of awkward keys never hang the session (delayScale ${delayScale})`, { timeout: 240000 * Number(process.env.RUNFORGE_STRESS_ROUNDS || 1) }, async () => {
    const seed = Number(process.env.RUNFORGE_STRESS_SEED || 20261207);
    const scale = Number(process.env.RUNFORGE_STRESS_ROUNDS || 1); // RUNFORGE_STRESS_ROUNDS=10 for a longer hunt
    const { slips, errors, counts } = await hunt({ delayScale, rounds: Math.round(rounds * scale), seed, deadline });
    assert.deepEqual(errors, []);
    assert.deepEqual(slips, [], "a paused message names the line the cursor is on");
    assert.equal(Object.keys(counts).length, 11, JSON.stringify(counts));
  });
}
