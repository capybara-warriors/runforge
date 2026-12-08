// One line of the program (web/js/core/lines.js): reading it, writing it back, the
// command the debug program gets for it, merging two lines into one, changing one of its
// numbers, and reading the step code back as moves for the arcs. The contract is "Code
// lines" in web/DESIGN.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { INTERNAL_NAMES, namesFromConfig, simulate, stepsCode } from "../../web/js/core/codegen.js";
import { defaults } from "../../web/js/core/config.js";
import { displayLine, isCodeLine, lineMotion, lineNumbers, mergeLines, moveTime, movesFromLines, nearestHeading, parseLine, renderLine, setLineNumber, wireCommand } from "../../web/js/core/lines.js";
import { STARTER_NAMES, completeProgram, movesText, starterKit } from "../../web/js/core/programs.js";
import { compileFile } from "../../web/js/hub/compiler.js";

const CG = JSON.parse(readFileSync(new URL("fixtures/codegen.json", import.meta.url), "utf8"));
const TEAM = namesFromConfig({ names: { robot: "bot.robot", left: "bot.left_arm", right: "bot.right_arm", gears: "bot.set_gears" } });
const OTHER = namesFromConfig({ names: { robot: "rover", left: "claw", right: "lift", gears: "gears_on" } });

const ok = (text, names) => {
  const r = parseLine(text, names);
  assert.equal(r.ok, true, `${text} should parse: ${r.error}`);
  return r.stmt;
};
const bad = (text, pattern, names) => {
  const r = parseLine(text, names);
  assert.equal(r.ok, false, `${text} should be refused`);
  assert.equal(typeof r.error, "string");
  assert.ok(r.error.length > 10, `a real sentence for ${text}`);
  if (pattern) assert.match(r.error, pattern, text);
  return r.error;
};

// Every documented line form, as typed with RunForge's own names, and what it reads as.
const FORMS = [
  ["robot.straight(200)", { op: "straight", mm: 200 }],
  ["robot.straight(-35)", { op: "straight", mm: -35 }],
  ["robot.turn(90)", { op: "turn", deg: 90, absolute: false }],
  ["robot.turn(-45)", { op: "turn", deg: -45, absolute: false }],
  ["robot.turn(90, absolute=True)", { op: "turn", deg: 90, absolute: true }],
  ["robot.turn(-170, absolute=True)", { op: "turn", deg: -170, absolute: true }],
  ["robot.arc(radius=150, angle=45)", { op: "arc", radius: 150, angle: 45 }],
  ["robot.arc(radius=-150, angle=-45)", { op: "arc", radius: -150, angle: -45 }],
  ["left_arm.run_angle(200, 90)", { op: "motor", port: "D", speed: 200, deg: 90 }],
  ["right_arm.run_angle(500, -180)", { op: "motor", port: "C", speed: 500, deg: -180 }],
  ["set_gears(left=[12, 36])", { op: "gears", left: [12, 36], right: null }],
  ["set_gears(right=[[12, 28], [12, 20]])", { op: "gears", left: null, right: [[12, 28], [12, 20]] }],
  ["set_gears(left=[8, 24], right=[12, 36])", { op: "gears", left: [8, 24], right: [12, 36] }],
  ["wait(500)", { op: "wait", ms: 500 }],
  ["wait(0)", { op: "wait", ms: 0 }],
  ["# a note", { op: "note", text: "a note" }],
  ["", { op: "blank" }],
];

