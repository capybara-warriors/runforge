// End-to-end: the whole web app in a real Chromium, against the pretend hub (?fake=fast).
// No test framework: plain asserts, a line per check, exit code 1 on the first failure.
//
//   python3 -m http.server -d web 8000     (in another terminal)
//   node tests/web/e2e/run.mjs
//
// BASE_URL      where the app is served (default http://localhost:8000/)
// PLAYWRIGHT_WS_ENDPOINT   connect to a running browser instead of launching one
// SHOTS_DIR     where the screenshots go (default: a runforge-shots folder in the temp dir)
//
// Needs playwright-core (or playwright) where Node can find it, e.g. NODE_PATH.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require("playwright-core");
} catch {
  playwright = require("playwright");
}

const BASE = (process.env.BASE_URL || "http://localhost:8000/").replace(/\/?$/, "/");
const SHOTS = process.env.SHOTS_DIR || join(tmpdir(), "runforge-shots");
const SIZES = [
  [1366, 768],
  [1024, 640],
];
mkdirSync(SHOTS, { recursive: true });

let step = 0;
function ok(what) {
  step += 1;
  console.log(`ok ${step} - ${what}`);
}

const browser = process.env.PLAYWRIGHT_WS_ENDPOINT
  ? await playwright.chromium.connect(process.env.PLAYWRIGHT_WS_ENDPOINT)
  : await playwright.chromium.launch();

let page;
const pageErrors = [];

// Every screenshot at both sizes (the app is dark only).
async function shot(name) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(450); // let the map settle and the robot glide
    await page.screenshot({ path: join(SHOTS, `${name}-${w}x${h}.png`) });
  }
  await page.setViewportSize({ width: SIZES[0][0], height: SIZES[0][1] });
}

const state = (expr) => page.evaluate(`(() => { const s = window.__runforge.session; return ${expr}; })()`);

// Everything a failed wait needs to explain itself: the session, the breakpoints, the
// hub's errors and where the keyboard focus is.
const DUMP = `(() => {
  const r = window.__runforge;
  if (!r) return "the app isn't loaded";
  const s = r.session;
  const a = document.activeElement;
  return JSON.stringify({
    phase: s.state.phase, callout: s.state.callout, message: s.state.message, debug: s.state.debug,
    breaks: s.breaks("steps"), code: s.code("steps"), jog: { busy: s.state.jog.busy, waiting: s.state.jog.waiting },
    hubRunning: r.hub.running, errors: s.state.errors,
    activeElement: a ? a.tagName + (a.className ? "." + String(a.className).trim().replace(/\\s+/g, ".") : "") + (a.dataset && a.dataset.action ? "[" + a.dataset.action + "]" : "") : null,
  }, null, 1);
})()`;

async function until(expr, timeout = 15000) {
  try {
    await page.waitForFunction(`(() => { const s = window.__runforge && window.__runforge.session; return Boolean(s) && (${expr}); })()`, null, { timeout });
  } catch (e) {
    let dump = "";
    try {
      dump = await page.evaluate(DUMP);
    } catch {
      dump = "(no state: the page is gone)";
    }
    throw new Error(`timed out after ${timeout} ms waiting for: ${expr}\nstate: ${dump}`);
  }
}
// The arrow keys' moves have all landed and been written into the code.
const idle = () => until("s.state.phase === 'paused' && !s.state.jog.busy && s.state.jog.waiting === 0");
// The screen redraws on the next animation frame after the session changes: wait for it.
const bannerSays = (word, timeout = 15000) => page.waitForSelector(`#banner[data-callout="${word}"]`, { timeout });
const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("runforge.setup.v1") || "null"));
const savedProgram = () => page.evaluate(() => localStorage.getItem("runforge.program.v1"));

// What a kid watching the pretend robot would answer to "What moved?".
function answerFor(text) {
  const m = /(LEFT|RIGHT) (wheel rolled (FORWARD|BACKWARD)|attachment arm moved)/.exec(text);
  if (!m) return "nothing";
  if (m[2].startsWith("attachment")) return `attachment-${m[1].toLowerCase()}`;
  return `${m[1].toLowerCase()}-${m[3] === "FORWARD" ? "forward" : "backward"}`;
}

