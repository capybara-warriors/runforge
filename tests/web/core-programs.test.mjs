// Every program the app makes must compile with the hub's own compiler (mpy-cross), and
// say what the protocol in web/DESIGN.md says it says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileFile, compileProgram } from "../../web/js/hub/compiler.js";
import { INTERNAL_NAMES, mergeMotors, namesFromConfig, arcCode, stepsCode } from "../../web/js/core/codegen.js";
import { defaults } from "../../web/js/core/config.js";
import {
  STARTER_NAMES,
  completeProgram,
  jogProgram,
  movesText,
  runProgram,
  setupCode,
  setupProbeProgram,
  starterKit,
} from "../../web/js/core/programs.js";

const CG = JSON.parse(readFileSync(new URL("fixtures/codegen.json", import.meta.url), "utf8"));
const LIFT = { name: "lift arm", gears: [12, 36] };
const CRANE = { name: "crane", gears: [[12, 28], [12, 20]] };

function config(change = () => {}) {
  const cfg = defaults();
  change(cfg);
  return cfg;
}

const CONFIGS = {
  default: config(),
  "no attachments": config((c) => (c.attachments = { left: null, right: null })),
  "only a left attachment": config((c) => (c.attachments.right = null)),
  "only a right attachment": config((c) => (c.attachments.left = null)),
  "ports E and F": config((c) => {
    c.drive.left = { port: "E", direction: "clockwise" };
    c.drive.right = { port: "F", direction: "counterclockwise" };
    c.attachments = { left: { port: "A", direction: "counterclockwise" }, right: { port: "B", direction: "clockwise" } };
    c.drive.wheelDiameter = 55.3;
    c.drive.axleTrack = 128.3;
  }),
};

// A path that uses everything: gears, both arms, notes, spots, a gear change midway.
const BUSY_CASE = CG.cases.find((c) => c.name === "gear changes");
const SPOTS_CASE = CG.cases.find((c) => c.name === "swerve right");
const NOTES_CASE = CG.cases.find((c) => c.name === "notes before and after driving");
const SHARP_CASE = CG.cases.find((c) => c.name === "big turn at the end");

async function compiles(source, name = "main.py") {
  try {
    await compileFile(source, name);
  } catch (e) {
    const numbered = source.split("\n").map((l, i) => `${String(i + 1).padStart(3)} ${l}`).join("\n");
    assert.fail(`${name} didn't compile: ${e.message}\n${numbered}`);
  }
}

// ---------------------------------------------------------------- jog

for (const [name, cfg] of Object.entries(CONFIGS)) {
  for (const [label, attach] of [
    ["no gears", { C: null, D: null }],
    ["starting gears", { C: cfg.attachments.right ? CRANE : null, D: cfg.attachments.left ? LIFT : null }],
  ]) {
    test(`jog program compiles: ${name}, ${label}`, async () => {
      const src = jogProgram(cfg, attach);
      assert.ok(src.startsWith("# runforge:jog\n"));
      await compiles(src);
      await compileProgram(src);
    });
  }
}

test("jog program: the protocol and the fixed speed", () => {
  const src = jogProgram(CONFIGS.default, { C: CRANE, D: LIFT });
  for (const needed of [
    'print("CALIBRATING")',
    "while not hub.imu.ready():",
    "hub.light.on(Color.RED)",
    "wait(200)",
    "robot.reset()",
    "hub.light.on(Color.GREEN)",
    'print("BAT", hub.battery.voltage())',
    'print("JOG READY")',
    'print("AT", robot.distance(), robot.angle(), turned("C"), turned("D"))',
    'print("DONE")',
    "speed(150, 90)",
    "straight_acceleration=2 * mm",
    "_set_gears(left=[12, 36], right=[[12, 28], [12, 20]])",
    'elif cmd[0] == "S":',
    'elif cmd[0] == "G":',
  ]) {
    assert.ok(src.includes(needed), needed);
  }
  // red light, then reset, then green, then JOG READY
  const order = ["hub.imu.ready()", "wait(200)", "robot.reset()", "Color.GREEN", "JOG READY"].map((s) => src.indexOf(s));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(jogProgram(CONFIGS.default).includes("_set_gears()  #"));
});

test("setup code: internal names always, None for a missing attachment, no Names class", () => {
  const cfg = config((c) => {
    c.attachments.left = null;
    c.names = { robot: "bot.robot", left: "bot.l", right: "bot.r", gears: "bot.g" };
  });
  const src = setupCode(cfg);
  assert.ok(src.includes("PORTS = dict(C=(Port.C, Direction.COUNTERCLOCKWISE), D=None)"));
  assert.ok(src.includes("global right_arm, left_arm"));
  assert.ok(src.includes("set_gears = _set_gears"));
  assert.ok(!/\bbot\./.test(src) && !src.includes("Names"));
  assert.ok(src.includes("except OSError:"));
  assert.ok(src.includes("robot = DriveBase(Motor(Port.A, Direction.COUNTERCLOCKWISE), Motor(Port.B, Direction.CLOCKWISE), 56, 112)"));
  assert.ok(setupCode(CONFIGS["ports E and F"]).includes("55.3, 128.3)"));
});