describe("parseLine", () => {
  test("every documented form, with RunForge's names", () => {
    for (const [text, stmt] of FORMS) assert.deepEqual(ok(text), stmt, text);
  });

  test("every documented form, with the team's names", () => {
    for (const [text, stmt] of FORMS) {
      const team = renderLine(stmt, TEAM);
      assert.deepEqual(ok(team, TEAM), stmt, team);
      const other = renderLine(stmt, OTHER);
      assert.deepEqual(ok(other, OTHER), stmt, other);
      if (text) assert.ok(!/^robot\.|left_arm|right_arm|^set_gears/.test(other), `renamed: ${other}`);
    }
    assert.deepEqual(ok("bot.robot.straight(200)", TEAM), { op: "straight", mm: 200 });
    assert.deepEqual(ok("bot.left_arm.run_angle(200, 90)", TEAM), { op: "motor", port: "D", speed: 200, deg: 90 });
    assert.deepEqual(ok("bot.set_gears(right=[12, 36])", TEAM), { op: "gears", left: null, right: [12, 36] });
    assert.deepEqual(ok("claw.run_angle(100, 5)", OTHER), { op: "motor", port: "D", speed: 100, deg: 5 });
    assert.deepEqual(ok("lift.run_angle(100, 5)", OTHER), { op: "motor", port: "C", speed: 100, deg: 5 });
  });

  test("a trailing # note is kept as the line's comment", () => {
    assert.deepEqual(ok("robot.straight(200)  # past the bridge"), { op: "straight", mm: 200, comment: "past the bridge" });
    assert.deepEqual(ok("robot.turn(90, absolute=True) #face the wall"), { op: "turn", deg: 90, absolute: true, comment: "face the wall" });
    assert.deepEqual(ok("bot.robot.arc(radius=150, angle=45)  # round the tree", TEAM), {
      op: "arc", radius: 150, angle: 45, comment: "round the tree",
    });
    assert.deepEqual(ok("bot.right_arm.run_angle(200, 90)  # motor degrees", TEAM), {
      op: "motor", port: "C", speed: 200, deg: 90, comment: "motor degrees",
    });
    assert.deepEqual(ok("set_gears(left=[12, 36])  # left: lift arm"), { op: "gears", left: [12, 36], right: null, comment: "left: lift arm" });
    assert.deepEqual(ok("wait(500)  # let it settle"), { op: "wait", ms: 500, comment: "let it settle" });
    // a quote mark in the note is fine: it's a Python comment
    assert.deepEqual(ok("robot.straight(10)  # don't bump it"), { op: "straight", mm: 10, comment: "don't bump it" });
    assert.deepEqual(ok("robot.straight(10)  #"), { op: "straight", mm: 10 }, "an empty note is no note");
  });

  test("the other ways Python allows: named numbers, positional arc, spaces, a semicolon", () => {
    assert.deepEqual(ok("robot.straight(distance=200)"), { op: "straight", mm: 200 });
    assert.deepEqual(ok("robot.turn(angle=90, absolute=True)"), { op: "turn", deg: 90, absolute: true });
    assert.deepEqual(ok("robot.turn(90, absolute=False)"), { op: "turn", deg: 90, absolute: false });
    assert.deepEqual(ok("robot.arc(150, 45)"), { op: "arc", radius: 150, angle: 45 });
    assert.deepEqual(ok("robot.arc(150, angle=45)"), { op: "arc", radius: 150, angle: 45 });
    assert.deepEqual(ok("left_arm.run_angle(speed=200, rotation_angle=90)"), { op: "motor", port: "D", speed: 200, deg: 90 });
    assert.deepEqual(ok("wait(time=250)"), { op: "wait", ms: 250 });
    assert.deepEqual(ok("   robot.straight( 200 )  "), { op: "straight", mm: 200 });
    assert.deepEqual(ok("robot.straight(200);"), { op: "straight", mm: 200 });
    assert.deepEqual(ok("robot.straight(+20)"), { op: "straight", mm: 20 });
    assert.deepEqual(ok("set_gears(left=[12,36])"), { op: "gears", left: [12, 36], right: null });
    assert.deepEqual(ok("set_gears(left=None, right=[12, 36])"), { op: "gears", left: null, right: [12, 36] });
    assert.deepEqual(ok("set_gears()"), { op: "gears", left: null, right: null });
    assert.deepEqual(ok("#no space"), { op: "note", text: "no space" });
    assert.deepEqual(ok("   "), { op: "blank" });
    assert.ok(Object.is(ok("robot.straight(-0)").mm, 0), "never -0");
    // the biggest numbers allowed
    ok("robot.straight(5000)");
    ok("robot.straight(-5000)");
    ok("robot.turn(3600)");
    ok("robot.arc(radius=5000, angle=-3600)");
    ok("right_arm.run_angle(2000, 36000)");
    ok("wait(30000)");
  });

  test("decimals: says to use a whole number and what the hub would do", () => {
    bad("robot.straight(20.5)", /whole number.*20\.5 would be 20/);
    bad("robot.turn(-12.7)", /whole number.*would be -12/);
    bad("robot.arc(radius=150.0, angle=45)", /whole number/);
    bad("left_arm.run_angle(200, .5)", /whole number/);
    bad("wait(0.5)", /whole number/);
  });

  test("words or nothing where a number goes", () => {
    bad("robot.straight(far)", /"far" isn't a number/);
    bad("robot.straight(1e3)", /isn't a number/);
    bad("robot.turn(ninety, absolute=True)", /isn't a number/);
    bad("left_arm.run_angle(fast, 90)", /isn't a number/);
    bad("robot.straight()", /Put how many mm to drive in the brackets/);
    bad("robot.arc(radius=150)", /Put how many degrees/);
    bad("robot.straight(,)", /comma with nothing/);
    bad("robot.straight(1, 2)", /Too many numbers/);
    bad("robot.straight(distance=1, distance=2)", /twice/);
    bad("robot.straight(200, distance=200)", /twice/);
    bad("robot.straight(distance=200, 5)", /before the name= parts/);
  });

  test("the wrong robot or motor name says what they are called here", () => {
    bad("robo.straight(200)", /called robot here/);
    bad("straight(200)", /called robot here/);
    bad("robot.straight(200)", /called bot\.robot here/, TEAM);
    bad("left_arm.run_angle(200, 90)", /bot\.left_arm and bot\.right_arm/, TEAM);
    bad("arm.run_angle(200, 90)", /left_arm and right_arm/);
    bad("set_gears(left=[12, 36])", /doesn't know "set_gears"/, TEAM);
  });

  test("an unknown call lists what RunForge can step through", () => {
    for (const text of ["robot.drive(100, 0)", "print(5)", "left_arm.run(300)", "robot.stop()", "hub.speaker.beep()"]) {
      bad(text, /straight, turn, arc, run_angle, set_gears and wait/);
    }
    bad("bot.robot.drive(1, 2)", /bot\.set_gears/, TEAM);
    bad("robot.turn(90, then=Stop.HOLD)", /doesn't know "then="/);
    bad("left_arm.run_angle(200, 90, wait=False)", /doesn't know "wait="/);
    bad("robot.arc(radius=150, distance=100)", /angle=/);
  });

  test("brackets and quote marks", () => {
    bad("robot.straight(200", /missing a closing bracket/);
    bad("robot.straight200)", /closing bracket \) too many/);
    bad("robot.straight", /Add brackets/);
    bad("robot.straight 200", /can't read this line/);
    bad("x = 5", /can't read this line/);
    bad('robot.straight("200")', /quote marks/);
    bad("wait('500')", /quote marks/);
  });

  test("numbers that don't make sense", () => {
    bad("robot.arc(radius=0, angle=45)", /radius can't be 0.*turn\(\)/);
    bad("left_arm.run_angle(0, 90)", /speed has to be more than 0/);
    bad("right_arm.run_angle(-200, 90)", /speed has to be more than 0.*degrees negative/);
    bad("wait(-1)", /less than 0/);
    bad("robot.turn(90, absolute=true)", /True or False, with a capital/);
    bad("robot.turn(90, absolute=1)", /True or False/);
  });

  test("numbers that are too big say the most", () => {
    bad("robot.straight(5001)", /5001 is too big.*the most is 5000/);
    bad("robot.straight(-5001)", /too big.*5000/);
    bad("robot.turn(3601)", /the most is 3600/);
    bad("robot.arc(radius=5001, angle=45)", /the most is 5000/);
    bad("robot.arc(radius=150, angle=3601)", /the most is 3600/);
    bad("right_arm.run_angle(2001, 90)", /the most is 2000/);
    bad("right_arm.run_angle(200, 36001)", /the most is 36000/);
    bad("wait(30001)", /the most is 30000/);
  });

  test("bad gears", () => {
    bad("set_gears(left=12)", /left gears should be a list of tooth counts/);
    bad("set_gears(right=[12])", /right gears should be a list/);
    bad("set_gears(left=[12, 0])", /list of tooth counts/);
    bad("set_gears(left=[12, 36.5])", /list of tooth counts/);
    bad("set_gears(left=[])", /list of tooth counts/);
    bad("set_gears(left=[12, 36,])", /list of tooth counts/);
    bad("set_gears([12, 36])", /Say which side/);
    bad("set_gears(middle=[12, 36])", /left= or right=/);
    bad("set_gears(left=[12, 36], left=[8, 24])", /twice/);
  });
});

describe("renderLine and displayLine", () => {
  test("render(parse(x)) === x for every line of the fixture's step and arc code", () => {
    let n = 0;
    for (const c of CG.cases) {
      for (const line of [...c.steps, ...c.arc]) {
        assert.equal(renderLine(ok(line)), line, `${c.name}: ${line}`);
        n++;
      }
    }
    assert.ok(n > 500, `${n} lines checked`);
  });

  test("the one standard way", () => {
    assert.equal(renderLine(ok("robot.straight( 200 );")), "robot.straight(200)");
    assert.equal(renderLine(ok("robot.arc(150, 45)")), "robot.arc(radius=150, angle=45)");
    assert.equal(renderLine(ok("robot.turn(90, absolute=False)")), "robot.turn(90)");
    assert.equal(renderLine(ok("robot.straight(10) #x")), "robot.straight(10)  # x");
    assert.equal(renderLine(ok("set_gears(right=[[12,28],[12,20]], left=[12,36])")), "set_gears(left=[12, 36], right=[[12, 28], [12, 20]])");
    assert.equal(renderLine(ok("set_gears(left=None)")), "set_gears()");
    assert.equal(renderLine(ok("#   spaced note  ")), "# spaced note");
    assert.equal(renderLine({ op: "note", text: "" }), "#");
    assert.equal(renderLine({ op: "blank" }), "");
    assert.equal(renderLine(ok("wait(time=5)")), "wait(5)");
    assert.throws(() => renderLine({ op: "jump" }), /unknown statement/);
  });

  test("render with the team's names", () => {
    assert.equal(renderLine(ok("left_arm.run_angle(200, 90)  # up"), TEAM), "bot.left_arm.run_angle(200, 90)  # up");
    assert.equal(renderLine(ok("set_gears(left=[12, 36])"), TEAM), "bot.set_gears(left=[12, 36])");
    assert.equal(renderLine(ok("wait(5)"), TEAM), "wait(5)", "wait is never renamed");
  });

  test("displayLine shows stored lines with the team's names", () => {
    assert.equal(displayLine("robot.straight(200)", TEAM), "bot.robot.straight(200)");
    assert.equal(displayLine("robot.turn(90, absolute=True)  # face it", OTHER), "rover.turn(90, absolute=True)  # face it");
    assert.equal(displayLine("right_arm.run_angle(200, 90)  # motor degrees", OTHER), "lift.run_angle(200, 90)  # motor degrees");
    assert.equal(displayLine("left_arm.run_angle(200, 90)", OTHER), "claw.run_angle(200, 90)");
    assert.equal(displayLine("set_gears(left=[12, 36])  # left: lift arm", OTHER), "gears_on(left=[12, 36])  # left: lift arm");
    assert.equal(displayLine("# spot 1: bridge", OTHER), "# spot 1: bridge");
    assert.equal(displayLine("", OTHER), "");
    assert.equal(displayLine("wait(500)", OTHER), "wait(500)");
    // the internal names: the line exactly as stored
    assert.equal(displayLine("robot.straight( 5 )", INTERNAL_NAMES), "robot.straight( 5 )");
    // a line that doesn't parse is shown as it is
    assert.equal(displayLine("robot.fly(5)", OTHER), "robot.fly(5)");
    // every fixture line, renamed and read back with those names, is the same statement
    for (const c of CG.cases.slice(0, 40)) {
      for (const line of c.steps) assert.deepEqual(ok(displayLine(line, TEAM), TEAM), ok(line), line);
    }
  });

  test("isCodeLine", () => {
    assert.equal(isCodeLine("robot.straight(1)"), true);
    assert.equal(isCodeLine("  wait(5)  # x"), true);
    assert.equal(isCodeLine("# note"), false);
    assert.equal(isCodeLine("   # note"), false);
    assert.equal(isCodeLine(""), false);
    assert.equal(isCodeLine("   "), false);
  });
});

describe("wireCommand", () => {
  test("one command per kind of line", () => {
    const cases = [
      ["robot.straight(200)", ["F", 200]],
      ["robot.straight(-35)  # back", ["F", -35]],
      ["robot.turn(90)", ["T", 90]],
      ["robot.turn(-5)", ["T", -5]],
      ["robot.turn(90, absolute=True)", ["H", 90]],
      ["robot.turn(-170, absolute=True)", ["H", -170]],
      ["robot.arc(radius=150, angle=45)", ["R", 150, 45]],
      ["robot.arc(radius=-150, angle=-45)", ["R", -150, -45]],
      ["right_arm.run_angle(200, -90)", ["A", "C", 200, -90]],
      ["left_arm.run_angle(500, 30)", ["A", "D", 500, 30]],
      ["set_gears(left=[12, 36])", ["GG", "12,36", "-"]],
      ["set_gears(right=[12, 36])", ["GG", "-", "12,36"]],
      ["set_gears(left=[[12, 28], [12, 20]], right=[8, 24])", ["GG", "12,28/12,20", "8,24"]],
      ["set_gears()", ["GG", "-", "-"]],
      ["wait(500)", ["W", 500]],
      ["# a note", null],
      ["", null],
    ];
    for (const [line, wire] of cases) assert.deepEqual(wireCommand(ok(line)), wire, line);
    // what the session writes is the words joined with spaces
    assert.equal(wireCommand(ok("set_gears(left=[12, 36])")).join(" "), "GG 12,36 -");
  });
});

describe("mergeLines", () => {
  test("straights add up; a straight driven back again cancels to nothing", () => {
    assert.equal(mergeLines("robot.straight(200)", "robot.straight(20)"), "robot.straight(220)");
    assert.equal(mergeLines("robot.straight(200)", "robot.straight(-50)"), "robot.straight(150)");
    assert.equal(mergeLines("robot.straight(200)", "robot.straight(-200)"), "");
    assert.equal(mergeLines("robot.straight(200)  # past the bridge", "robot.straight(20)"), "robot.straight(220)  # past the bridge");
  });

  test("an absolute turn after an absolute turn replaces it", () => {
    assert.equal(mergeLines("robot.turn(90, absolute=True)", "robot.turn(95, absolute=True)"), "robot.turn(95, absolute=True)");
    assert.equal(mergeLines("robot.turn(90, absolute=True)  # face it", "robot.turn(0, absolute=True)"), "robot.turn(0, absolute=True)  # face it");
  });

  test("relative turns don't merge, nor a relative with an absolute", () => {
    assert.equal(mergeLines("robot.turn(90)", "robot.turn(5)"), undefined);
    assert.equal(mergeLines("robot.turn(90)", "robot.turn(5, absolute=True)"), undefined);
    assert.equal(mergeLines("robot.turn(90, absolute=True)", "robot.turn(5)"), undefined);
  });

  test("the same motor at the same speed adds up; anything else doesn't", () => {
    assert.equal(mergeLines("right_arm.run_angle(200, 90)", "right_arm.run_angle(200, 15)"), "right_arm.run_angle(200, 105)");
    assert.equal(
      mergeLines("left_arm.run_angle(200, 90)  # motor degrees", "left_arm.run_angle(200, -15)  # motor degrees"),
      "left_arm.run_angle(200, 75)  # motor degrees",
    );
    assert.equal(mergeLines("left_arm.run_angle(200, 15)", "left_arm.run_angle(200, -15)"), "");
    assert.equal(mergeLines("left_arm.run_angle(200, 15)", "right_arm.run_angle(200, 15)"), undefined, "different motors");
    assert.equal(mergeLines("left_arm.run_angle(200, 15)", "left_arm.run_angle(500, 15)"), undefined, "different speeds");
  });

  test("different kinds of line don't merge", () => {
    const lines = [
      "robot.straight(200)", "robot.turn(90)", "robot.turn(90, absolute=True)", "robot.arc(radius=150, angle=45)",
      "right_arm.run_angle(200, 90)", "set_gears(left=[12, 36])", "wait(500)", "# a note", "",
    ];
    for (const a of lines) {
      for (const b of lines) {
        if (a === b) continue;
        assert.equal(mergeLines(a, b), undefined, `${a} + ${b}`);
      }
    }
    for (const same of ["robot.arc(radius=150, angle=45)", "wait(500)", "set_gears(left=[12, 36])", "# a note", ""]) {
      assert.equal(mergeLines(same, same), undefined, same);
    }
    assert.equal(mergeLines("robot.fly(5)", "robot.straight(5)"), undefined, "a line that doesn't parse");
  });
});

// ---------------------------------------------------------------- the copy outputs still compile

// One of every kind of line parseLine accepts, written the ways a team might type them.
const ACCEPTED = [
  "robot.straight(200)",
  "robot.straight(-35)  # back up",
  "robot.straight(distance=10);",
  "robot.straight(+20)",
  "robot.turn(90)",
  "robot.turn(-45, absolute=True)  # face the wall",
  "robot.turn(angle=10, absolute=False)",
  "robot.arc(radius=150, angle=45)",
  "robot.arc(-150, -45)",
  "robot.arc(150, angle=45)",
  "left_arm.run_angle(200, 90)",
  "right_arm.run_angle(speed=500, rotation_angle=-180)  # down",
  "set_gears(left=[12, 36])",
  "set_gears(right=[[12,28],[12,20]], left=None)",
  "set_gears()",
  "wait(500)",
  "wait(time=0)  # don't wait",
  "# a note with 'quotes' and \"more\"",
  "#",
  "",
];

// name is the file name mpy-cross is given (keep it a plain file name: it is a command
// line argument); label says which case it was.
async function compiles(source, name, label = name) {
  try {
    await compileFile(source, name);
  } catch (e) {
    const numbered = source.split("\n").map((l, i) => `${String(i + 1).padStart(3)} ${l}`).join("\n");
    assert.fail(`${label} didn't compile: ${e.message}\n${numbered}`);
  }
}

describe("changing a number", () => {
  // the text between start and end is the number, so a screen can put a box exactly there
  const spans = (text, names) => lineNumbers(text, names).map(({ start, end, value, unit }) => [text.slice(start, end), value, unit]);

  test("lineNumbers: the numbers a kid may change, where they are, and their unit", () => {
    assert.deepEqual(spans("robot.straight(200)"), [["200", 200, "mm"]]);
    assert.deepEqual(spans("robot.straight(-35)  # 12 at the wall"), [["-35", -35, "mm"]], "not the number in the note");
    assert.deepEqual(spans("robot.turn(90, absolute=True)"), [["90", 90, "deg"]]);
    assert.deepEqual(spans("robot.arc(radius=150, angle=-45)"), [["150", 150, "mm"], ["-45", -45, "deg"]]);
    assert.deepEqual(spans("left_arm.run_angle(200, 90)  # motor degrees"), [["200", 200, "speed"], ["90", 90, "deg"]]);
    assert.deepEqual(spans("wait(500)"), [["500", 500, "ms"]]);
    assert.deepEqual(spans("bot.right_arm.run_angle(300, -15)", TEAM), [["300", 300, "speed"], ["-15", -15, "deg"]]);
    assert.deepEqual(spans("rover.straight(42)", OTHER), [["42", 42, "mm"]]);
    for (const none of ["set_gears(left=[12, 36])", "# spot 1", "", "robot.fly(5)"]) assert.deepEqual(lineNumbers(none), [], none);
  });

  test("setLineNumber: a typed value or a number, written back the standard way with its note", () => {
    assert.deepEqual(setLineNumber("robot.straight(200)", 0, "250"), { ok: true, line: "robot.straight(250)" });
    assert.deepEqual(setLineNumber("robot.straight(200)", 0, -40), { ok: true, line: "robot.straight(-40)" });
    assert.deepEqual(setLineNumber("robot.straight(200)  # keep", 0, " 10 "), { ok: true, line: "robot.straight(10)  # keep" });
    assert.deepEqual(setLineNumber("robot.turn(90, absolute=True)", 0, "-170"), { ok: true, line: "robot.turn(-170, absolute=True)" });
    assert.deepEqual(setLineNumber("robot.arc(radius=150, angle=45)", 1, "-90"), { ok: true, line: "robot.arc(radius=150, angle=-90)" });
    assert.deepEqual(setLineNumber("left_arm.run_angle(200, 90)", 0, "500"), { ok: true, line: "left_arm.run_angle(500, 90)" });
    assert.deepEqual(setLineNumber("wait(500)", 0, "0"), { ok: true, line: "wait(0)" });
    assert.deepEqual(setLineNumber("bot.robot.straight(200)", 0, "5", TEAM), { ok: true, line: "bot.robot.straight(5)" });
  });

  test("setLineNumber refuses in plain words: decimals, words, too big, a 0 radius, a speed of 0, a number that isn't there", () => {
    const refused = (args, pattern) => {
      const r = setLineNumber(...args);
      assert.equal(r.ok, false, JSON.stringify(args));
      assert.match(r.error, pattern, JSON.stringify(args));
    };
    refused(["robot.straight(200)", 0, "33.5"], /whole number.*33/);
    refused(["robot.straight(200)", 0, "abc"], /isn't a number/);
    refused(["robot.straight(200)", 0, "1e3"], /isn't a number/);
    refused(["robot.straight(200)", 0, "99999"], /the most is 5000/);
    refused(["robot.turn(90)", 0, "4000"], /the most is 3600/);
    refused(["robot.arc(radius=150, angle=45)", 0, "0"], /radius can't be 0/);
    refused(["left_arm.run_angle(200, 90)", 0, "0"], /more than 0/);
    refused(["wait(500)", 0, "-1"], /less than 0/);
    refused(["robot.straight(200)", 1, "5"], /can't be changed/);
    refused(["set_gears(left=[12, 36])", 0, "5"], /can't be changed/);
    refused(["# a note", 0, "5"], /can't be changed/);
  });
});

describe("movesFromLines (the arcs are made from the step code)", () => {
  test("straights, turns and motor moves with the pose after each; # spot notes are the must-hit spots", () => {
    const { moves, end } = movesFromLines([
      "robot.straight(200)",
      "# spot 1: bridge",
      "robot.turn(90, absolute=True)",
      "set_gears(left=[12, 36])  # left: lift arm",
      "left_arm.run_angle(200, 90)",
      "# just a note",
      "robot.straight(100)",
    ]);
    assert.deepEqual(moves[0], ["F", 200, [200, 0, 0]]);
    assert.deepEqual(moves[1], ["P", [200, 0, 0], "bridge"]);
    assert.deepEqual(moves[2], ["T", 90, 0]);
    assert.deepEqual(moves[3], ["M", "D", 90, [200, 0, 90], 200, { C: null, D: { name: "lift arm", gears: [12, 36] } }]);
    assert.deepEqual(moves[4], ["#", "just a note"]);
    assert.equal(moves[5][0], "F");
    assert.ok(Math.abs(end[0] - 200) < 1e-9 && Math.abs(end[1] - 100) < 1e-9 && end[2] === 90, String(end));
    assert.deepEqual(movesFromLines([]), { moves: [], end: [0, 0, 0] });
  });

  test("step code read back as moves writes the same step code (149 fixture paths)", () => {
    const turn = (l) => l.includes(".turn(");
    let checked = 0;
    for (const c of CG.cases) {
      // two absolute turns in a row come back as one: stepsCode() merges them, as it should
      if (c.steps.some((l, i) => i && turn(l) && turn(c.steps[i - 1]))) continue;
      assert.deepEqual(stepsCode(movesFromLines(c.steps).moves), c.steps, c.name);
      checked++;
    }
    assert.ok(checked > 140, String(checked));
  });
});

describe("every accepted line still compiles in the copy outputs", () => {
  for (const line of ACCEPTED) assert.ok(parseLine(line).ok, `${line} is accepted`);
  const rendered = ACCEPTED.map((line) => renderLine(parseLine(line).stmt));
  const configs = {
    default: defaults(),
    "no attachments": { ...defaults(), attachments: { left: null, right: null } },
  };

  for (const [cfgName, cfg] of Object.entries(configs)) {
    test(`complete program, as typed and as stored: ${cfgName}`, async () => {
      await compiles(completeProgram(cfg, ACCEPTED), "main.py");
      await compiles(completeProgram(cfg, rendered), "main.py");
      for (const line of ACCEPTED) await compiles(completeProgram(cfg, [line]), "main.py", `main.py with ${line}`);
    });

    test(`starter kit, every file: ${cfgName}`, async () => {
      const starter = ACCEPTED.map((line) => renderLine(parseLine(line).stmt, STARTER_NAMES));
      const kit = starterKit(cfg, starter);
      for (const [file, src] of Object.entries(kit)) await compiles(src, file);
      for (const line of starter) {
        await compiles(starterKit(cfg, [line])["run_A.py"], "run_A.py", `run_A.py with ${line}`);
      }
    });
  }

  test("a line using wait() imports it in run_A.py, and nowhere else is needed", async () => {
    const kit = starterKit(defaults(), ["robot.straight(100)", "wait(500)", "robot.turn(90)"]);
    assert.ok(kit["run_A.py"].includes("from pybricks.tools import wait\n"));
    await compiles(kit["run_A.py"], "run_A.py");
    const indented = starterKit(defaults(), ["wait(500)  # settle"]);
    assert.ok(indented["run_A.py"].includes("from pybricks.tools import wait"));
    const none = starterKit(defaults(), ["robot.straight(100)", "# wait(500) here?"]);
    assert.ok(!none["run_A.py"].includes("import wait"), "a note that mentions wait() doesn't import it");
    // the complete program imports wait for the gyro anyway
    assert.ok(completeProgram(defaults(), ["wait(500)"]).includes("from pybricks.tools import wait"));
  });

  test("the team's names: the moves text is the lines as typed", () => {
    const lines = ACCEPTED.map((line) => renderLine(parseLine(line).stmt, TEAM));
    for (const line of lines) assert.ok(parseLine(line, TEAM).ok, line);
    assert.equal(movesText(lines), lines.join("\n") + "\n");
  });
});

// ---------------------------------------------------------------- a line in motion (round 6)

test("moveTime: speeds up, cruises, slows down; a short move never reaches full speed", () => {
  const speed = { mm: 350, deg: 350 };
  const ms = (stmt) => Math.round(moveTime(stmt, speed));
  assert.equal(ms({ op: "straight", mm: 175 }), 1000); // exactly reaches full speed: two half-second ramps
  assert.equal(ms({ op: "straight", mm: -175 }), 1000);
  assert.equal(ms({ op: "straight", mm: 700 }), 2500);
  assert.equal(ms({ op: "straight", mm: 7 }), 200);
  assert.equal(ms({ op: "turn", deg: 90, absolute: false }), 717);
  assert.equal(ms({ op: "turn", deg: 350, absolute: true, swing: 10 }), 239, "an absolute turn takes as long as the way it really swings");
  assert.equal(ms({ op: "arc", radius: 694, angle: 99 }), 3926);
  assert.equal(ms({ op: "motor", port: "C", speed: 200, deg: -90 }), 450);
  assert.equal(ms({ op: "wait", ms: 500 }), 500);
  assert.equal(ms({ op: "gears", left: null, right: null }), 0);
  assert.equal(ms({ op: "note", text: "x" }), 0);
});

test("lineMotion: the robot follows the line's own shape, and ends where the line ends", () => {
  const speed = { mm: 350, deg: 350 };
  const lines = ["robot.straight(200)", "robot.turn(90, absolute=True)", "robot.arc(radius=694, angle=99)", "robot.turn(-170, absolute=True)", "# a note", "left_arm.run_angle(200, 90)"];
  const near = (a, b, what) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 0.01, `${what}: ${a} vs ${b}`));
  const ends = simulate(lines).lineEnds;
  for (let i = 0; i < lines.length; i++) {
    const m = lineMotion(lines, i, speed);
    near(m.at(0), i ? ends[i - 1] : [0, 0, 0], `line ${i} starts where the last one ended`);
    near(m.from, m.at(0), "from");
    near(m.to, ends[i], "to");
    near(m.at(5).slice(0, 2), ends[i].slice(0, 2), "past the end it stays at the end");
    near(m.at(-1), m.from, "before the start it stays at the start");
  }
  // a straight: half way along it
  near(lineMotion(lines, 0, speed).at(0.5), [100, 0, 0], "half a straight");
  // a turn on the spot: the place stays, the heading swings
  near(lineMotion(lines, 1, speed).at(0.5), [200, 0, 45], "half a turn");
  // an arc: every point on the way is on the circle (radius 694, center to the robot's right), not on the chord
  const arc = lineMotion(lines, 2, speed);
  const center = [200 - 694, 0];
  for (const f of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    const [x, y, h] = arc.at(f);
    assert.ok(Math.abs(Math.hypot(x - center[0], y - center[1]) - 694) < 2, `at ${f} the robot is on the arc`);
    assert.ok(Math.abs(h - (90 + 99 * f)) < 0.01, "and faces along it");
  }
  const mid = arc.at(0.5);
  assert.ok(Math.hypot(mid[0] - arc.from[0], mid[1] - arc.from[1]) > 300 && Math.hypot(mid[0] - arc.to[0], mid[1] - arc.to[1]) > 300, "the midpoint is at neither end");
  assert.equal(Math.round(arc.ms), 3926);
  // an absolute turn goes the short way: from 189 to -170 is 1 degree, not 359 back
  const short = lineMotion(lines, 3, speed);
  near([short.at(0.5)[2]], [189.5], "the short way round");
  assert.ok(short.ms < 100);
  // a note and a motor line leave the robot where it is
  near(lineMotion(lines, 4, speed).at(0.5), ends[3], "a note");
  assert.equal(lineMotion(lines, 4, speed).ms, 0);
  assert.equal(Math.round(lineMotion(lines, 5, speed).ms), 450);
  assert.equal(lineMotion(lines, 9, speed), null);
  assert.equal(nearestHeading(-170, 189), 190);
  assert.equal(nearestHeading(350, 0), -10);
});