try {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  // Count the song previews' sound: a wrapped AudioContext notes every oscillator made
  // and every one let go of (a preview stopped by hand or by the dialog closing).
  await context.addInitScript(() => {
    const Real = window.AudioContext;
    if (!Real) return;
    const log = (window.__audio = { contexts: 0, oscillators: 0, released: 0 });
    window.AudioContext = class extends Real {
      constructor(...args) {
        super(...args);
        log.contexts += 1;
      }
      createOscillator() {
        const osc = super.createOscillator();
        log.oscillators += 1;
        const disconnect = osc.disconnect.bind(osc);
        osc.disconnect = (...args) => ((log.released += 1), disconnect(...args));
        return osc;
      }
    };
  });
  page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("console", (m) => m.type() === "error" && pageErrors.push(m.text()));

  // ------------------------------------------------------------ onboarding
  await page.goto(BASE + "?fake=fast");
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE + "?fake=fast");
  assert.deepEqual(await page.$$eval("link[rel=stylesheet]", (ls) => ls.map((l) => l.getAttribute("href"))), ["css/faceplate.css"]);
  ok("one stylesheet, faceplate.css");
  await page.waitForSelector("#onboarding:not([hidden]) [data-action=ob-connect]");
  assert.match(await page.textContent("#onboarding"), /Try it without a robot/);
  assert.match(await page.textContent("#onboarding"), /Load a setup file/);
  assert.ok(await page.isVisible("#onboarding .badge"), "the pretend robot badge shows");
  {
    const big = await page.evaluate(() => ({
      button: document.querySelector("[data-action=ob-connect]").getBoundingClientRect().height,
      logo: document.querySelector(".hero-logo").getBoundingClientRect().width,
      name: parseFloat(getComputedStyle(document.querySelector(".wordmark.big")).fontSize),
    }));
    assert.ok(big.button >= 52 && big.logo >= 120 && big.name >= 44, `the welcome is big: button ${big.button}px, logo ${big.logo}px, name ${big.name}px`);
  }
  ok("first run shows the welcome, big, with Connect, Try it without a robot and Load a setup file");
  await shot("01-welcome");

  await page.click("[data-action=ob-connect]");
  await page.click("[data-action=ob-do-connect]");
  await page.waitForSelector("[data-field=robot-name]");
  assert.equal(await page.inputValue("[data-field=robot-name]"), "pretend hub", "the name starts as the hub's Bluetooth name");
  await page.fill("[data-field=robot-name]", "Test Robot");
  await page.fill("[data-field=team]", "Test Team");
  await page.click("[data-action=ob-name-next]");
  ok("right after connecting: the robot's name (from the hub's name) and the team");
  await page.click("[data-action=ob-start-motors]");
  let questions = 0;
  for (;;) {
    const next = await page.waitForSelector(".answer:not([disabled]), [data-action=ob-check-drive], [data-action=ob-retry-motors]", { timeout: 20000 });
    const what = (await next.getAttribute("data-action")) || "answer";
    if (what !== "answer") {
      assert.equal(what, "ob-check-drive", "both wheels were found");
      break;
    }
    const said = await page.textContent(".sim-bubble");
    assert.match(said, /pretend robot says/i);
    if (questions === 0) {
      assert.match(await page.textContent(".ob-card h1"), /I just wiggled one motor\. What moved\?/);
      await shot("02-wiggle-question");
    }
    await page.click(`.answer[data-answer="${answerFor(said)}"]`);
    questions += 1;
  }
  assert.equal(questions, 4, "the four motors of the pretend robot were asked about");
  ok(`answered ${questions} wiggle questions from the pretend robot's words`);

  await page.click("[data-action=ob-check-drive]");
  await page.click("[data-action=ob-check-yes]");
  ok("check drive: it drove straight forward");

  await page.click("[data-units=mm]"); // an en-US browser starts in inches; this run measures in mm
  await page.click("[data-action=ob-drive-500]");
  await page.waitForSelector("[data-field=real-mm]");
  const went = Number(/really went (\d+) mm/.exec(await page.textContent(".sim-bubble"))[1]);
  assert.equal(went, 492);
  await page.fill("[data-field=real-mm]", String(went));
  await shot("03-calibrate-wheel");
  await page.click("[data-action=ob-use-mm]");
  assert.equal(await page.textContent("[data-value=wheel]"), "55.1 mm");
  ok("wheel calibrated: 500 mm asked, 492 mm driven, 56 -> 55.1 mm");
  await shot("04-calibrated-wheel");
  await page.click("[data-action=ob-next]");

  await page.click("[data-action=ob-spin]");
  await page.waitForSelector("[data-count]"); // never measured: "did it do all 4 turns?" first
  const turned = Number(/really turned (\d+)/.exec(await page.textContent(".sim-bubble"))[1]);
  assert.ok(turned > 1400 && turned < 1480 && turned !== 1440, `turned ${turned}`); // off a little: something to correct
  await page.click("[data-count=about]");
  await page.waitForSelector("[data-field=facing]");
  // show the dial which way it faces: that many degrees short of (or past) where it started
  await page.selectOption("[data-field=facing-way]", turned < 1440 ? "short" : "past");
  await page.fill("[data-field=facing-deg]", String(Math.abs(turned - 1440)));
  await shot("05-calibrate-turn");
  await page.click("[data-action=ob-use-deg]");
  const axle = Math.round(((112 * 1440) / turned) * 10) / 10;
  assert.equal(await page.textContent("[data-value=axle]"), `${axle} mm`);
  ok(`axle calibrated: 1440° asked, ${turned}° turned, 112 -> ${axle} mm`);
  await page.click("[data-action=ob-next]");

  await page.waitForSelector("[data-action=ob-attachments-next]");
  await page.click("[data-action=ob-skip]");
  await page.waitForSelector(".summary-list");
  await page.click("[data-action=ob-finish]");
  await page.waitForSelector("#onboarding", { state: "hidden" });
  const setup = await saved();
  assert.deepEqual(setup.drive.left, { port: "A", direction: "counterclockwise" });
  assert.deepEqual(setup.drive.right, { port: "B", direction: "clockwise" });
  assert.deepEqual(setup.attachments.left, { port: "D", direction: "clockwise" });
  assert.deepEqual(setup.attachments.right, { port: "C", direction: "clockwise" });
  assert.equal(setup.drive.wheelDiameter, 55.1);
  assert.equal(setup.drive.axleTrack, axle);
  assert.equal(setup.team, "Test Team");
  assert.equal(setup.robotName, "Test Robot");
  assert.equal(setup.hubName, "pretend hub");
  assert.equal(await page.getAttribute("#brand", "data-team"), "Test Team");
  assert.equal(await page.textContent("#brand [data-value=robot-name]"), "Test Robot");
  ok("the saved setup has the pretend robot's ports, directions and the calibrated sizes");

  // The setup above measured in mm; the drive screen is checked in inches (the US default).
  await page.click("[data-action=settings]");
  await page.waitForSelector("dialog.settings[open]");
  await page.click("[data-units-choice=in]");
  await page.click("[data-action=settings-close]");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  assert.equal((await saved()).units, "in");

  // ------------------------------------------------------------ connected: paused at the start
  const dbg = () => state("s.state.debug && { status: s.state.debug.status, cursor: s.state.debug.cursor }");
  const pausedAt = (cursor) => until(`s.state.debug && s.state.debug.status === 'paused' && s.state.debug.cursor === ${cursor} && s.state.phase === 'paused'`, 30000);
  const atStart = () => until("s.state.debug === null && s.state.phase === 'ready'");
  const codeIs = (lines) => until(`JSON.stringify(s.code('steps')) === ${JSON.stringify(JSON.stringify(lines))}`, 10000);
  const codeShown = () => page.$$eval(".cl[data-line]:not(.end) .src", (els) => els.map((e) => e.textContent));
  const shownIs = (lines) => page.waitForFunction((want) => [...document.querySelectorAll(".cl[data-line]:not(.end) .src")].map((e) => e.textContent).join("\n") === want, lines.join("\n"), { timeout: 10000 });
  const readoutSays = (re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector("#readout").textContent), re.source, { timeout: 10000 });
  // The readout and the scale bar are in inches by default in a US English browser.
  const AT_START = /^0 in forward · 0 in sideways · facing straight ahead$/;
  // The banner and the code panel must name the same line.
  async function sameLineNumber() {
    await page.waitForFunction(() => {
      const m = /line (\d+)/.exec(document.querySelector(".banner-message").textContent);
      const cursor = document.querySelector(".cl.cursor:not(.end) .ln");
      return m && cursor && m[1] === cursor.textContent;
    }, null, { timeout: 10000 });
    return Number(await page.textContent(".cl.cursor .ln"));
  }

  await pausedAt(0);
  await bannerSays("DRIVE");
  assert.equal(await page.textContent(".banner-word"), "DRIVE");
  assert.equal(await state("s.code('steps').length"), 0);
  assert.ok(await page.isVisible(".cl.end.cursor"), "the end row is where the moves will go");
  assert.match(await page.textContent(".code-empty"), /Drive with the arrow keys/);
  assert.equal(await page.$(".dpad, .pad-btn, .chip, #attempts, [data-action=add-line], [data-action=clear-all]"), null, "no D-pad, no attempts, no + line");
  assert.match(await page.textContent("#key-hints"), /drive/);
  assert.ok(await page.isHidden("[data-action=stop]"), "no Stop: nothing can move under a run");
  assert.ok(await page.isHidden("[data-action=finish]"), "no Finish: the robot is on the launch spot");
  ok("connected: paused at the start of an empty program, banner DRIVE, the end row waits for moves");
  await shot("06-connected-empty");

  // ------------------------------------------------------------ driving writes the code
  assert.equal(await state("s.state.stepIndex"), 1, "25 mm · 10° to begin with");
  assert.equal(await page.$$eval(".step:not([hidden])", (els) => els.length), 4, "four drive steps");
  await page.keyboard.press("1"); // 10 mm · 5°
  await page.waitForSelector("[data-step='0'][aria-pressed=true]");
  await page.keyboard.press("ArrowUp");
  await idle();
  assert.equal(await state("s.code('steps').length"), 1, "the first press drives at once and writes a line");
  await page.keyboard.press("ArrowUp");
  await idle();
  await page.keyboard.press("]"); // 10 mm · 5° -> 25 mm · 10°
  assert.equal(await state("s.state.stepIndex"), 1);
  await page.waitForSelector("[data-step='1'][aria-pressed=true]");
  await page.keyboard.press("["); // back to 10 mm · 5°
  await page.waitForSelector("[data-step='0'][aria-pressed=true]");
  await page.keyboard.press("ArrowRight"); // turn 5°
  await idle();
  await page.click("[data-step='2']"); // 50 mm · 15°
  assert.equal(await state("s.state.stepIndex"), 2);
  await page.keyboard.press("ArrowUp");
  await idle();
  await page.keyboard.press("ArrowLeft"); // turn -15°
  await idle();
  const drivenFull = ["robot.straight(20)", "robot.turn(5, absolute=True)", "robot.straight(50)", "robot.turn(-10, absolute=True)"];
  await codeIs(drivenFull);
  await shownIs(drivenFull);
  assert.ok(await page.$(".cl .tok-method"), "the code is highlighted");
  assert.ok(await page.$(".cl .num-tok"), "its numbers are tokens to click");
  assert.ok(await page.isVisible(".cl.end.cursor"));
  await readoutSays(/^[\d.]+ in forward · [\d.]+ in (left|right) · facing 10° left$/);
  assert.equal(await page.textContent(".map-scale span"), "4 in", "the map's scale bar is in inches too");
  assert.equal((await page.textContent("[data-step='0']")).trim(), "10 mm5°", "the move sizes say mm (what the code says), no inches, in inches too");
  assert.equal(await page.textContent(".strip-label"), "Move size");
  assert.equal(await page.$(".controls kbd:not(.keys-switch kbd)"), null, "no [ ] legend in the strip");
  {
    const strip = await page.evaluate(() => {
      const row = document.querySelector(".strip-row").getBoundingClientRect();
      const sizes = [...document.querySelectorAll(".step:not([hidden])")].map((b) => getComputedStyle(b, "::after").backgroundColor);
      const sw = document.querySelector(".keys-switch").getBoundingClientRect();
      return { sizes, oneRow: sw.top >= row.top - 1 && sw.bottom <= row.bottom + 1 };
    });
    assert.equal(new Set(strip.sizes).size, 4, `four sizes, four different colors (${strip.sizes.join(" ")})`);
    assert.ok(strip.oneRow, "Drive | Motor is on the same row as the sizes");
  }
  assert.notEqual(await page.getAttribute(".map-code", "points"), "0.0,-0.0", "the code's path is on the map");
  // plotting: the one button is Finish (Enter); no Step, no Stop, no Run
  assert.deepEqual(await page.$$eval(".code-toolbar .tool:not([hidden])", (els) => els.map((e) => e.dataset.action)), ["finish"]);
  assert.ok(await page.$("[data-action=finish].primary"), "Finish is the primary button");
  assert.equal(await page.textContent("[data-action=finish] kbd"), "Enter");
  ok("the arrow keys drive and every move is written as code at once; [ ] and the Move size buttons (mm, four colors, one row with Drive | Motor) change the size; plotting shows only Finish");
  await shot("07-driving");

  await page.keyboard.press("u");
  await idle();
  const driven = drivenFull.slice(0, 3);
  await codeIs(driven);
  ok("undo (u) takes the last move back out of the code");

  await page.keyboard.press("#");
  await page.waitForSelector("dialog[open] input");
  await page.keyboard.type("at the bridge");
  await page.keyboard.press("Enter");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  driven.push("# at the bridge");
  await codeIs(driven);
  await shownIs(driven);
  ok("a note (#) goes into the code where the robot is");

  // ------------------------------------------------------------ Finish, carry back, Run
  const writesBefore = await page.evaluate(() => window.__runforge.hub._writes?.length ?? null);
  await page.keyboard.press("Enter"); // Finish
  await atStart();
  await bannerSays("CARRY BACK");
  assert.equal(await page.textContent(".banner-message"), "Carry the robot back to the launch spot. Then press Enter to run it, or Space to go one line at a time.");
  assert.equal(await state("s.stage()"), "released");
  assert.equal(await page.evaluate(() => window.__runforge.hub.running), false, "the hub program ended: the motors let go");
  assert.deepEqual(await page.$$eval(".code-toolbar .tool:not([hidden])", (els) => els.map((e) => e.dataset.action)), ["run", "step"]);
  assert.ok(await page.$("[data-action=run].primary"));
  assert.ok(await page.isVisible(".cl[data-line='0'].cursor"), "the cursor is on line 1");
  await page.waitForTimeout(300);
  assert.equal(await state("s.stage()"), "released", "nothing moves until Run or Step");
  void writesBefore;
  ok("Enter at the end is Finish: the robot lets go, CARRY BACK, cursor on line 1, Run and Step only");
  await shot("08a-released");

  // Slow the pretend robot down for this run, so the screenshots catch it driving.
  await page.evaluate(() => (window.__runforge.hub._scale = 10));
  await page.keyboard.press("Enter");
  await page.waitForSelector(".cl.current", { timeout: 30000 });
  await bannerSays("DRIVING");
  assert.ok(await page.isEnabled("[data-action=stop]"));
  assert.ok(await page.$("[data-action=stop].armed"), "Stop is live while the robot moves");
  assert.equal((await page.textContent("#key-hints")).trim(), "", "running: no key hints (x and Space are on Stop and Step)");
  assert.equal(await page.textContent("[data-action=stop] kbd"), "x");
  await shot("08-test-run");
  await page.evaluate(() => (window.__runforge.hub._scale = 0.05));
  await until("s.state.callout === 'DONE' && s.state.debug && s.state.debug.status === 'finished'", 60000);
  await bannerSays("DONE");
  assert.equal(await page.textContent(".banner-word"), "DONE");
  assert.ok(await page.isVisible(".cl.end.cursor"), "an end row where new moves will go");
  assert.equal(await page.$$eval(".cl.ran", (els) => els.length), 4);
  ok("Enter after Finish runs from the top to DONE, every line is ticked, the end row shows");
  await shot("09-run-done");

  // the end of a run: the robot is live (the arrows add on); Finish is the one button, never an instant re-run
  const lit = await page.$$eval(".code-panel .tool.primary:not(:disabled):not([hidden])", (els) => els.map((e) => e.dataset.action));
  assert.deepEqual(lit, ["finish"], "exactly one primary button at the end: Finish");
  assert.ok(await page.isHidden("[data-action=run]"), "no Run at the end");
  assert.ok(await page.isHidden("[data-action=step]"), "no Step at the end");
  assert.match(await page.textContent(".banner-message"), /Press Enter to Finish/);
  assert.match(await page.textContent(".cl.end"), /added here/, "the end row says the arrow keys add moves there");
  ok("at the end of a run: Finish (Enter) is the one button; no Run, no Step");

  // ------------------------------------------------------------ copy
  // What the Copy button puts on the clipboard (plain http: the textarea way).
  await page.evaluate(() => {
    const exec = document.execCommand.bind(document);
    document.execCommand = (cmd, ...rest) => {
      if (cmd === "copy") window.__copied = document.querySelector("textarea.offscreen")?.value ?? null;
      return exec(cmd, ...rest);
    };
  });
  // The preview is highlighted, and its text is exactly what is copied: plain text.
  const previewIsHighlighted = async () => {
    assert.ok(await page.$(".code-preview .tok-method"), "the preview is highlighted");
    assert.ok(await page.$(".code-preview .tok-num"), "numbers are highlighted");
    await page.evaluate(() => (window.__copied = undefined));
    await page.click("[data-action=copy-now]");
    await page.waitForFunction(() => typeof window.__copied === "string");
    const [copied, shown] = await page.evaluate(() => [window.__copied, document.querySelector(".code-preview").textContent]);
    assert.equal(copied, shown, "the copied text is the preview's text");
    assert.doesNotMatch(copied, /<span|tok-/, "plain text, no markup");
    await page.evaluate(() => (window.__copied = undefined));
    return copied;
  };
  await page.keyboard.press("c");
  await page.waitForSelector("dialog.copy-dialog[open]");
  assert.equal(await page.textContent("dialog.copy-dialog h2"), "Copy the code");
  let preview = await page.textContent(".code-preview");
  assert.match(preview, /^robot\./);
  assert.match(preview, /robot\.straight\(20\)/);
  await page.click("[data-action=copy-now]");
  await page.waitForFunction(() => document.querySelector(".copy-status").textContent !== "");
  ok(`copy "just the moves": the preview starts with robot. (${(await page.textContent(".copy-status")).trim()})`);
  assert.equal(await previewIsHighlighted(), preview);
  await shot("10-copy-moves");

  await page.click("[data-option=complete]");
  preview = await page.textContent(".code-preview");
  assert.match(preview, /DriveBase\(/);
  assert.match(preview, /robot\.straight\(20\)\nrobot\.turn\(5, absolute=True\)\nrobot\.straight\(50\)/);
  assert.match(await page.textContent(".copy-blurb"), /Pybricks Code/);
  assert.equal(await previewIsHighlighted(), preview);
  ok("copy \"complete program\": DriveBase( and the moves");
  await shot("11-copy-complete");

  await page.click("[data-option=starter]");
  const files = await page.$$eval(".file-tab", (els) => els.map((e) => e.textContent));
  assert.deepEqual(files, ["bot.py", "main.py", "run_A.py"]);
  await page.click("[data-file='run_A.py']");
  assert.match(await page.textContent(".code-preview"), /def run_A\(bot\):/);
  assert.ok(await page.isVisible("[data-action=download-all]"));
  assert.doesNotMatch(await page.textContent("dialog.copy-dialog"), /attempt/i);
  for (const name of ["bot.py", "main.py", "run_A.py"]) {
    await page.click(`[data-file='${name}']`);
    const copied = await previewIsHighlighted();
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("[data-action=download-file]")]);
    assert.equal(file.suggestedFilename(), name);
    const parts = [];
    for await (const chunk of await file.createReadStream()) parts.push(chunk);
    assert.equal(Buffer.concat(parts).toString("utf8"), copied, `${name}: the download is the same plain text`);
  }
  ok("copy \"starter kit\": three files (the run is run_A.py), each with copy and download, and download all three");
  ok("the copy previews are highlighted (moves, complete, each starter file); copied and downloaded text is the same plain text");
  await shot("12-copy-starter");
  await page.keyboard.press("Escape");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  assert.equal(await page.$$eval("[data-action=copy], [data-action=run]", (els) => els.length), 2, "one Copy and one Run on the screen");

  // ------------------------------------------------------------ the song
  const openSongDialog = async () => {
    await page.click("[data-action=menu]");
    await page.click("[data-action=song]");
    await page.waitForSelector("dialog.song-dialog[open]");
  };
  const songSaved = () => page.evaluate(() => JSON.parse(localStorage.getItem("runforge.song.v1") || "null"));
  // Wait for the dialog to be gone, not just shut: until its close event removes it, the
  // focus can still be on its checkbox, and keys typed into a box don't reach the app.
  const closeDialog = async () => {
    await page.keyboard.press("Escape");
    await page.waitForSelector("dialog", { state: "detached" });
  };
  await openSongDialog();
  assert.equal(await page.textContent("dialog.song-dialog h2"), "Song");
  assert.equal(await page.$eval("[data-song-choice]:checked", (el) => el.value), "random");
  assert.equal(await page.isChecked("[data-field=song-in-code]"), false);
  const onRobot = await state("s.state.song.name");
  assert.ok(onRobot, "the Run from the end put a song in the hub program");
  assert.equal(await page.textContent("[data-value=song-now]"), `This time: ${onRobot}`);
  assert.match(await page.textContent("[data-value=song-cost]"), /adds about \d+(\.\d)? seconds to the run/);
  ok(`More > Song: Random is chosen and not in the code; this time it's ${onRobot}, the cost line shows the seconds`);

  await page.click("[data-action=song-preview][data-song=Tetris]");
  assert.equal(await page.evaluate(() => window.__audio.contexts), 1, "an AudioContext on the first press");
  assert.equal(await page.evaluate(() => window.__audio.oscillators), 1);
  await page.waitForSelector("[data-song=Tetris].playing");
  await shot("12a-song-preview");
  await page.click("[data-action=song-preview][data-song=Tetris]");
  await page.waitForSelector("[data-song=Tetris]:not(.playing)");
  assert.equal(await page.evaluate(() => window.__audio.released), 1, "a second press stops it");
  await page.click("[data-action=song-preview][data-song=Tetris]");
  await page.click("[data-action=song-preview][data-song='Ode to Joy']");
  await page.waitForSelector("[data-song=Tetris]:not(.playing)");
  await page.waitForSelector("[data-song='Ode to Joy'].playing");
  assert.deepEqual(await page.evaluate(() => window.__audio), { contexts: 1, oscillators: 3, released: 2 }, "picking another preview stops the first, one AudioContext");

  await page.click("[data-song-choice='Charge!']");
  assert.deepEqual(await songSaved(), { choice: "Charge!", inCode: false });
  assert.ok(await page.isHidden("[data-value=song-now]"));
  await page.click("dialog.song-dialog .switch-row");
  assert.deepEqual(await songSaved(), { choice: "Charge!", inCode: true });
  const charge = await page.evaluate(async () => {
    const m = await import("./js/core/songs.js");
    return m.seconds(m.SONGS["Charge!"]);
  });
  assert.match(await page.textContent("[data-value=song-cost]"), new RegExp(`adds about ${String(charge).replace(".", "\\.")} seconds`));
  await shot("12b-song");
  await page.click("[data-action=song-preview][data-song='Charge!']");
  await page.waitForSelector("[data-song='Charge!'].playing");
  await page.waitForSelector("[data-song='Charge!']:not(.playing)", { timeout: 8000 }); // it ends by itself
  await page.click("[data-action=song-preview][data-song='Hall of the Mountain King']");
  await page.waitForSelector("[data-song='Hall of the Mountain King'].playing");
  await closeDialog();
  const sound = await page.evaluate(() => window.__audio);
  assert.equal(sound.released, sound.oscillators, "closing the dialog stops the preview");
  ok(`previews start and stop (a second press, another song, closing); Charge! with "Put the song in my code" is saved, ${charge} seconds`);

  const copyOutputs = async () => {
    await page.keyboard.press("c");
    await page.waitForSelector("dialog.copy-dialog[open]");
    const out = {};
    for (const option of ["moves", "complete", "starter"]) {
      await page.click(`[data-option=${option}]`);
      if (option === "starter") await page.click("[data-file='run_A.py']");
      out[option] = await page.textContent(".code-preview");
    }
    out.note = (await page.$("[data-value=copy-song]")) ? await page.textContent("[data-value=copy-song]") : null;
    return out;
  };
  let outputs = await copyOutputs();
  for (const option of ["moves", "complete", "starter"]) assert.match(outputs[option], /speaker\.play_notes\(song, tempo=160\)/, option);
  assert.match(outputs.note, /Charge![\s\S]*untick/);
  await shot("12c-copy-song");
  await closeDialog();
  await openSongDialog();
  await page.click("dialog.song-dialog .switch-row");
  await closeDialog();
  outputs = await copyOutputs();
  for (const option of ["moves", "complete", "starter"]) assert.doesNotMatch(outputs[option], /play_notes/, option);
  assert.equal(outputs.note, null);
  await closeDialog();
  ok("the copy outputs have speaker.play_notes( with the box ticked (and say how to leave it out), and not without");

  // ------------------------------------------------------------ Finish resets the map
  await page.keyboard.press("Enter"); // at the end: Finish
  await atStart();
  assert.ok(await page.isHidden("[data-action=finish]"), "Finish is gone once the robot has let go");
  await readoutSays(AT_START);
  assert.equal(await page.$$eval(".cl.ran", (els) => els.length), 0, "no line is ticked");
  assert.ok(await page.isVisible(".cl[data-line='0'].cursor"), "the cursor is on line 1");
  assert.match(await page.textContent(".banner-message"), /launch spot/);
  assert.doesNotMatch(await page.textContent("#key-hints"), /clear|copy|run/, "keys with a button (n, c, Enter) are not in the key hints");
  assert.equal(await page.textContent("[data-action=clear-run] kbd"), "n", "n sits on Clear run");
  ok("Finish (Enter at the end): the map robot is on START facing ahead, no ticks, cursor on line 1, the banner says where the robot goes");
  await shot("13-back-to-start");

  // ------------------------------------------------------------ Step
  await page.keyboard.press(" ");
  await pausedAt(1);
  await bannerSays("PAUSED");
  await page.waitForSelector(".cl[data-line='1'].cursor");
  assert.ok(await page.isVisible(".cl[data-line='0'].ran"));
  await readoutSays(/^0\.8 in forward/);
  assert.match(await page.textContent("[data-action=run]"), /Continue/);
  ok("Step (Space): line 1 runs, the cursor is on line 2, the map robot is 20 mm forward, Run says Continue");
  await page.keyboard.press(" ");
  await pausedAt(2);
  await readoutSays(/facing 5° right/);
  assert.equal(await sameLineNumber(), 3);
  ok("Step again: the cursor moves one line, the robot turns on the map");

  // a nudge at a pause: the banner and the panel name the same line
  await page.keyboard.press("1"); // 10 mm
  await page.keyboard.press("ArrowUp");
  await idle();
  await codeIs(["robot.straight(20)", "robot.turn(5, absolute=True)", "robot.straight(10)", "robot.straight(50)", "# at the bridge"]);
  assert.equal((await dbg()).cursor, 3);
  assert.equal(await sameLineNumber(), 4);
  ok("a nudge at a pause: the new line goes in, and the banner and the panel both say line 4");
  await page.keyboard.press("u");
  await idle();
  await codeIs(driven);
  assert.equal(await sameLineNumber(), 3);

  // Finish from a pause part-way (f, or the Finish button): give up the run
  assert.deepEqual(await page.$$eval(".code-toolbar .tool:not([hidden])", (els) => els.map((e) => e.dataset.action)), ["run", "step", "finish"]);
  assert.equal(await page.textContent("[data-action=finish] kbd"), "f");
  assert.ok(await page.$("[data-action=run].primary"), "Continue is the primary button at a pause");
  await page.keyboard.press("f");
  await atStart();
  ok("paused part-way: Continue (Enter), Step (Space) and Finish (f); f gives up the run");

  // a mouse click must not leave the focus on a button: Enter after clicking Step runs
  await page.click("[data-action=step]");
  assert.ok(await page.evaluate(() => document.activeElement === document.body), "the Step button didn't keep the focus");
  await pausedAt(1);
  await page.keyboard.press("Enter");
  await until("s.state.debug && s.state.debug.status === 'finished'", 60000);
  ok("click Step with the mouse, then Enter: Enter runs on (the click left no focus on the button)");

  // ------------------------------------------------------------ a breakpoint
  await page.keyboard.press("Enter"); // Finish
  await atStart();
  await page.click(".cl[data-line='1'] .gutter");
  assert.ok(await page.evaluate(() => !document.activeElement.closest(".gutter")), "the clicked line number doesn't keep the focus");
  assert.ok(await page.evaluate(() => document.activeElement === document.body));
  assert.deepEqual(await state("s.breaks('steps')"), [1]);
  await page.waitForSelector(".cl[data-line='1'].bp");
  await page.keyboard.press("Enter");
  await pausedAt(1);
  assert.deepEqual(await state("s.breaks('steps')"), [1], "Enter ran the code, it didn't press the line number again");
  ok("a breakpoint (click the line number) stops Run before its line; the click leaves no focus behind");
  await shot("18-paused-at-breakpoint");

  // intercept: at the pause, two arrow presses change the line before
  await page.keyboard.press("ArrowUp");
  await codeIs(["robot.straight(30)", "robot.turn(5, absolute=True)", "robot.straight(50)", "# at the bridge"]);
  await page.keyboard.press("ArrowUp");
  await codeIs(["robot.straight(40)", "robot.turn(5, absolute=True)", "robot.straight(50)", "# at the bridge"]);
  await idle();
  await page.waitForFunction(() => document.querySelector(".cl[data-line='0'] .src").textContent === "robot.straight(40)");
  assert.ok(await page.isVisible(".cl[data-line='0'].added"), "the changed line is marked");
  assert.equal((await dbg()).cursor, 1);
  assert.equal(await sameLineNumber(), 2);
  ok("intercept: paused after straight(20), two 10 mm presses make it straight(40); banner and panel say line 2");
  await shot("19-intercept");

  await page.keyboard.press("Enter"); // Continue
  await until("s.state.debug && s.state.debug.status === 'finished'", 60000);
  await bannerSays("DONE");
  assert.ok(await page.isVisible(".cl.end.cursor"));
  ok("Continue (Enter) runs the rest to DONE");

  // ------------------------------------------------------------ changing numbers
  await page.keyboard.press("Enter"); // Finish
  await atStart();
  await page.click(".cl[data-line='1'] .gutter"); // breakpoint off again
  assert.deepEqual(await state("s.breaks('steps')"), []);
  let pathBefore = await page.getAttribute(".map-code", "points");
  await page.click(".cl[data-line='2'] .num-tok");
  await page.waitForSelector(".num-field");
  assert.equal(await page.inputValue(".num-field"), "50");
  await page.keyboard.press("Control+A");
  await page.keyboard.type("80");
  await page.keyboard.press("Enter");
  await codeIs(["robot.straight(40)", "robot.turn(5, absolute=True)", "robot.straight(80)", "# at the bridge"]);
  await page.waitForSelector(".num-field", { state: "detached" });
  await page.waitForFunction((before) => document.querySelector(".map-code").getAttribute("points") !== before, pathBefore);
  ok("click a number and type: straight(50) -> straight(80), the map path redraws");
  await shot("20-number-typed");

  // e on the selected line, Up / Down by the step size (10 mm), Tab to the next number
  pathBefore = await page.getAttribute(".map-code", "points");
  await page.keyboard.press("e");
  await page.waitForSelector(".cl[data-line='2'] .num-field");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.inputValue(".num-field"), "90");
  assert.equal(await state("s.code('steps')[2]"), "robot.straight(80)", "Up / Down change the field, not the code");
  await shot("21-number-nudge");
  await page.keyboard.press("Enter");
  await codeIs(["robot.straight(40)", "robot.turn(5, absolute=True)", "robot.straight(90)", "# at the bridge"]);
  await page.waitForFunction((before) => document.querySelector(".map-code").getAttribute("points") !== before, pathBefore);
  await page.keyboard.press("Escape"); // let go of the selected line
  await page.click(".cl[data-line='1'] .num-tok");
  await page.keyboard.press("ArrowUp"); // 5°
  assert.equal(await page.inputValue(".num-field"), "10");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".num-field", { state: "detached" });
  await codeIs(["robot.straight(40)", "robot.turn(5, absolute=True)", "robot.straight(90)", "# at the bridge"]);
  ok("e opens the selected line's number; Up / Down step it by the step size (10 mm, 5°); Enter keeps it, Esc puts it back");

  // a bad number shows the error and is not kept
  await page.click(".cl[data-line='2'] .num-tok");
  await page.waitForSelector(".num-field");
  await page.keyboard.press("Control+A");
  await page.keyboard.type("2.5");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".cl[data-line='2'] .line-error")?.textContent.trim().length > 0);
  assert.ok(await page.isVisible(".num-field"), "the field stays open");
  const why = (await page.textContent(".cl[data-line='2'] .line-error")).trim();
  await shot("22-bad-number");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".num-field", { state: "detached" });
  await codeIs(["robot.straight(40)", "robot.turn(5, absolute=True)", "robot.straight(90)", "# at the bridge"]);
  ok(`a bad number shows the session's words ("${why}") under the line and is not kept`);

  // delete a line
  await page.hover(".cl[data-line='3']");
  await page.click(".cl[data-line='3'] [data-action=delete-line]");
  await codeIs(["robot.straight(40)", "robot.turn(5, absolute=True)", "robot.straight(90)"]);
  ok("× deletes a line");

  // ------------------------------------------------------------ Stop mid-run
  await page.evaluate(() => (window.__runforge.hub._scale = 10));
  await page.keyboard.press("Enter");
  await page.waitForSelector(".cl[data-line='1'].current", { timeout: 30000 });
  await page.click(".cl[data-line='2'] .num-tok");
  await page.waitForSelector(".cl[data-line='2'] .line-error");
  assert.ok(!(await page.$(".num-field")), "no number field opens while a line is moving");
  await page.keyboard.press("x");
  await until("s.state.debug === null", 15000);
  await bannerSays("STOPPED");
  await page.evaluate(() => (window.__runforge.hub._scale = 0.05));
  assert.match(await page.textContent(".banner-message"), /launch spot/);
  await readoutSays(AT_START);
  assert.ok(await page.isHidden("[data-action=stop]"), "Stop is only on screen while a run can move the robot");
  ok("Stop (x) mid-run: STOPPED, the banner says to put the robot back on the launch spot, the map robot is on START");
  await shot("23-stopped");

  // ------------------------------------------------------------ settings: arcs on and off
  assert.ok(!(await page.isVisible(".code-tabs")), "no arc tab while arcs are off");
  await page.click("[data-action=settings]");
  await page.waitForSelector("dialog.settings[open]");
  assert.match(await page.textContent("dialog.settings"), /Robot setup/);
  assert.doesNotMatch(await page.textContent("dialog.settings"), /Forget|Export|Import|Wheel diameter/, "the settings are preferences only");
  await shot("14-settings");
  await page.click(".switch-row");
  await page.click("[data-action=settings-close]");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  assert.equal((await saved()).arcs, true);
  assert.ok(await page.isVisible(".code-tabs [data-kind=arc]"));
  ok("turning arcs on shows the arc tab");
  await page.keyboard.press("a");
  await page.waitForSelector(".code-tabs [data-kind=arc][aria-selected=true]");
  assert.equal(await page.$(".cl .num-tok, .cl [data-action=delete-line]"), null, "nothing to change in the arcs");
  await shot("15-arcs-on");
  await page.keyboard.press("s");
  await page.waitForSelector(".code-tabs [data-kind=steps][aria-selected=true]");
  await page.click("[data-action=settings]");
  await page.click(".switch-row");
  await page.click("[data-action=settings-close]");
  assert.equal((await saved()).arcs, false);
  assert.ok(!(await page.isVisible(".code-tabs")));
  ok("the arcs can't be changed; turning arcs off hides them again");

  // ------------------------------------------------------------ Robot setup: export, import
  await page.click("[data-action=robot-setup]");
  await page.waitForSelector("#onboarding:not([hidden]) .ob-card[data-step=summary][data-mode=edit]");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("[data-action=export]")]);
  assert.equal(download.suggestedFilename(), "runforge-setup-test-robot.json");
  // (a stream, not download.path(): that isn't there when the browser is remote)
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const exported = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(exported.runforge, "setup");
  assert.equal(exported.drive.wheelDiameter, 55.1);
  ok("export (Robot setup): runforge-setup-test-robot.json, named after the robot, with the setup in it");
  const changed = { ...exported, team: "Imported Team" };
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("[data-action=import]")]);
  await chooser.setFiles({ name: "runforge-setup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(changed)) });
  await page.waitForFunction(() => /team Imported Team/.test(document.querySelector(".summary-list").textContent));
  assert.equal((await saved()).team, "Imported Team");
  await page.click("[data-action=ob-leave]");
  await page.waitForSelector("#onboarding", { state: "hidden" });
  assert.equal(await page.getAttribute("#brand", "data-team"), "Imported Team");
  ok("import: the setup file is loaded and saved");

  // ------------------------------------------------------------ hub messages
  await page.evaluate(() => {
    const s = window.__runforge.session;
    s._error('Traceback (most recent call last):\n  File "__main__.py", line 3');
    window.__runforge.render();
  });
  await page.waitForSelector("#hub-messages:not([hidden])");
  assert.match(await page.textContent("#hub-messages"), /Messages from the hub/);
  await page.click("[data-action=dismiss-messages]");
  await page.waitForSelector("#hub-messages", { state: "hidden" });
  ok("messages from the hub show in a small panel that can be dismissed");

  // ------------------------------------------------------------ reload
  const program = ["robot.straight(40)", "robot.turn(5, absolute=True)", "robot.straight(90)"];
  await page.reload();
  await page.waitForSelector(".cl[data-line='2'] .num-tok");
  assert.ok(await page.isHidden("#onboarding"));
  assert.equal(await page.getAttribute("#brand", "data-team"), "Imported Team");
  await codeIs(program);
  await shownIs(program);
  await bannerSays("CONNECT");
  ok("after a reload the setup and the program are still there");
  assert.deepEqual(await state("({ choice: s.state.song.choice, inCode: s.state.song.inCode })"), { choice: "Charge!", inCode: false });
  await openSongDialog();
  assert.equal(await page.$eval("[data-song-choice]:checked", (el) => el.value), "Charge!");
  await page.click("[data-song-choice=off]");
  assert.deepEqual(await songSaved(), { choice: "off", inCode: false });
  assert.match(await page.textContent("[data-value=song-cost]"), /no song/);
  await closeDialog();
  assert.equal(await state("s.songForCode()"), null);
  ok("the song choice is still Charge! after a reload; Off is saved and leaves nothing for the code");

  await page.click("[data-action=connect]");
  await pausedAt(0);
  await bannerSays("READY");
  await readoutSays(AT_START);
  ok("Connect lands paused at line 1, banner READY");

  // ------------------------------------------------------------ motor keys
  await page.keyboard.press("m");
  await page.waitForSelector("#controls[data-keys=motor]");
  await bannerSays("MOTOR");
  assert.equal(await page.textContent(".banner-word"), "MOTOR KEYS");
  assert.deepEqual(await page.$$eval("#controls .step:not([hidden])", (bs) => bs.map((b) => b.querySelector(".step-mm").textContent)), ["5°", "15°", "45°", "90°"], "four motor sizes, no 1°");
  assert.equal(await page.getAttribute("[data-step='1']", "aria-pressed"), "true", "15° to begin with");
  assert.deepEqual(
    await page.$$eval("#controls .step:not([hidden])", (bs) => bs.map((b) => b.dataset.level)),
    ["0", "1", "2", "4"],
    "the same colors as the drive sizes",
  );
  {
    const hs = await page.$$eval("#controls .step:not([hidden]), #controls .keys-switch .seg", (els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    assert.ok(hs.every((x) => x === hs[0]), `one height in the motor strip: ${hs}`);
  }
  assert.match(await page.textContent("#key-hints"), /^←↑↓→\s*pick and turn a motor/, "the four arrows are one group, labeled for the motor keys");
  await page.keyboard.press("ArrowRight"); // pick the right motor (C)
  assert.equal(await state("s.state.motor"), "C");
  await page.keyboard.press("ArrowUp");
  await idle();
  await until("s.code('steps', { robot: 'robot', C: 'right_arm', D: 'left_arm', gears: 'set_gears' }).some((l) => l.startsWith('right_arm.run_angle('))");
  ok("motor keys: amber mode, ← → pick a motor, ↑ moves it and writes a run_angle line");
  await shot("16-motor-keys");
  await page.keyboard.press("m");
  await page.waitForSelector("#controls[data-keys=drive]");
  await page.keyboard.press("u");
  await idle();
  await codeIs(program);

  // ------------------------------------------------------------ lost and found
  await page.evaluate(() => window.__runforge.hub.drop());
  await until("s.state.phase === 'lost'");
  await bannerSays("LOST");
  assert.ok(await page.isVisible("[data-action=reconnect]"));
  assert.equal(await page.getAttribute("#banner", "data-tone"), "red");
  ok("the hub dropping shows LOST in red with a Reconnect button");
  await shot("17-lost");
  await page.click("[data-action=reconnect]");
  await pausedAt(0);
  await codeIs(program);
  ok("Reconnect lands paused at line 1 again; the code is kept");

  // ------------------------------------------------------------ dark only
  await page.emulateMedia({ colorScheme: "light" });
  await page.reload();
  await page.waitForSelector(".cl[data-line='2'] .num-tok");
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(10, 20, 40)", "navy on a light-mode computer too");
  await page.click("[data-action=settings]");
  assert.equal(await page.$$eval("dialog[open] h3", (hs) => hs.some((x) => /colou?rs|look/i.test(x.textContent))), false, "no Colors or Look choice");
  await page.click("[data-action=settings-close]");
  await page.emulateMedia({ colorScheme: "dark" });
  ok("dark only: a light-mode computer still gets the navy, and the settings have no Colors or Look");

  // ------------------------------------------------------------ Clear run
  await page.click("[data-action=connect]");
  await pausedAt(0);
  assert.ok(await page.isEnabled("[data-action=clear-run]"), "Clear run is on: there is code to clear");
  assert.equal(await page.$eval("[data-action=clear-run]", (el) => getComputedStyle(el).borderTopStyle), "solid", "solid, not dotted");
  assert.doesNotMatch(await page.textContent("#app"), /start over/i, "nothing says start over any more");
  await page.keyboard.press("n");
  await page.waitForSelector("dialog[open]");
  assert.match(await page.textContent("dialog[open]"), /Clear this run\?[\s\S]*(empties the code|code is emptied)/);
  await shot("25-clear-run-confirm");
  await page.click("dialog[open] .btn.danger");
  await codeIs([]);
  await atStart();
  await page.waitForSelector(".code-empty:not([hidden])");
  await readoutSays(AT_START);
  assert.equal(await savedProgram().then((p) => JSON.parse(p).lines.length), 0);
  await page.waitForSelector("[data-action=clear-run]:disabled");
  ok("Clear run (n): on with code, asks first, then the code is empty, the map robot is on START, and it is off with no code");

  // ------------------------------------------------------------ smooth arcs: a second way to run the same path
  await page.click("[data-action=settings]");
  assert.match(await page.textContent("dialog.settings"), /Smooth arcs[\s\S]*Worth it/);
  await page.click(".switch-row");
  await page.click("[data-action=settings-close]");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  await page.reload();
  await page.waitForSelector(".run-as:not([hidden])");
  assert.equal((await saved()).arcs, true);
  assert.equal(await state("s.config.arcs"), true);
  assert.match(await page.textContent(".run-as"), /^\s*Steps\s*s?\s*Smooth arcs\s*a?\s*$/);
  assert.match(await page.getAttribute(".code-tabs", "title"), /^Run as: Steps .* or Smooth arcs/);
  ok("Smooth arcs on, then a reload: still on; the toggle reads Steps | Smooth arcs, titled Run as");
  await page.click("[data-action=connect]");
  await pausedAt(0);
  assert.ok(await page.isHidden("[data-action=mark-spot]"), "no separate Mark a spot button");
  assert.ok(await page.isEnabled("#key-hints [data-key=p]"), "mark a spot is the p keycap in the key row, a button");
  assert.match(await page.textContent("#key-hints"), /p\s*mark a spot/);

  // zoom: small moves leave it alone; a move near the edge zooms out once, in a big jump
  const scale = () => page.evaluate(() => window.__runforge.map.scale());
  const flashes = () => page.evaluate(() => window.__runforge.flashes());
  await page.keyboard.press("1"); // 10 mm
  const scale0 = await scale();
  let flashCount = await flashes();
  await page.keyboard.press("ArrowUp");
  await page.waitForSelector(".cl[data-line='0'].jog-flash", { timeout: 5000 });
  await idle();
  assert.equal(await flashes(), flashCount + 1, "the added line flashed");
  await page.keyboard.press("ArrowUp");
  await page.waitForSelector(".cl[data-line='0'].jog-flash .num-tok.num-flash", { timeout: 5000 });
  await idle();
  await codeIs(["robot.straight(20)"]);
  assert.equal(await flashes(), flashCount + 2, "the changed line flashed, with its number");
  await page.keyboard.press("ArrowUp");
  await idle();
  assert.equal(await scale(), scale0, "small moves don't change the zoom");
  ok("an arrow key flashes the line it adds, and the line and number it changes; small moves keep the zoom");
  await page.keyboard.press("4"); // 100 mm · 30°
  const scales = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("ArrowUp");
    await idle();
    await page.waitForTimeout(50);
    scales.push(await scale());
  }
  await codeIs(["robot.straight(430)"]);
  const jumps = [scale0, ...scales].filter((v, i, all) => i && v !== all[i - 1]);
  assert.equal(jumps.length, 1, `one zoom change while driving 400 mm forward (${[scale0, ...scales].map((v) => v.toFixed(3)).join(", ")})`);
  assert.ok(scale0 / jumps[0] >= 1.4, "and it zooms out in one big jump");
  ok(`driving 400 mm out: the map zooms out once, in one jump (${scale0.toFixed(3)} -> ${jumps[0].toFixed(3)} px/mm)`);
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("ArrowRight");
    await idle();
  }
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("ArrowUp");
    await idle();
  }
  const stepCode = await state("s.code('steps')");
  assert.equal(stepCode.length, 3);

  // ran, not flashed
  flashCount = await flashes();
  await page.keyboard.press("Enter"); // Finish
  await atStart();
  await page.keyboard.press("Enter");
  await until("s.state.debug && s.state.debug.status === 'finished'", 60000);
  assert.equal(await flashes(), flashCount, "lines that merely ran don't flash");
  assert.equal(await page.$$eval(".cl.jog-flash", (els) => els.length), 0, "no line is flashing");
  ok("lines that merely ran don't flash");

  // the arcs view: what it is, and the warning with no spots marked
  await page.keyboard.press("Enter"); // Finish
  await atStart();
  await page.keyboard.press("a");
  await page.waitForSelector(".code-tabs [data-kind=arc][aria-selected=true]");
  assert.match(await page.textContent("[data-value=arc-note]"), /path as one flowing drive[\s\S]*when the Steps do/);
  assert.match(await page.textContent("[data-value=arc-warn]"), /No spots marked[\s\S]*cuts the corners[\s\S]*press p/);
  assert.ok(await page.isHidden("#key-hints [data-key=p]"), "no p in the arcs view: spots are marked in the Steps");
  const arcLines = await state("s.code('arc')");
  assert.ok(arcLines.length >= 2 && /^robot\.arc\(/.test(arcLines[0]), arcLines.join(" / "));
  await shot("27-arcs-view");
  ok("the arcs view says what it is, and warns that with no spots it cuts the corners");

  // the map robot drives along the arc, not jumping to its end (the pretend hub at real speed)
  await page.evaluate(() => (window.__runforge.hub._scale = 1));
  const sentBefore = await state("s.movingSince || 0");
  await page.keyboard.press(" "); // one line: the arc
  await until("s.state.debug && s.state.debug.status === 'running' && s.state.debug.current === 0");
  assert.ok(await page.isEnabled("[data-action=clear-run]"), "Clear run stays on while the robot moves (it asks first)");
  assert.ok(await page.isHidden(".run-as"), "no Run as while the robot moves");
  const arc = await page.evaluate(async () => {
    const { parseLine, lineMotion } = await import("./js/core/lines.js");
    const { RUN_SPEED } = await import("./js/core/session.js");
    const s = window.__runforge.session;
    const lines = s.code("arc", { robot: "robot", C: "right_arm", D: "left_arm", gears: "set_gears" });
    return { stmt: parseLine(lines[0]).stmt, ms: lineMotion(lines, 0, RUN_SPEED).ms };
  });
  await page.waitForFunction(([ms, t0]) => {
    const since = window.__runforge.session.movingSince;
    return since > t0 && Date.now() - since >= ms * 0.45;
  }, [arc.ms, sentBefore], { timeout: 10000 });
  const mid = await page.evaluate(() => window.__runforge.map.robotPose);
  await page.screenshot({ path: join(SHOTS, "28-arc-moving.png") });
  // A right-hand arc from the launch spot facing ahead: its center is radius mm to the right.
  const center = [0, arc.stmt.radius];
  const off = Math.abs(Math.hypot(mid[0] - center[0], mid[1] - center[1]) - arc.stmt.radius);
  assert.ok(off < 5, `the robot is on the arc (${off.toFixed(1)} mm off; pose ${mid.map((n) => n.toFixed(0)).join(", ")})`);
  const angle = (Math.atan2(mid[0], arc.stmt.radius - mid[1]) * 180) / Math.PI; // how far round
  assert.ok(angle > arc.stmt.angle * 0.15 && angle < arc.stmt.angle * 0.85, `part-way round: ${angle.toFixed(0)}° of ${arc.stmt.angle}°`);
  assert.ok(Math.abs(mid[2] - angle) < 3, "facing along the arc");
  await page.evaluate(() => (window.__runforge.hub._scale = 0.05));
  await pausedAt(1);
  ok(`while robot.arc(radius=${arc.stmt.radius}, angle=${arc.stmt.angle}) moves, the map robot is on the arc, part-way round (${angle.toFixed(0)}°), facing along it; Clear run stays on, Run as is hidden`);

  // in the middle of an arcs run the arrow keys say what to do
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() => /middle of a Smooth arcs run/.test(document.querySelector(".banner-message").textContent));
  assert.equal(await state("s.state.kind"), "arc");
  ok("an arrow key in the middle of an arcs run: the banner says what to do instead");

  // at the end, an arrow key switches back to the Steps and drives
  await page.keyboard.press("Enter");
  await until("s.state.debug && s.state.debug.status === 'finished'", 60000);
  await page.keyboard.press("1");
  await page.keyboard.press("ArrowUp");
  await until("s.state.kind === 'steps'");
  assert.ok(await page.isHidden(".run-as"), "the robot is live: no Run as");
  await page.waitForFunction(() => /Switched to Steps to drive/.test(document.querySelector("#toast")?.textContent || ""));
  await idle();
  await codeIs([...stepCode.slice(0, 2), stepCode[2].replace(/\d+/, (n) => String(Number(n) + 10))]);
  ok("an arrow key at the end of an arcs run switches to Steps (and says so) and drives: the last line grows by 10 mm");

  // a spot marked: no warning
  await page.keyboard.press("p");
  await page.waitForSelector("dialog[open] input");
  await page.keyboard.press("Enter");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  await until("s.code('steps').some((l) => l.startsWith('# spot 1'))");
  await page.keyboard.press("Enter"); // Finish
  await atStart();
  await page.keyboard.press("a");
  await page.waitForSelector("[data-value=arc-note]:not([hidden])");
  assert.ok(await page.isHidden("[data-value=arc-warn]"), "no warning once a spot is marked");
  await shot("29-arcs-with-spot");
  ok("with a spot marked (p) the arcs view has no warning");
  await page.keyboard.press("s");
  await page.waitForSelector(".code-tabs [data-kind=steps][aria-selected=true]");

  // ------------------------------------------------------------ round 7: editing while live, Run as, the key hints
  await page.evaluate(() => {
    const hub = window.__runforge.hub;
    hub.__sent = [];
    const write = hub.writeLine.bind(hub);
    hub.writeLine = (text) => (hub.__sent.push(text), write(text));
  });
  const sent = () => page.evaluate(() => window.__runforge.hub.__sent.filter((w) => !/^[SX]/.test(w)));
  await page.keyboard.press("Enter"); // Run (released)
  await until("s.stage() === 'plotting' && !s.state.jog.busy", 60000);
  const live = await state("s.code('steps', { robot: 'robot', C: 'right_arm', D: 'left_arm', gears: 'set_gears' })");
  const lastDone = live.map((l, i) => (/^robot\.straight\(/.test(l) ? i : -1)).filter((i) => i >= 0).at(-1);
  // a line it drove before the last one: locked, and a click says why
  await page.click(".cl[data-line='0'] .num-tok");
  await page.waitForFunction(() => /Press Finish/.test(document.querySelector(".cl[data-line='0'] .line-error")?.textContent || ""));
  assert.ok(!(await page.$(".num-field")), "no field opens on a locked line");
  assert.ok(await page.$(".cl[data-line='0'] .num-tok.locked"));
  // the line just done: change it and the robot moves by the difference
  assert.ok(await page.$(`.cl[data-line='${lastDone}'] .num-tok.live`), "the line just done is marked live");
  await page.evaluate(() => (window.__runforge.hub.__sent.length = 0));
  await page.click(`.cl[data-line='${lastDone}'] .num-tok`);
  await page.waitForSelector(".num-field");
  const was = Number(await page.inputValue(".num-field"));
  await page.keyboard.press("Control+A");
  await page.keyboard.type(String(was + 30));
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__runforge.hub.__sent.some((w) => w === "F 30"), null, { timeout: 10000 });
  await idle();
  assert.deepEqual(await sent(), ["F 30"], "the robot drove the 30 mm difference, nothing else");
  ok(`while live: earlier lines are locked (a click says Press Finish), the line just done moves the robot by the difference (straight(${was}) -> straight(${was + 30}) sent F 30)`);
  await shot("30-live-edit");

  // Run as: only once the robot is let go. Live at the end of a run it isn't on screen and
  // a does nothing (the robot stays live); after Finish it is, and it switches.
  assert.ok(await page.isHidden(".run-as"), "no Run as while the robot is live");
  await page.keyboard.press("a");
  await page.waitForTimeout(150);
  assert.equal(await state("s.state.kind"), "steps", "a does nothing while the robot is live");
  assert.equal(await state("s.stage()"), "plotting", "and the robot stays live");
  await page.keyboard.press("Enter"); // Finish
  await atStart();
  await page.waitForSelector(".run-as:not([hidden])");
  await page.click(".code-tabs [data-kind=arc]");
  await page.waitForSelector(".code-tabs [data-kind=arc][aria-selected=true]");
  await page.keyboard.press("s");
  await page.waitForSelector(".code-tabs [data-kind=steps][aria-selected=true]");
  ok("Run as is hidden while the robot is live (a does nothing, nothing ends); once it is let go it shows, and a click or s switches");

  // released: everything can change, nothing moves
  await page.evaluate(() => (window.__runforge.hub.__sent.length = 0));
  assert.equal(await page.$$eval(".num-tok.locked", (els) => els.length), 0, "nothing is locked once the robot has let go");
  await page.click(".cl[data-line='0'] .num-tok");
  await page.waitForSelector(".num-field");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".num-field", { state: "detached" });
  await page.waitForTimeout(200);
  assert.deepEqual(await sent(), [], "nothing moves when the robot has let go");
  ok("released: any number can change, and nothing moves");

  // the key hints: only keys with no button of their own; one row at 1366 and 1280 (1024 may
  // wrap, never cut); big keycaps, each one a button. The code panel's buttons: one row.
  for (const [stage, prep] of [
    ["released", async () => {}],
    ["paused", async () => {
      await page.keyboard.press("ArrowUp"); // gets the robot ready on the launch spot
      await until("s.stage() === 'start'", 20000);
      await page.keyboard.press("ArrowUp"); // drives: a new first line, the robot away from the start
      await idle();
    }],
  ]) {
    await prep();
    await until(`s.stage() === '${stage}'`);
    const words = await page.textContent("#key-hints");
    assert.match(words, /^←↑↓→\s*drive\s*\[\]\s*move size/, `${stage}: the four arrows are one group, "drive", then [ ] move size`);
    assert.doesNotMatch(words, /nudge|turn|Enter|Space|continue|finish|one line|copy|clear|motor keys|run as/i, `${stage}: no key that has a button`);
    for (const [w, h] of [[1366, 768], [1280, 720], [1024, 640]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(150);
      const fit = await page.evaluate(() => {
        const row = document.querySelector("#key-hints");
        const box = row.getBoundingClientRect();
        const items = [...row.querySelectorAll(".hint-item")];
        const tops = (els) => new Set(els.filter((el) => el.offsetParent).map((el) => Math.round(el.getBoundingClientRect().top))).size;
        const head = document.querySelector(".code-head");
        const toolbar = [...head.querySelectorAll(".tool, .clear-btn")].filter((el) => el.offsetParent);
        return {
          rowFits: row.scrollWidth <= row.clientWidth + 1,
          inside: items.every((el) => { const r = el.getBoundingClientRect(); return r.right <= box.right + 1 && r.left >= box.left - 1; }),
          oneRow: tops(items) === 1,
          capHeight: document.querySelector("#key-hints .keycap").getBoundingClientRect().height,
          buttons: items.every((el) => el.matches("button") || el.querySelector("button")),
          headOneRow: new Set(toolbar.map((el) => Math.round(el.getBoundingClientRect().bottom))).size === 1,
          copyLast: toolbar.at(-1).dataset.action === "copy",
          label: Boolean(head.querySelector(".code-title")) || /the code/i.test(head.textContent),
        };
      });
      assert.ok(fit.rowFits && fit.inside, `${stage} at ${w}x${h}: no hint is cut off`);
      if (w >= 1280) assert.ok(fit.oneRow, `${stage} at ${w}x${h}: the key hints are one row`);
      if (w >= 1280) assert.ok(fit.headOneRow && fit.copyLast, `${stage} at ${w}x${h}: the code panel's buttons are one row, Copy at the end`);
      assert.ok(!fit.label, "no 'The code' label");
      assert.ok(fit.capHeight >= 24, `${stage} at ${w}x${h}: the keycaps are big (${fit.capHeight}px)`);
      assert.ok(fit.buttons, "every hint is a button");
    }
    await page.setViewportSize({ width: SIZES[0][0], height: SIZES[0][1] });
  }
  await shot("31-key-hints");
  // clicking a keycap does what its key does: ] (a bigger move size), then ↑ (drive)
  const sizeBefore = await state("s.state.stepIndex");
  await page.click("#key-hints [data-key=']']");
  await until(`s.state.stepIndex === ${Math.min(sizeBefore + 1, 3)}`);
  await page.click("#key-hints [data-key='[']");
  await until(`s.state.stepIndex === ${sizeBefore}`);
  const codeBefore = await state("s.code('steps').join('\\n')");
  await page.click("#key-hints [data-key=Up]");
  await idle();
  assert.notEqual(await state("s.code('steps').join('\\n')"), codeBefore, "the ↑ keycap drove, and the code says so");
  ok("the key hints: only keys without a button, one row at 1366 and 1280 (1024 wraps, not cut), big keycaps, each a button that does its key's job; the code panel's buttons are one row with no label");
  await page.click("[data-action=finish]");
  await atStart();
  await page.keyboard.press("Enter"); // the robot was on the launch spot: Run
  await until("s.stage() === 'plotting'", 60000);
  await page.keyboard.press("Enter"); // Finish
  await atStart();

  // ------------------------------------------------------------ round 8: the code panel's head is steady
  // One row of buttons in every state, at 1366 and 1280, arcs off and on; the status line is one
  // line; Clear run and Copy never move; Run as only when released; the move sizes are the one
  // control height. (The pretend hub at real speed for the states where a line moves.)
  {
    const LONG = ["robot.straight(300)", "robot.turn(90, absolute=True)", "# spot 1", "robot.straight(400)", "robot.turn(0, absolute=True)", "robot.straight(300)"];
    const head = () =>
      page.evaluate(() => {
        const r = (el) => el.getBoundingClientRect();
        const h = document.querySelector(".code-head");
        const parts = [...h.querySelectorAll(".tool, .code-tabs")].filter((el) => el.offsetParent);
        const st = document.querySelector(".code-status");
        const sizes = document.querySelector(".steps");
        const drive = document.querySelector(".keys-switch [data-keys=drive]");
        return {
          tops: [...new Set(parts.map((el) => Math.round(r(el).top)))],
          inside: parts.every((el) => r(el).right <= r(h).right + 0.5),
          overlap: parts.some((a, i) => parts.some((b, j) => i < j && r(a).left < r(b).right - 0.5 && r(b).left < r(a).right - 0.5)),
          clearX: Math.round(r(document.querySelector("[data-action=clear-run]")).left),
          copyX: Math.round(r(document.querySelector("[data-action=copy]")).left),
          clearOn: !document.querySelector("[data-action=clear-run]").disabled,
          statusLines: Math.round(r(st).height / parseFloat(getComputedStyle(st).lineHeight)),
          status: st.textContent,
          runAs: Boolean(document.querySelector(".run-as").offsetParent),
          sizesH: r(sizes).height,
          driveH: drive && drive.offsetParent ? r(drive.parentElement).height : null,
          toolH: r(parts[0]).height,
        };
      });
    const xs = {}; // width -> [clearX, copyX] of the first state seen
    let runningSeen = 0;
    for (const arcs of [false, true]) {
      await page.evaluate(async ([lines, arcs]) => {
        const r = window.__runforge;
        const s = r.session;
        s.setConfig({ ...s.config, arcs });
        s._program = { lines, breaks: { steps: [], arc: [] }, kind: arcs ? "arc" : "steps" };
        s.state.kind = arcs ? "arc" : "steps"; // with arcs on, run the Smooth arcs
        s._save();
        r.render();
      }, [LONG, arcs]);
      await until("s.stage() === 'released' && s.code('steps').length === 6");
      if (arcs) await page.click(".code-tabs [data-kind=steps]").then(() => page.keyboard.press("a")); // (the toggle works here)
      for (const [name, prep] of [
        ["released", async () => {}],
        ["running", async () => {
          await page.evaluate(() => (window.__runforge.hub._scale = 1));
          await page.keyboard.press("Enter");
          await until("s.stage() === 'running'", 20000);
        }],
        ["paused", async () => {
          await page.keyboard.press(" "); // pause after this line
          await until("s.stage() === 'paused' && !s.state.jog.busy", 20000);
        }],
        ["end of run", async () => {
          await page.evaluate(() => (window.__runforge.hub._scale = 0.05));
          await page.keyboard.press("Enter");
          await until("s.stage() === 'plotting' && s.state.debug.status === 'finished'", 30000);
        }],
        ["plotting", async () => {
          await page.keyboard.press("ArrowUp");
          await until("s.stage() === 'plotting' && s.state.debug.status === 'paused' && !s.state.jog.busy", 20000);
        }],
      ]) {
        await prep();
        for (const [w, h] of [[1366, 768], [1280, 720]]) {
          await page.setViewportSize({ width: w, height: h });
          await page.waitForTimeout(120);
          if (name === "running" && !(await state("s.stage() === 'running'"))) continue; // the line landed meanwhile
          const m = await head();
          if (name === "running") runningSeen += 1;
          const where = `${name}, arcs ${arcs ? "on" : "off"}, ${w}x${h}`;
          assert.equal(m.tops.length, 1, `${where}: the code panel's buttons are one row (${m.tops})`);
          assert.ok(m.inside && !m.overlap, `${where}: nothing overlaps or sticks out`);
          assert.equal(m.statusLines, 1, `${where}: the status line is one line ("${m.status}")`);
          assert.ok(m.clearOn, `${where}: Clear run is on (there is code)`);
          assert.equal(m.runAs, arcs && name === "released", `${where}: Run as shows only when released with arcs on`);
          xs[w] ??= [m.clearX, m.copyX];
          assert.deepEqual([m.clearX, m.copyX], xs[w], `${where}: Clear run and Copy are where they always are`);
          assert.equal(m.toolH, 32, `${where}: the buttons are the one control height`);
          assert.equal(m.sizesH, 32, `${where}: the move sizes are the one control height`);
          if (m.driveH !== null) assert.equal(m.sizesH, m.driveH, `${where}: the move sizes are as tall as Drive | Motor`);
        }
        await page.setViewportSize({ width: SIZES[0][0], height: SIZES[0][1] });
        if (name === "running") await until("s.stage() === 'running' || s.stage() === 'paused'", 20000);
      }
      await page.keyboard.press("Enter"); // Finish
      await atStart();
    }
    assert.ok(runningSeen >= 2, `measured while a line moved (${runningSeen} times)`);
    ok("the code panel's head is one row in every state (released, running, paused, end of run, plotting) at 1366 and 1280, arcs off and on; the status line is one line; Clear run and Copy never move; Run as only when released; the move sizes are as tall as Drive");

    // a and s only while Run as is on screen
    await page.keyboard.press("a");
    await page.waitForSelector(".code-tabs [data-kind=arc][aria-selected=true]");
    await page.keyboard.press("s");
    await page.waitForSelector(".code-tabs [data-kind=steps][aria-selected=true]");
    await page.keyboard.press("Enter"); // Run
    await until("s.stage() === 'plotting' && !s.state.jog.busy", 30000);
    await page.keyboard.press("a");
    await page.waitForTimeout(150);
    assert.equal(await state("s.state.kind"), "steps");
    assert.equal(await state("s.stage()"), "plotting", "a didn't end the run");
    await page.keyboard.press("Enter"); // Finish
    await atStart();
    ok("a and s switch Run as only while it is on screen (released); live, they do nothing");

    // Clear run while the robot moves: it asks, says the robot is moving, and Stop and clear
    // stops it and empties the code
    await page.evaluate(() => (window.__runforge.hub._scale = 1));
    await page.keyboard.press("Enter");
    await until("s.stage() === 'running'", 20000);
    await page.keyboard.press("n");
    await page.waitForSelector("dialog[open]");
    assert.match(await page.textContent("dialog[open]"), /Clear this run\?[\s\S]*The robot is moving[\s\S]*stops it/);
    assert.match(await page.textContent("dialog[open] .btn.danger"), /Stop and clear/);
    await page.screenshot({ path: join(SHOTS, "32-clear-run-while-moving.png") });
    await page.click("dialog[open] .btn.danger");
    await codeIs([]);
    await atStart();
    await until("!window.__runforge.hub.running && !s.canStop()", 10000);
    await page.evaluate(() => (window.__runforge.hub._scale = 0.05));
    await page.waitForSelector("[data-action=clear-run]:disabled");
    assert.equal(await state("s.stage()"), "released");
    ok("Clear run while the robot moves: the confirm says it is moving, Stop and clear stops the robot (the hub program ends) and empties the code; Clear run is off with no code");
    // a little code again for what follows
    await page.keyboard.press("ArrowUp"); // gets the robot ready
    await until("s.stage() === 'start'", 20000);
    await page.keyboard.press("ArrowUp");
    await idle();
    await page.keyboard.press("Enter"); // Finish
    await atStart();
  }

  const before = { setup: await saved(), program: await savedProgram() };

  // ------------------------------------------------------------ ?demo
  const demo = await context.newPage();
  demo.on("pageerror", (e) => pageErrors.push(e.message));
  await demo.goto(BASE + "?demo=fast");
  await demo.waitForFunction(() => window.__runforge && window.__runforge.session.state.phase === "paused", null, { timeout: 15000 });
  assert.ok(await demo.isHidden("#onboarding"));
  await demo.keyboard.press("ArrowUp");
  await demo.waitForFunction(() => window.__runforge.session.code("steps").length === 1);
  page = demo;
  await shot("26-demo");
  // the demo keeps its own settings across a reload (in its own keys)
  await demo.click("[data-action=settings]");
  await demo.click(".switch-row");
  await demo.click("[data-action=settings-close]");
  await demo.waitForSelector("dialog[open]", { state: "detached" });
  await demo.reload();
  await demo.waitForFunction(() => window.__runforge && window.__runforge.session.state.phase === "paused", null, { timeout: 15000 });
  assert.equal(await demo.evaluate(() => window.__runforge.session.config.arcs), true, "the demo's Smooth arcs survive a reload");
  assert.equal(await demo.evaluate(() => window.__runforge.session.code("steps").length), 1, "and so does its code");
  assert.equal(await demo.evaluate(() => JSON.parse(localStorage.getItem("runforge.demo:runforge.setup.v1")).team), "Demo");
  await demo.close();
  page = (await context.pages())[0];
  assert.deepEqual(await saved(), before.setup);
  assert.equal(await savedProgram(), before.program);
  ok("?demo goes straight to driving, keeps its own settings and code across a reload, and doesn't touch the saved setup or program");

  assert.deepEqual(pageErrors, [], "no errors on the page");
  ok("no errors on the page");
  console.log(`\nall ${step} checks passed; screenshots in ${SHOTS}`);
} catch (e) {
  console.error(`\nnot ok ${step + 1}: ${e.stack || e.message}`);
  if (pageErrors.length) console.error("page errors:\n" + pageErrors.join("\n"));
  try {
    await page?.screenshot({ path: join(SHOTS, "failure.png") });
  } catch {
    // no screenshot then
  }
  await browser.close();
  process.exit(1);
}
await browser.close();
