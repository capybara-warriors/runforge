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

async function shot(name) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(450); // let the map settle and the robot glide
    await page.screenshot({ path: join(SHOTS, `${name}-${w}x${h}.png`) });
  }
  await page.setViewportSize({ width: SIZES[0][0], height: SIZES[0][1] });
}

const state = (expr) => page.evaluate(`(() => { const s = window.__runforge.session; return ${expr}; })()`);
const until = (expr, timeout = 15000) => page.waitForFunction(`(() => { const s = window.__runforge && window.__runforge.session; return Boolean(s) && (${expr}); })()`, null, { timeout });
const idle = () => until("s.state.phase === 'jog' && !s.state.jog.busy && s.state.jog.waiting === 0");
const callout = () => page.getAttribute("#banner", "data-callout");
// The screen redraws on the next animation frame after the session changes: wait for it.
const bannerSays = (word, timeout = 15000) => page.waitForSelector(`#banner[data-callout="${word}"]`, { timeout });
const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("runforge.setup.v1") || "null"));
const savedAttempts = () => page.evaluate(() => JSON.parse(localStorage.getItem("runforge.attempts.v1") || "[]"));

// What a kid watching the pretend robot would answer to "What moved?".
function answerFor(text) {
  const m = /(LEFT|RIGHT) (wheel rolled (FORWARD|BACKWARD)|attachment arm moved)/.exec(text);
  if (!m) return "nothing";
  if (m[2].startsWith("attachment")) return `attachment-${m[1].toLowerCase()}`;
  return `${m[1].toLowerCase()}-${m[3] === "FORWARD" ? "forward" : "backward"}`;
}