// ---------------------------------------------------------------- test runs

const RUN_LINES = {
  "steps with gears": BUSY_CASE.steps,
  "arc with gears": BUSY_CASE.arc,
  "steps with spots": SPOTS_CASE.steps,
  "arc with spots": SPOTS_CASE.arc,
  "notes": NOTES_CASE.steps,
  "sharp corner notes": SHARP_CASE.arc,
  "nothing": [],
};

for (const [cfgName, cfg] of Object.entries(CONFIGS)) {
  for (const [name, lines] of Object.entries(RUN_LINES)) {
    test(`run program compiles: ${cfgName}, ${name}`, async () => {
      const src = runProgram(cfg, lines);
      assert.ok(src.startsWith("# runforge:run\n"));
      await compiles(src);
    });
  }
}

test("run program: LINE before each real line, in order, and the ending", () => {
  const lines = BUSY_CASE.steps.concat(["# a note at the end"]);
  const src = runProgram(CONFIGS.default, lines);
  const after = src.slice(src.indexOf('print("DRIVING")'));
  const marks = [...after.matchAll(/print\("LINE", (\d+)\)\n(.*)/g)];
  const real = lines.map((l, i) => [i, l]).filter(([, l]) => !l.startsWith("#"));
  assert.deepEqual(marks.map((m) => [Number(m[1]), m[2]]), real);
  assert.ok(after.includes("# a note at the end"));
  assert.ok(src.includes(
    "robot.settings(straight_speed=350, straight_acceleration=700, turn_rate=350, turn_acceleration=700)\nprint(\"DRIVING\")",
  ));
  const end = after.slice(after.lastIndexOf("left_arm.run_angle"));
  assert.ok(/robot\.stop\(\)[^\n]*\nprint\("BAT", hub\.battery\.voltage\(\)\)[^\n]*\nprint\("DONE"\)\n$/.test(end), end);
  assert.ok(!src.includes("multitask") && !src.includes("for cmd in commands()"));
  const gyro = ["CALIBRATING", "robot.reset()", "Color.GREEN", '"BAT"', "DRIVING"].map((s) => src.indexOf(s));
  assert.deepEqual([...gyro].sort((a, b) => a - b), gyro);
});

// ---------------------------------------------------------------- setup probe

test("setup probe compiles and speaks the setup protocol", async () => {
  const src = setupProbeProgram();
  assert.ok(src.startsWith("# runforge:setup\n"));
  await compiles(src);
  for (const needed of [
    'print("PORTS"',
    'print("SETUP READY")',
    "getattr(Port, letter, None)",
    "run_angle(300, deg)",
    "robot.use_gyro(False)",
    "straight_speed=150",
    "turn_rate=90",
    'print("AT", robot.distance(), robot.angle())',
    'print("OK")',
    'print("ERR", e)',
    'print("DONE")',
    ".close()",
  ]) {
    assert.ok(src.includes(needed), needed);
  }
  assert.ok(!src.includes("imu.ready"), "no gyro wait");
  assert.ok(src.indexOf('print("PORTS"') < src.indexOf('print("SETUP READY")'));
});

// ---------------------------------------------------------------- copy outputs

test("movesText is the lines and a newline", () => {
  assert.equal(movesText(["robot.straight(10)", "# x"]), "robot.straight(10)\n# x\n");
  assert.equal(movesText([]), "");
  const names = namesFromConfig({ names: { robot: "bot.robot", left: "bot.left_arm", right: "bot.right_arm", gears: "bot.set_gears" } });
  const text = movesText(stepsCode(BUSY_CASE.moves, names));
  assert.ok(text.includes("bot.set_gears(right=[12, 36])") && text.includes("bot.right_arm.run_angle(200, 90)"));
  assert.ok(text.startsWith("bot.robot.straight(100)\n"));
});

const COMPLETE_LINES = {
  "gears and both arms": BUSY_CASE.steps,
  "arc code": arcCode(mergeMotors(SPOTS_CASE.moves), SPOTS_CASE.pose, INTERNAL_NAMES),
  notes: NOTES_CASE.steps,
  "no moves": [],
};

for (const [cfgName, cfg] of Object.entries(CONFIGS)) {
  for (const [name, lines] of Object.entries(COMPLETE_LINES)) {
    test(`complete program compiles: ${cfgName}, ${name}`, async () => {
      await compiles(completeProgram(cfg, lines));
    });
  }
}

