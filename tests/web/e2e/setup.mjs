// End-to-end: the first-run setup and the "Robot setup" screen, in a real Chromium,
// against the pretend hub (?fake=fast). Same style and settings as run.mjs:
//
//   python3 -m http.server -d web 8000     (in another terminal)
//   node tests/web/e2e/setup.mjs
//
// BASE_URL, PLAYWRIGHT_WS_ENDPOINT, SHOTS_DIR, LOOK as in run.mjs.
//
// Headless Chromium has no Web Bluetooth, so the main context pretends it has
// (navigator.bluetooth = {}); the unsupported-browser checks use contexts without it.
//
// The pretend hub always calls itself "pretend hub". To try a hub with another
// Bluetooth name, the test wraps window.__runforge.hub.connect so the hub takes that name
// as it connects (see hubCalled below).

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
const LOOK = process.env.LOOK || "";
// The look is kept in localStorage: set it before every load, so clearing storage keeps it.
const withLook = async (context) => (LOOK && (await context.addInitScript((look) => localStorage.setItem("runforge-look", look), LOOK)), context);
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
  for (const scheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(SHOTS, `s${name}-${scheme}-${w}x${h}.png`) });
    }
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: SIZES[0][0], height: SIZES[0][1] });
}

const until = (expr, timeout = 15000) =>
  page.waitForFunction(`(() => { const r = window.__runforge; const s = r && r.session; return Boolean(s) && (${expr}); })()`, null, { timeout });
const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("runforge.setup.v1") || "null"));
const progress = () => page.evaluate(() => JSON.parse(localStorage.getItem("runforge.setup-progress.v1") || "null"));
const onStep = (name) => page.waitForSelector(`#onboarding:not([hidden]) .ob-card[data-step="${name}"]`, { timeout: 20000 });
const stepOf = async () => (await page.textContent("[data-value=step-of]")).trim();
const back = () => page.click("[data-action=ob-back]");
// The summary's rows as "label: value" (flags included), by label.
const rows = () => page.$$eval(".summary-list li", (els) => Object.fromEntries(els.map((li) => [li.dataset.label, li.querySelector(".sum-value").textContent])));
const without = (obj, ...keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));
const ratio = () => page.textContent("[data-value=ratio]");
// The pretend hub, renamed: it takes this Bluetooth name every time it connects.
const hubCalled = (name) =>
  page.evaluate((n) => {
    const hub = window.__runforge.hub;
    const connect = hub.connect.bind(hub);
    hub.connect = async () => {
      await connect();
      hub.name = n;
    };
  }, name);

function answerFor(text) {
  const m = /(LEFT|RIGHT) (wheel rolled (FORWARD|BACKWARD)|attachment arm moved)/.exec(text);
  if (!m) return "nothing";
  if (m[2].startsWith("attachment")) return `attachment-${m[1].toLowerCase()}`;
  return `${m[1].toLowerCase()}-${m[3] === "FORWARD" ? "forward" : "backward"}`;
}

async function wiggleAll(first = "") {
  let n = 0;
  for (;;) {
    const next = await page.waitForSelector(".answer:not([disabled]), [data-action=ob-check-drive]", { timeout: 20000 });
    if ((await next.getAttribute("data-action")) === "ob-check-drive") break;
    if (n === 0) {
      assert.equal(await page.$(".found-so-far"), null, "nothing found yet on the first question");
    } else {
      assert.equal(await page.$$eval(".found-so-far li", (els) => els.length), n, "found so far: one per answer");
    }
    if (n === 1 && first) {
      assert.match(await page.textContent(".ob-port"), /^([A-F])This motor is on port \1\.$/);
      assert.equal(await page.textContent("[data-value=ports]"), "Motors on A, B, C, D. Nothing to set up on E, F: they are empty or hold a sensor.");
      // Wiggle it again: next to the question, above the answers, in its own color
      const order = await page.evaluate(() => {
        const again = document.querySelector("[data-action=ob-wiggle-again]");
        const answers = document.querySelector(".answers");
        const found = document.querySelector(".found-so-far");
        return {
          beforeAnswers: Boolean(again.compareDocumentPosition(answers) & Node.DOCUMENT_POSITION_FOLLOWING),
          foundAfter: Boolean(answers.compareDocumentPosition(found) & Node.DOCUMENT_POSITION_FOLLOWING),
          color: getComputedStyle(again).backgroundColor,
          border: getComputedStyle(again).borderTopColor,
          primary: getComputedStyle(document.querySelector(".answer")).backgroundColor,
        };
      });
      assert.ok(order.beforeAnswers, "Wiggle it again comes before the answers");
      assert.ok(order.foundAfter, "found so far comes after the answers");
      if (LOOK === "faceplate") {
        // the house style keeps state colors off fills: an amber outline, an amber glyph
        assert.equal(order.border, "rgb(250, 178, 25)", "Wiggle it again is outlined in amber");
        assert.notEqual(order.color, order.primary, "and is not colored like an answer");
      } else assert.equal(order.color, "rgb(245, 158, 11)", "Wiggle it again is amber");
      await page.click("[data-action=ob-wiggle-again]");
      await page.waitForSelector(".answer:not([disabled])");
      await shot(first);
    }
    await page.click(`.answer[data-answer="${answerFor(await page.textContent(".sim-bubble"))}"]`);
    n += 1;
  }
  return n;
}