try {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("console", (m) => m.type() === "error" && pageErrors.push(m.text()));

  // ------------------------------------------------------------ onboarding
  await page.goto(BASE + "?fake=fast");
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE + "?fake=fast");
  await page.waitForSelector("#onboarding:not([hidden]) [data-action=ob-connect]");
  assert.match(await page.textContent("#onboarding"), /Try it without a robot/);
  assert.match(await page.textContent("#onboarding"), /Load a setup file/);
  assert.ok(await page.isVisible("#onboarding .badge"), "the pretend robot badge shows");
  ok("first run shows the welcome, with Connect, Try it without a robot and Load a setup file");
  await shot("01-welcome");

  await page.click("[data-action=ob-connect]");
  await page.click("[data-action=ob-do-connect]");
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
  await page.waitForSelector("[data-field=real-deg]");
  const turned = Number(/really turned (\d+)/.exec(await page.textContent(".sim-bubble"))[1]);
  assert.ok(turned > 1400 && turned < 1480 && turned !== 1440, `turned ${turned}`); // off a little: something to correct
  await page.fill("[data-field=real-deg]", String(turned));
  await shot("05-calibrate-turn");
  await page.click("[data-action=ob-use-deg]");
  const axle = Math.round(((112 * 1440) / turned) * 10) / 10;
  assert.equal(await page.textContent("[data-value=axle]"), `${axle} mm`);
  ok(`axle calibrated: 1440° asked, ${turned}° turned, 112 -> ${axle} mm`);
  await page.click("[data-action=ob-next]");

  await page.fill("[data-field=team]", "Test Team");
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
  assert.equal(await page.getAttribute("#brand", "data-team"), "Test Team");
  ok("the saved setup has the pretend robot's ports, directions and the calibrated sizes");

  // ------------------------------------------------------------ driving
  await until("s.state.phase === 'jog'");
  await bannerSays("JOG");
  assert.equal(await page.textContent(".banner-word"), "READY");
  ok("after the setup it goes straight into a jog: banner READY");

  await page.keyboard.press("ArrowUp");
  await idle();
  await page.keyboard.press("ArrowUp");
  await idle();
  await page.keyboard.press("]"); // 10 mm -> 25 mm · 5°
  assert.equal(await state("s.state.stepIndex"), 2);
  await page.waitForSelector("[data-step='2'][aria-pressed=true]");
  await page.keyboard.press("ArrowRight"); // turn 5°
  await idle();
  await page.click("[data-step='3']"); // 50 mm · 15°
  assert.equal(await state("s.state.stepIndex"), 3);
  await page.click(".pad-forward");
  await idle();
  await page.click(".pad-left"); // turn -15°
  await idle();
  let moves = await state("s.state.jog.moves.map((m) => m[0] + ' ' + (m[0] === 'F' ? m[1] : Math.round(m[1])))");
  assert.deepEqual(moves, ["F 10", "F 10", "T 5", "F 50", "T -10"]);
  assert.match(await page.textContent("#readout"), /mm forward .* facing \d+° left/);
  ok("jog: arrow keys and D-pad clicks drive, [ ] and the step buttons change the step");
  await shot("06-driving");

  await page.keyboard.press("u");
  await idle();
  moves = await state("s.state.jog.moves.length");
  assert.equal(moves, 4);
  ok("undo takes the last move back");

  await page.keyboard.press("#");
  await page.waitForSelector("dialog[open] input");
  await page.keyboard.type("at the bridge");
  await page.keyboard.press("Enter");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  await until("s.state.jog.moves.length === 5", 3000).catch(() => null);
  assert.deepEqual(await state("[s.state.jog.moves.at(-1), s.state.message]"), [["#", "at the bridge"], "Note added: # at the bridge"]);
  ok("a note goes into the moves");

  await page.keyboard.press("Enter"); // Done
  await until("s.state.attempts.length === 1 && s.state.phase === 'ready'");
  await page.waitForSelector(".code-title:has-text('Attempt A · step code')");
  const shown = await page.$$eval(".code-line code", (els) => els.map((e) => e.textContent));
  assert.deepEqual(shown, ["robot.straight(20)", "robot.turn(5, absolute=True)", "robot.straight(50)", "# at the bridge"]);
  assert.match(await page.textContent(".code-title"), /Attempt A/);
  ok("Done: the step code shown is what was driven");
  await shot("07-code-after-done");

  // Slow the pretend robot down for this run, so the screenshots catch it driving.
  await page.evaluate(() => (window.__runforge.hub._scale = 10));
  await page.keyboard.press("Enter"); // Run it
  await page.waitForSelector(".code-line.running", { timeout: 30000 });
  await bannerSays("DRIVING");
  await shot("08-test-run");
  await page.evaluate(() => (window.__runforge.hub._scale = 0.05));
  await until("s.state.callout === 'DONE' && s.state.phase === 'ready'", 60000);
  await bannerSays("DONE");
  assert.equal(await state("s.state.attempts[0].runs.steps"), 1);
  await page.waitForSelector(".chip[data-letter=A] .chip-runs");
  assert.equal(await page.textContent(".chip[data-letter=A] .chip-runs"), "×1");
  assert.equal(await page.textContent(".banner-word"), "DONE");
  ok("run: the banner reaches DONE and the run count is 1");
  await shot("09-run-done");

  // ------------------------------------------------------------ copy
  await page.keyboard.press("c");
  await page.waitForSelector("dialog.copy-dialog[open]");
  let preview = await page.textContent(".code-preview");
  assert.match(preview, /^robot\./);
  assert.match(preview, /robot\.straight\(20\)/);
  await page.click("[data-action=copy-now]");
  await page.waitForFunction(() => document.querySelector(".copy-status").textContent !== "");
  ok(`copy "just the moves": the preview starts with robot. (${(await page.textContent(".copy-status")).trim()})`);
  await shot("10-copy-moves");

  await page.click("[data-option=complete]");
  preview = await page.textContent(".code-preview");
  assert.match(preview, /DriveBase\(/);
  assert.match(preview, /robot\.straight\(20\)\nrobot\.turn\(5, absolute=True\)\nrobot\.straight\(50\)/);
  assert.match(await page.textContent(".copy-blurb"), /Pybricks Code/);
  ok("copy \"complete program\": DriveBase( and the moves");
  await shot("11-copy-complete");

  await page.click("[data-option=starter]");
  const files = await page.$$eval(".file-tab", (els) => els.map((e) => e.textContent));
  assert.deepEqual(files, ["bot.py", "main.py", "run_A.py"]);
  await page.click("[data-file='run_A.py']");
  assert.match(await page.textContent(".code-preview"), /def run_A\(bot\):/);
  assert.ok(await page.isVisible("[data-action=download-all]"));
  ok("copy \"starter kit\": three files, each with copy and download, and download all three");
  await shot("12-copy-starter");
  await page.keyboard.press("Escape");
  await page.waitForSelector("dialog[open]", { state: "detached" });

  // ------------------------------------------------------------ settings: arcs on and off
  assert.ok(!(await page.isVisible("[data-action=mark]")), "no mark button while arcs are off");
  assert.ok(!(await page.isVisible(".code-tabs")), "no arc tab while arcs are off");
  await page.click("[data-action=settings]");
  await page.waitForSelector("dialog.settings[open]");
  await shot("13-settings");
  await page.click(".switch-row");
  await page.click("[data-action=settings-close]");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  assert.equal((await saved()).arcs, true);
  assert.ok(await page.isVisible("[data-action=mark]"));
  assert.ok(await page.isVisible(".code-tabs [data-kind=arc]"));
  ok("turning arcs on shows the mark control and the arc tab");
  await page.click(".code-tabs [data-kind=arc]");
  await shot("14-arcs-on");
  await page.click("[data-action=settings]");
  await page.click(".switch-row");
  await page.click("[data-action=settings-close]");
  assert.equal((await saved()).arcs, false);
  assert.ok(!(await page.isVisible("[data-action=mark]")));
  assert.ok(!(await page.isVisible(".code-tabs")));
  ok("turning arcs off hides them again");

  // ------------------------------------------------------------ settings: export, import
  await page.click("[data-action=settings]");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("[data-action=export]")]);
  assert.equal(download.suggestedFilename(), "runforge-setup.json");
  // (a stream, not download.path(): that isn't there when the browser is remote)
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const exported = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(exported.runforge, "setup");
  assert.equal(exported.drive.wheelDiameter, 55.1);
  ok("export: runforge-setup.json with the setup in it");
  const changed = { ...exported, team: "Imported Team" };
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("[data-action=import]")]);
  await chooser.setFiles({ name: "runforge-setup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(changed)) });
  await page.waitForSelector("dialog[open]", { state: "detached" });
  assert.equal((await saved()).team, "Imported Team");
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
  await page.reload();
  await page.waitForSelector(".chip[data-letter=A]");
  assert.ok(await page.isHidden("#onboarding"));
  assert.equal(await page.getAttribute("#brand", "data-team"), "Imported Team");
  assert.equal(await page.textContent(".chip[data-letter=A] .chip-runs"), "×1");
  await bannerSays("CONNECT");
  ok("after a reload the setup and the attempts are still there");

  // ------------------------------------------------------------ motor keys
  await page.click("[data-action=connect]");
  await until("s.state.phase === 'jog'");
  await page.keyboard.press("m");
  await page.waitForSelector("#controls[data-keys=motor]");
  await bannerSays("MOTOR");
  assert.equal(await page.textContent(".banner-word"), "MOTOR KEYS");
  assert.equal(await page.textContent("[data-step='0'] .step-text"), "1°");
  await page.keyboard.press("ArrowRight"); // pick the right motor (C)
  assert.equal(await state("s.state.motor"), "C");
  await page.keyboard.press("ArrowUp");
  await idle();
  const motorMove = await state("s.state.jog.moves.at(-1)");
  assert.equal(motorMove[0], "M");
  assert.equal(motorMove[1], "C");
  ok("motor keys: amber mode, ← → pick a motor, ↑ nudges it");
  await shot("15-motor-keys");
  await page.keyboard.press("m");
  await page.waitForSelector("#controls[data-keys=drive]");

  // ------------------------------------------------------------ lost and found
  await page.evaluate(() => window.__runforge.hub.drop());
  await until("s.state.phase === 'lost'");
  await bannerSays("LOST");
  assert.ok(await page.isVisible("[data-action=reconnect]"));
  assert.equal(await page.getAttribute("#banner", "data-tone"), "red");
  ok("the hub dropping shows LOST in red with a Reconnect button");
  await shot("16-lost");
  await page.click("[data-action=reconnect]");
  await until("s.state.phase === 'jog'");
  await bannerSays("JOG");
  ok("Reconnect recovers and starts a new attempt");
  const before = { setup: await saved(), attempts: await savedAttempts() };

  // ------------------------------------------------------------ ?demo
  const demo = await context.newPage();
  demo.on("pageerror", (e) => pageErrors.push(e.message));
  await demo.goto(BASE + "?demo=fast");
  await demo.waitForFunction(() => window.__runforge && window.__runforge.session.state.phase === "jog", null, { timeout: 15000 });
  assert.ok(await demo.isHidden("#onboarding"));
  await demo.keyboard.press("ArrowUp");
  await demo.waitForFunction(() => window.__runforge.session.state.jog.moves.length === 1);
  await demo.keyboard.press("Enter");
  await demo.waitForFunction(() => window.__runforge.session.state.attempts.length === 1);
  page = demo;
  await shot("17-demo");
  page = (await context.pages())[0];
  assert.deepEqual(await saved(), before.setup);
  assert.deepEqual(await savedAttempts(), before.attempts);
  ok("?demo goes straight to driving and doesn't touch the saved setup or attempts");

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