test("complete program: plain, top to bottom", () => {
  const src = completeProgram(CONFIGS.default, BUSY_CASE.steps);
  const order = [
    "from pybricks.hubs import PrimeHub",
    "hub = PrimeHub()",
    "robot = DriveBase(left_wheel, right_wheel, 56, 112)",
    "robot.use_gyro(True)",
    "straight_speed=350",
    "right_arm = Motor(Port.C, Direction.COUNTERCLOCKWISE)",
    "left_arm = Motor(Port.D, Direction.CLOCKWISE)",
    "def set_gears(left=None, right=None):",
    "global right_arm, left_arm",
    "while not hub.imu.ready():",
    "robot.reset()",
    "Color.GREEN",
    BUSY_CASE.steps[0],
    BUSY_CASE.steps[BUSY_CASE.steps.length - 1],
    "robot.stop()",
    "right_arm.stop()",
    "left_arm.stop()",
  ].map((s) => [s, src.indexOf(s)]);
  for (const [s, i] of order) assert.ok(i >= 0, `missing: ${s}`);
  const at = order.map(([, i]) => i);
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  assert.ok(src.includes(`${BUSY_CASE.steps.join("\n")}\n\n# Done`), "a blank line, then the moves");
  assert.ok(!src.includes("read_input_byte") && !src.includes("print("));
});

test("complete program: set_gears only when the moves use it; arms only when set up", () => {
  const noGears = completeProgram(CONFIGS.default, ["robot.straight(100)"]);
  assert.ok(!noGears.includes("def set_gears"));
  const none = completeProgram(CONFIGS["no attachments"], ["robot.straight(100)"]);
  assert.ok(!none.includes("_arm"));
  const leftOnly = completeProgram(CONFIGS["only a left attachment"], ["robot.straight(100)"]);
  assert.ok(leftOnly.includes("left_arm = Motor(Port.D") && !leftOnly.includes("right_arm"));
});

test("complete program: an arm the moves use but the setup lacks gets a port and a comment", async () => {
  const src = completeProgram(CONFIGS["no attachments"], BUSY_CASE.steps);
  assert.ok(src.includes("The moves use the right attachment motor, but the setup doesn't have one."));
  assert.ok(src.includes("right_arm = Motor(Port.C, Direction.CLOCKWISE)"));
  assert.ok(src.includes("left_arm = Motor(Port.D, Direction.CLOCKWISE)"));
  // the spare port is one nothing else uses
  const crowded = config((c) => {
    c.attachments = { left: { port: "C", direction: "clockwise" }, right: null };
  });
  const s2 = completeProgram(crowded, BUSY_CASE.steps);
  assert.ok(s2.includes("right_arm = Motor(Port.D, Direction.CLOCKWISE)"), s2);
  await compiles(s2);
});

for (const [cfgName, cfg] of Object.entries(CONFIGS)) {
  for (const [name, c] of [["gears", BUSY_CASE], ["spots", SPOTS_CASE], ["empty", { moves: [] }]]) {
    test(`starter kit compiles, file by file: ${cfgName}, ${name}`, async () => {
      const kit = starterKit(cfg, stepsCode(c.moves, STARTER_NAMES));
      assert.deepEqual(Object.keys(kit).sort(), ["bot.py", "main.py", "run_A.py"]);
      for (const [file, src] of Object.entries(kit)) await compiles(src, file);
    });
  }
}

test("starter kit: the pieces fit together", () => {
  const kit = starterKit(CONFIGS.default, stepsCode(BUSY_CASE.moves, STARTER_NAMES));
  const bot = kit["bot.py"];
  for (const needed of ["class Bot", "self.hub = PrimeHub()", "self.robot = DriveBase(", "self.left_arm", "self.right_arm",
    "def reset_speed(self):", "def wait_until_ready(self):", "def start_run(self):", "self.robot.reset()",
    "def end_run(self):", "def set_gears(self, left=None, right=None):", "straight_speed=350"]) {
    assert.ok(bot.includes(needed), needed);
  }
  const main = kit["main.py"];
  for (const needed of ["from pybricks.tools import hub_menu", "from bot import Bot", "from run_A import run_A",
    'RUNS = {"A": run_A}', "bot.wait_until_ready()", "bot.start_run()", "bot.end_run()", "letters * 2", "run_B"]) {
    assert.ok(main.includes(needed), needed);
  }
  const run = kit["run_A.py"];
  assert.ok(run.includes("def run_A(bot):\n    robot = bot.robot\n    robot.straight(100)\n"));
  assert.ok(run.includes("    bot.set_gears(right=[12, 36])") && run.includes("    bot.right_arm.run_angle(200, 90)"));
  const none = starterKit(CONFIGS["no attachments"], ["robot.straight(10)"]);
  assert.ok(none["bot.py"].includes("LEFT_ARM = None") && none["bot.py"].includes("RIGHT_ARM = None"));
});