async function checkDrive() {
  await page.click("[data-action=ob-check-drive]");
  await page.click("[data-action=ob-check-yes]");
}

try {
  // ------------------------------------------------------------ a browser that can't drive a robot
  for (const [what, options] of [
    ["no Web Bluetooth (Safari, Firefox)", {}],
    ["a tablet", { userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1", hasTouch: true }],
  ]) {
    const bare = await withLook(await browser.newContext({ viewport: { width: 1366, height: 768 }, ...options }));
    if (options.userAgent) await bare.addInitScript(() => Object.defineProperty(Navigator.prototype, "bluetooth", { value: {}, configurable: true }));
    page = await bare.newPage();
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(BASE);
    await page.waitForSelector(".ob-card[data-step=welcome] .browser-warning");
    assert.equal(await page.textContent(".browser-warning-title"), "RunForge needs Chrome or Edge on a laptop or Chromebook");
    assert.match(await page.textContent(".browser-warning-why"), options.userAgent ? /Phones and tablets/ : /can't talk to a hub over Bluetooth/);
    assert.ok(await page.evaluate(() => document.querySelector(".browser-warning") === document.querySelector(".ob-welcome").firstElementChild), "first thing on the welcome");
    if (!options.userAgent) {
      await shot("00-unsupported");
      await page.click("[data-action=ob-demo]");
      await page.waitForFunction(() => window.__runforge && window.__runforge.session.state.phase === "paused", null, { timeout: 20000 });
    }
    await bare.close();
    ok(`${what}: the big red warning is at the top of the welcome as it loads${options.userAgent ? "" : ", and Try it without a robot still drives"}`);
  }

  const context = await withLook(await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true }));
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "bluetooth", { value: {}, configurable: true }));
  page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("console", (m) => m.type() === "error" && pageErrors.push(m.text()));

  // ------------------------------------------------------------ empty storage: every step, Back on each
  await page.goto(BASE + "?fake=fast");
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE + "?fake=fast");
  await onStep("welcome");
  assert.equal(await page.$("[data-action=ob-back]"), null, "nothing before the welcome");
  assert.equal(await page.$(".browser-warning"), null, "no warning in Chrome on a laptop");
  assert.deepEqual(await page.$$eval(".welcome-line", (els) => els.map((e) => e.textContent)), [
    "Drive your robot to a mission spot with the arrow keys.",
    "RunForge writes the Pybricks code to drive there again, and you iterate to perfect it.",
  ]);
  for (const [w, hgt] of [[1366, 768], [1024, 640], [1024, 768]]) {
    await page.setViewportSize({ width: w, height: hgt });
    const lines = await page.$$eval(".welcome-line", (els) =>
      els.map((e) => {
        const box = e.getBoundingClientRect();
        const card = e.closest(".ob-card").getBoundingClientRect();
        return { h: box.height, lh: parseFloat(getComputedStyle(e).lineHeight), right: e.scrollWidth + box.left, cardRight: card.right };
      }),
    );
    for (const l of lines) {
      assert.ok(l.h < l.lh * 1.5, `one line at ${w}px: ${JSON.stringify(l)}`);
      assert.ok(l.right <= l.cardRight, `inside the card at ${w}px: ${JSON.stringify(l)}`);
    }
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  assert.equal(await page.getAttribute(".ob-hero img.logo", "src"), "img/logo-512.webp");
  assert.equal(await page.textContent(".ob-hero .wordmark"), "RunForge");
  assert.equal(await page.$("canvas"), null, "no pixel art left");
  await shot("00-welcome");
  ok("empty storage: the welcome, the logo and wordmark, and its two lines, each on one line at 1366 and 1024 px");

  await page.click("[data-action=ob-connect]");
  await onStep("connect");
  assert.equal(await stepOf(), "Step 1 of 8: Connect");
  assert.deepEqual(await page.$$eval(".ob-progress li", (els) => els.map((e) => e.firstChild.textContent)), ["Connect", "Name", "Motors", "Check", "Wheel size", "Turns", "Attachments", "All set"]);
  assert.equal(await page.$$eval(".ob-progress li small", (els) => els.length), 3, "three steps can be skipped");
  await shot("01-connect");
  await back();
  await onStep("welcome");
  await page.click("[data-action=ob-connect]");
  await page.click("[data-action=ob-do-connect]");
  await onStep("name");
  assert.equal(await stepOf(), "Step 2 of 8: Name");
  assert.equal(await page.inputValue("[data-field=robot-name]"), "pretend hub");
  await back();
  await onStep("connect");
  assert.match(await page.textContent(".ob-card"), /Connected to pretend hub/);
  await page.click("[data-action=ob-next]");
  await onStep("name");
  await page.fill("[data-field=robot-name]", "Chompy");
  await page.fill("[data-field=team]", "Capybara Warriors");
  await shot("02-name");
  await page.click("[data-action=ob-name-next]");
  await onStep("motors");
  assert.equal(await stepOf(), "Step 3 of 8: Motors");
  await back();
  await onStep("name");
  assert.equal(await page.inputValue("[data-field=robot-name]"), "Chompy", "Back keeps what was typed");
  await page.click("[data-action=ob-name-next]");
  await onStep("motors");
  await shot("03-motors");
  ok("Connect, Name, Motors: step x of 8, the step names in order, Back on each, the name starts as the hub's");

  await page.click("[data-action=ob-start-motors]");
  assert.equal(await wiggleAll("04-ask"), 4);
  await onStep("check");
  assert.equal(await stepOf(), "Step 4 of 8: Check");
  assert.deepEqual(await page.$$eval(".port-chips li", (els) => els.map((e) => e.textContent)), ["ALeft wheel", "BRight wheel", "DLeft attachment", "CRight attachment"]);
  await shot("05-check");
  await back();
  await onStep("motors");
  await page.click("[data-action=ob-keep-motors]");
  await onStep("check");
  await checkDrive();
  await onStep("wheel");
  assert.equal(await stepOf(), "Step 5 of 8: Wheel size");
  assert.match(await page.textContent(".ob-skip"), /Skip for now.*If you skip: distances will be roughly right, not exact\./);
  await shot("06-wheel");
  await back();
  await onStep("check");
  await checkDrive();
  await onStep("wheel");
  ok("Motors and Check: the port letters found are shown; Back from Check keeps them, Back from Wheel size goes to Check");

  assert.equal(await page.getAttribute("[data-units=in]", "aria-pressed"), "true", "en-US: inches to start with");
  assert.match(await page.textContent("[data-action=ob-drive-500]"), /Drive 20 in/);
  await page.click("[data-units=mm]");
  assert.match(await page.textContent("[data-action=ob-drive-500]"), /Drive 500 mm/);
  assert.match(await page.textContent(".ob-list"), /tape[\s\S]*front of the robot/);
  await page.click("[data-action=ob-drive-500]");
  await page.waitForSelector("[data-field=real-mm]");
  await page.fill("[data-field=real-mm]", "492");
  await shot("07-wheel-measure");
  await page.click("[data-action=ob-use-mm]");
  assert.equal(await page.textContent("[data-value=wheel]"), "55.1 mm");
  assert.equal(await page.textContent(".result"), "Wheel size: 56 mm → 55.1 mm");
  await page.click("[data-action=ob-next]");
  await onStep("turn");
  assert.equal(await stepOf(), "Step 6 of 8: Turns");
  assert.match(await page.textContent(".ob-skip"), /arcs will be roughly right, not exact/);
  await back();
  await onStep("wheel");
  assert.match(await page.textContent(".ob-card"), /55\.1 mm \(measured\)/);
  await page.click("[data-action=ob-skip]");
  await onStep("turn");
  await shot("08-turn");
  await page.click("[data-action=ob-spin]");
  await page.waitForSelector("[data-count]");
  assert.equal(await page.textContent(".ob-card h1"), "Did it do all 4 turns?", "never measured: ask first");
  await shot("08b-turn-count");
  await page.click("[data-count=about]");
  await page.waitForSelector("[data-field=facing]");
  assert.equal(await page.textContent("[data-value=facing]"), "Back where it started");
  await page.focus("[data-field=facing]");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.textContent("[data-value=facing]"), "10° short", "arrow keys turn the dial");
  await page.click("[data-preset='-90']");
  assert.equal(await page.textContent("[data-value=facing]"), "A quarter turn short");
  assert.equal(await page.getAttribute("[data-preset='-90']", "aria-pressed"), "true");
  await page.fill("[data-field=facing-deg]", "40");
  assert.equal(await page.inputValue("[data-field=facing-way]"), "short");
  assert.equal(await page.textContent("[data-value=facing]"), "40° short", "typed: 40 short");
  await shot("08c-turn-dial");
  await page.click("[data-action=ob-use-deg]");
  await page.waitForSelector("[data-value=axle]");
  assert.equal(await page.textContent(".result"), "Wheel spacing: 112 mm → 115.2 mm", "40° short of 1440: the spacing goes up");
  await shot("08d-turn-result");
  await page.click("[data-action=ob-again]");
  await page.click("[data-action=ob-spin]");
  await page.waitForSelector("[data-field=facing]");
  assert.equal(await page.$("[data-count]"), null, "measured once: no need to ask about the 4 turns");
  await page.click("[data-preset='0']");
  await page.click("[data-action=ob-use-deg]");
  await page.waitForSelector("[data-value=axle]");
  assert.equal(await page.textContent(".ob-card h1"), "Spot on");
  assert.equal(await page.textContent(".result"), "Wheel spacing stays 115.2 mm.");
  assert.equal(await page.$(".result s, .result .was"), null, "nothing struck through or shown as a change");
  await shot("08e-turn-spot-on");
  // with the mouse: a click to the right of the center is past
  await page.click("[data-action=ob-again]");
  await page.click("[data-action=ob-spin]");
  await page.waitForSelector("[data-field=facing]");
  const dial = await (await page.$("[data-field=facing]")).boundingBox();
  await page.mouse.click(dial.x + dial.width - 12, dial.y + dial.height / 2);
  assert.equal(await page.textContent("[data-value=facing]"), "A quarter turn past");
  assert.ok(dial.width > 150, "a big dial");
  await page.click("[data-preset='0']");
  await page.click("[data-action=ob-use-deg]");
  await page.waitForSelector("[data-value=axle]");
  await page.click("[data-action=ob-next]");
  await onStep("attachments");
  assert.equal(await stepOf(), "Step 7 of 8: Attachments");
  await back();
  await onStep("turn");
  await page.click("[data-action=ob-skip]");
  await onStep("attachments");
  ok("Wheel size (in mm) and Turns measured with the dial: count question, keys, presets, typed, a click; spot on says so plainly; Back and skip keep the measurement");

  // ------------------------------------------------------------ attachments and the gear picker
  assert.match(await page.textContent(".arm-q[data-arm=left]"), /port D[\s\S]*Is an attachment on it now\?/);
  assert.match(await page.textContent(".arm-q[data-arm=right]"), /port C/);
  await shot("09-attachments");
  await page.click(".arm-q[data-arm=left] [data-action=arm-yes]");
  await page.fill("[data-field=attachment-name]", "lift arm");
  await page.selectOption("[data-field=gear-0-motor]", "12");
  await page.selectOption("[data-field=gear-0-arm]", "36");
  assert.equal(await ratio(), "the arm turns 3 times slower than the motor, and 3 times stronger");
  await shot("10-gear-one-pair");
  await page.click("[data-action=attachment-save]");
  assert.match(await page.textContent(".arm-q[data-arm=left]"), /On it now: lift arm/);
  ok("gear picker, one pair: 12 to 36 says the arm turns 3 times slower, and 3 times stronger");

  await page.click(".arm-q[data-arm=right] [data-action=arm-yes]");
  await page.fill("[data-field=attachment-name]", "claw");
  await page.selectOption("[data-field=gear-0-motor]", "12");
  await page.selectOption("[data-field=gear-0-arm]", "28");
  await page.click("[data-action=gear-add-pair]");
  await page.selectOption("[data-field=gear-1-motor]", "12");
  await page.selectOption("[data-field=gear-1-arm]", "20");
  assert.equal(await ratio(), "the arm turns 3.9 times slower than the motor, and 3.9 times stronger");
  await shot("11-gear-two-pairs");
  await page.click("[data-action=attachment-save]");
  ok("gear picker, two pairs on a shared axle: 12 to 28 then 12 to 20 says 3.9 times slower");

  await page.click("[data-action=attachment-add]");
  await page.fill("[data-field=attachment-name]", "flag");
  await page.selectOption("[data-field=gear-0-motor]", "24");
  await page.selectOption("[data-field=gear-0-arm]", "8");
  assert.equal(await ratio(), "the arm turns 3 times faster than the motor, and 3 times weaker");
  await page.click("[data-action=attachment-save]");
  assert.deepEqual(await page.$$eval(".saved-list li", (els) => els.map((e) => e.dataset.attachment)), ["lift arm", "claw", "flag"]);
  await shot("12-attachments-done");
  ok("Add another attachment, for one not on the robot now");

  await page.click("[data-action=ob-attachments-next]");
  await onStep("summary");
  assert.equal(await stepOf(), "Step 8 of 8: All set");
  await back();
  await onStep("attachments");
  await page.click("[data-action=ob-attachments-next]");
  await onStep("summary");
  const flowRows = await rows();
  assert.equal(flowRows["Robot"], "Chompy (team Capybara Warriors)");
  assert.equal(flowRows["Left wheel"], "port A, turning counterclockwise to drive forward");
  assert.equal(flowRows["Wheel size"], "55.1 mm across");
  assert.equal(flowRows["Distance between the wheels"], "115.2 mm");
  assert.equal(flowRows["Lengths in"], "millimeters");
  assert.equal(flowRows["Attachment: claw"], "gears 12 to 28, then 12 to 20: the arm turns 3.9 times slower than the motor, and 3.9 times stronger");
  assert.equal(await page.$$eval(".flag", (els) => els.length), 0, "everything was measured: no flags");
  assert.ok((await progress()).step === "summary");
  await shot("13-summary");
  await page.click("[data-action=ob-finish]");
  await page.waitForSelector("#onboarding", { state: "hidden" });
  await until("s.state.phase === 'paused'", 30000);
  let setup = await saved();
  assert.equal(setup.robotName, "Chompy");
  assert.equal(setup.hubName, "pretend hub");
  assert.deepEqual(setup.measured, { motors: true, wheel: true, axle: true });
  assert.equal(setup.units, "mm");
  assert.deepEqual(setup.savedAttachments, [
    { name: "lift arm", gears: [12, 36] },
    { name: "claw", gears: [[12, 28], [12, 20]] },
    { name: "flag", gears: [24, 8] },
  ]);
  assert.equal(await progress(), null, "the progress is cleared at the end");
  assert.equal(await page.textContent("#brand [data-value=robot-name]"), "Chompy");
  assert.equal(await page.textContent("#brand .wordmark"), "RunForge");
  assert.equal(await page.textContent("#brand .brand-team"), "Capybara Warriors");
  assert.equal(await page.getAttribute("#brand img.logo", "src"), "img/logo-128.webp");
  await shot("14-driving");
  ok("the summary, then Start driving: saved with the name, the hub's name, measured, the attachments; the header says Chompy");

  // ------------------------------------------------------------ Robot setup: Change one row
  await page.click("[data-action=robot-setup]");
  await page.waitForSelector(".ob-card[data-step=summary][data-mode=edit]");
  assert.equal(await page.$("[data-value=step-of]"), null, "Robot setup is not a step of the setup");
  await shot("15-robot-setup");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("[data-action=export]")]);
  assert.equal(download.suggestedFilename(), "runforge-setup-chompy.json");
  ok("Robot setup from the drive screen: the summary, and Save setup to a file as runforge-setup-chompy.json");

  let before = await rows();
  await page.click("[data-change=name]");
  await onStep("name");
  assert.match(await page.textContent(".ob-crumb"), /Changing: name/);
  await page.fill("[data-field=robot-name]", "Chompy Two");
  await page.click("[data-action=ob-name-next]");
  await onStep("summary");
  let after = await rows();
  assert.equal(after["Robot"], "Chompy Two (team Capybara Warriors)");
  assert.deepEqual(without(after, "Robot"), without(before, "Robot"));
  assert.equal((await saved()).robotName, "Chompy Two");
  assert.equal(await page.textContent("#brand [data-value=robot-name]"), "Chompy Two");
  ok("Change the name: only the name changes, it is saved, the header follows");

  before = after;
  await page.click("[data-change=units]");
  await onStep("units");
  assert.match(await page.textContent(".ob-crumb"), /Changing: units/);
  await page.click("[data-units=in]");
  await onStep("summary");
  after = await rows();
  assert.equal(after["Lengths in"], "inches");
  assert.equal(after["Wheel size"], "2.17 in across");
  assert.equal(after["Distance between the wheels"], "4.54 in");
  assert.equal((await saved()).units, "in");
  assert.deepEqual(without(after, "Lengths in", "Wheel size", "Distance between the wheels"), without(before, "Lengths in", "Wheel size", "Distance between the wheels"));
  ok("Change the units to inches: the summary shows the sizes in inches, saved");

  before = after;
  await page.click("[data-change=wheel]");
  await onStep("wheel");
  assert.equal(await page.$(".ob-skip"), null, "no Skip while changing one part");
  await page.click("[data-action=ob-drive-500]");
  await page.waitForSelector("[data-field=real-mm]");
  assert.match(await page.textContent(".ob-card .lead"), /asked to drive 20 in/);
  await page.fill("[data-field=real-mm]", "nineteen");
  await page.click("[data-action=ob-use-mm]");
  assert.match(await page.textContent(".field-error"), /like 19\.5 or 19 1\/2/);
  await page.fill("[data-field=real-mm]", "19 1/2");
  await shot("16a-wheel-inches");
  await page.click("[data-action=ob-use-mm]");
  await page.waitForSelector("[data-value=wheel]");
  assert.equal(await page.textContent(".result"), "Wheel size: 2.17 in → 2.11 in");
  await page.click("[data-action=ob-next]");
  await onStep("summary");
  after = await rows();
  assert.equal(after["Wheel size"], "2.11 in across");
  assert.equal((await saved()).drive.wheelDiameter, 53.7);
  assert.deepEqual(without(after, "Wheel size"), without(before, "Wheel size"));
  ok(`Change the wheel size in inches, 19 1/2 typed: ${before["Wheel size"]} -> ${after["Wheel size"]}, nothing else changes`);

  before = after;
  await page.click("[data-change=attachments][data-name=claw]");
  await onStep("attachments");
  assert.equal(await page.inputValue("[data-field=attachment-name]"), "claw");
  assert.equal(await page.inputValue("[data-field=gear-1-arm]"), "20");
  await page.selectOption("[data-field=gear-1-arm]", "12");
  assert.equal(await ratio(), "the arm turns 2.3 times slower than the motor, and 2.3 times stronger");
  await shot("16-change-attachment");
  await page.click("[data-action=attachment-save]");
  await onStep("summary");
  after = await rows();
  assert.equal(after["Attachment: claw"], "gears 12 to 28, then 12 to 12: the arm turns 2.3 times slower than the motor, and 2.3 times stronger");
  assert.deepEqual(without(after, "Attachment: claw"), without(before, "Attachment: claw"));
  await page.click("[data-change=attachments][data-name=flag]");
  await page.click("[data-action=attachment-delete]");
  await onStep("summary");
  assert.deepEqual((await saved()).savedAttachments.map((a) => a.name), ["lift arm", "claw"]);
  ok("Change an attachment's gears with the picker, and delete one: the other rows stay");

  before = await rows();
  await page.click("[data-change=wheel]");
  await onStep("wheel");
  await back();
  await onStep("summary");
  assert.deepEqual(await rows(), before);
  await page.click("[data-action=ob-leave]");
  await page.waitForSelector("#onboarding", { state: "hidden" });
  ok("Back from a Change goes back to the summary; Back to driving closes it");

  // ------------------------------------------------------------ motor keys: the same gear picker
  await until("s.state.phase === 'paused' || s.state.phase === 'ready'", 30000);
  await page.keyboard.press("m");
  await page.waitForSelector("#controls[data-keys=motor]");
  await page.selectOption(".motor-card[data-motor=C] .gears-select", "__add");
  await page.waitForSelector("dialog[open] .gear-picker");
  assert.equal(await page.$("dialog[open] input.mono"), null, "no bracket typing");
  await page.fill("dialog[open] [data-field=attachment-name]", "hook");
  await page.selectOption("dialog[open] [data-field=gear-0-motor]", "12");
  await page.selectOption("dialog[open] [data-field=gear-0-arm]", "24");
  await shot("17-motor-keys-add");
  await page.click("dialog[open] [data-action=attachment-save]");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("runforge.setup.v1")).savedAttachments.some((a) => a.name === "hook"));
  assert.deepEqual((await saved()).savedAttachments.at(-1), { name: "hook", gears: [12, 24] });
  await page.keyboard.press("m");
  ok("motor keys' Add an attachment uses the same gear picker: hook, 12 to 24");

  // ------------------------------------------------------------ a saved setup: straight to driving
  await page.reload();
  await until("s.state.phase === 'disconnected'");
  assert.ok(await page.isHidden("#onboarding"));
  assert.equal(await page.textContent("#brand [data-value=robot-name]"), "Chompy Two");
  ok("a saved setup goes straight to driving, the robot's name at the top");

  // ------------------------------------------------------------ a hub with a different name
  await hubCalled("Other hub");
  await page.click("[data-action=connect]");
  await page.waitForSelector("dialog.which-robot[open]");
  assert.match(await page.textContent("dialog.which-robot"), /You picked Other hub\. Chompy Two was set up on pretend hub\./);
  assert.equal(await page.evaluate(() => window.__runforge.hub.running), false, "nothing was sent to the hub yet");
  await shot("18-which-robot");
  await page.click("[data-action=hub-same-robot]");
  await until("s.state.phase === 'paused'", 30000);
  assert.equal((await saved()).hubName, "Other hub");
  ok("a hub with another name asks first; Same robot, renamed keeps the setup with the new hub name, then drives");

  await page.reload();
  await until("s.state.phase === 'disconnected'");
  await page.click("[data-action=settings]"); // Smooth arcs on: a preference, not part of the robot
  await page.click(".switch-row");
  assert.equal(await page.getAttribute("[data-units-choice=in]", "aria-pressed"), "true");
  await page.click("[data-units-choice=mm]");
  await page.click("[data-action=settings-close]");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  setup = await saved();
  assert.equal(setup.arcs, true);
  assert.equal(setup.units, "mm", "the settings' Lengths switch saves the units");
  await hubCalled("Third hub");
  await page.click("[data-action=connect]");
  await page.waitForSelector("dialog.which-robot[open]");
  await page.click("[data-action=hub-new-robot]");
  await onStep("name");
  assert.equal(await page.inputValue("[data-field=robot-name]"), "Third hub");
  assert.equal(await stepOf(), "Step 2 of 8: Name");
  assert.equal(await page.evaluate(() => window.__runforge.onboarding.draft.arcs), true, "the new robot keeps the Smooth arcs setting");
  await page.click("[data-action=ob-leave]");
  await page.waitForSelector("#onboarding", { state: "hidden" });
  assert.deepEqual(await saved(), setup, "leaving it keeps the saved setup as it was");
  ok("Set up this one starts the setup with that hub (at the name), keeping Smooth arcs on; Back to driving leaves the saved setup alone");

  // ?demo never asks, and doesn't touch the saved setup
  const demo = await context.newPage();
  demo.on("pageerror", (e) => pageErrors.push(e.message));
  await demo.goto(BASE + "?demo=fast");
  await demo.waitForFunction(() => window.__runforge && window.__runforge.session.state.phase === "paused", null, { timeout: 15000 });
  assert.equal(await demo.$("dialog[open]"), null);
  await demo.close();
  assert.deepEqual(await saved(), setup);
  ok("?demo (the pretend hub) never asks which robot and leaves the setup alone");

  // ------------------------------------------------------------ Set up a different robot
  await page.click("[data-action=robot-setup]");
  await page.click("[data-action=different-robot]");
  await page.waitForSelector("dialog[open]");
  assert.match(await page.textContent("dialog[open]"), /Set up a different robot\?[\s\S]*forgets everything about Chompy Two/);
  await shot("19-different-robot");
  await page.click("dialog[open] .dialog-actions .btn:not(.danger)");
  await page.waitForSelector("dialog[open]", { state: "detached" });
  assert.deepEqual(await saved(), setup, "Cancel keeps it");
  await page.click("[data-action=different-robot]");
  await page.click("dialog[open] .btn.danger");
  await onStep("welcome");
  assert.equal(await saved(), null);
  assert.equal(await progress(), null);
  ok("Set up a different robot asks first; Cancel keeps the setup, yes forgets it and the welcome comes back");

  // ------------------------------------------------------------ skip paths, and a reload mid-setup
  await page.click("[data-action=ob-connect]");
  await page.click("[data-action=ob-do-connect]");
  await onStep("name");
  await page.fill("[data-field=robot-name]", "Skippy");
  await page.click("[data-action=ob-name-next]");
  await page.click("[data-action=ob-start-motors]");
  await wiggleAll();
  await checkDrive();
  await onStep("wheel");
  assert.equal((await progress()).step, "wheel");
  await page.reload();
  await onStep("carry");
  assert.equal(await page.textContent(".ob-card h1"), "Carry on setting up Skippy?");
  assert.match(await page.textContent(".ob-card"), /step 5 of 8: Wheel size[\s\S]*connect the hub again/);
  await shot("20-carry-on");
  await page.click("[data-action=ob-carry-on]");
  await onStep("connect");
  assert.match(await page.textContent(".ob-card h1"), /Connect the hub again/);
  await page.click("[data-action=ob-do-connect]");
  await onStep("wheel");
  assert.equal(await stepOf(), "Step 5 of 8: Wheel size");
  ok("a reload mid-setup: Carry on setting up Skippy?, connect again, back at the same step");

  await page.click("[data-action=ob-skip]");
  await onStep("turn");
  await page.click("[data-action=ob-skip]");
  await onStep("attachments");
  await page.click("[data-action=ob-skip]");
  await onStep("summary");
  assert.match(await page.textContent("[data-flag=wheel]"), /not measured yet: distances will be roughly right, not exact/);
  assert.match(await page.textContent("[data-flag=axle]"), /not measured yet: arcs will be roughly right, not exact/);
  assert.equal(await page.$$eval(".summary-list li.flagged", (els) => els.length), 2);
  await shot("21-summary-skipped");
  await page.click("[data-action=ob-finish]");
  await page.waitForSelector("#onboarding", { state: "hidden" });
  setup = await saved();
  assert.deepEqual(setup.measured, { motors: true, wheel: false, axle: false });
  assert.equal(setup.drive.wheelDiameter, 56);
  ok("skipping Wheel size, Turns and Attachments: the summary flags the two sizes, the setup says not measured");

  // Start again from a half-done setup
  await page.evaluate(() => {
    localStorage.removeItem("runforge.setup.v1");
    localStorage.setItem("runforge.setup-progress.v1", JSON.stringify({ step: "name", draft: { robotName: "Halfway" } }));
  });
  await page.reload();
  await onStep("carry");
  assert.equal(await page.textContent(".ob-card h1"), "Carry on setting up Halfway?");
  await page.click("[data-action=ob-start-again]");
  await onStep("welcome");
  assert.equal(await progress(), null);
  ok("Start again throws the half-done setup away");

  assert.deepEqual(pageErrors, [], "no errors on the page");
  ok("no errors on the page");
  console.log(`\nall ${step} checks passed; screenshots in ${SHOTS}`);
} catch (e) {
  console.error(`\nnot ok ${step + 1}: ${e.stack || e.message}`);
  if (pageErrors.length) console.error("page errors:\n" + pageErrors.join("\n"));
  try {
    await page?.screenshot({ path: join(SHOTS, "setup-failure.png") });
  } catch {
    // no screenshot then
  }
  await browser.close();
  process.exit(1);
}
await browser.close();
