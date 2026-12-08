// Screenshots of the main screens, for a design review (DESIGN.md, "The look"). Not a test:
// it only drives the app and saves pictures.
//
//   SHOTS_DIR=/tmp/shots BASE_URL=http://localhost:8000/ node tests/web/e2e/screens.mjs
//
// Saves <screen>-<w>x<h>.png at 1440x900 and 1366x768.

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
const SHOTS = process.env.SHOTS_DIR || join(tmpdir(), "runforge-screens");
const SIZES = [
  [1440, 900],
  [1366, 768],
];
mkdirSync(SHOTS, { recursive: true });

const browser = process.env.PLAYWRIGHT_WS_ENDPOINT ? await playwright.chromium.connect(process.env.PLAYWRIGHT_WS_ENDPOINT) : await playwright.chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "bluetooth", { value: {}, configurable: true }));
const page = await context.newPage();
await page.emulateMedia({ reducedMotion: "reduce" });

async function shot(name) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `${name}-${w}x${h}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log("shot", name);
}
const until = (expr, timeout = 30000) =>
  page.waitForFunction(`(() => { const r = window.__runforge; const s = r && r.session; return Boolean(s) && (${expr}); })()`, null, { timeout });
const onStep = (name) => page.waitForSelector(`#onboarding:not([hidden]) .ob-card[data-step="${name}"]`, { timeout: 20000 });
const session = (expr) => page.evaluate(`(() => { const s = window.__runforge.session; return ${expr}; })()`);

function answerFor(text) {
  const m = /(LEFT|RIGHT) (wheel rolled (FORWARD|BACKWARD)|attachment arm moved)/.exec(text);
  if (!m) return "nothing";
  if (m[2].startsWith("attachment")) return `attachment-${m[1].toLowerCase()}`;
  return `${m[1].toLowerCase()}-${m[3] === "FORWARD" ? "forward" : "backward"}`;
}

try {
  await page.goto(BASE + "?fake=fast");
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE + "?fake=fast");
  await onStep("welcome");
  await shot("01-welcome");

  await page.click("[data-action=ob-connect]");
  await page.click("[data-action=ob-do-connect]");
  await onStep("name");
  await page.fill("[data-field=robot-name]", "Chompy");
  await page.fill("[data-field=team]", "Capybara Warriors");
  await page.click("[data-action=ob-name-next]");
  await page.click("[data-action=ob-start-motors]");
  let n = 0;
  for (;;) {
    const next = await page.waitForSelector(".answer:not([disabled]), [data-action=ob-check-drive]", { timeout: 20000 });
    if ((await next.getAttribute("data-action")) === "ob-check-drive") break;
    if (n === 1) await shot("02-setup-wiggle");
    await page.click(`.answer[data-answer="${answerFor(await page.textContent(".sim-bubble"))}"]`);
    n += 1;
  }
  await page.click("[data-action=ob-check-drive]");
  await page.click("[data-action=ob-check-yes]");
  await onStep("wheel");
  await page.click("[data-action=ob-skip]");
  await onStep("turn");
  await page.click("[data-action=ob-spin]");
  await page.click("[data-count=about]");
  await page.click("[data-preset='-90']");
  await page.fill("[data-field=facing-deg]", "40");
  await shot("03-turn-dial");
  await page.click("[data-action=ob-use-deg]");
  await page.click("[data-action=ob-next]");
  await onStep("attachments");
  await page.click(".arm-q[data-arm=left] [data-action=arm-yes]");
  await page.fill("[data-field=attachment-name]", "lift arm");
  await page.click("[data-action=attachment-save]");
  await page.click("[data-action=ob-attachments-next]");
  await onStep("summary");
  await shot("04-summary");
  await page.click("[data-action=ob-finish]");
  await page.waitForSelector("#onboarding", { state: "hidden" });

  // The drive screen at normal speed, so a moving line can be caught.
  await page.goto(BASE + "?fake");
  await page.waitForSelector("#onboarding", { state: "hidden" });
  if (await page.isVisible("[data-action=connect]")) await page.click("[data-action=connect]");
  if (await page.isVisible("[data-action=hub-same-robot]")) await page.click("[data-action=hub-same-robot]");
  await until("s.state.phase === 'paused'");
  await shot("05-drive-empty");

  await page.keyboard.press("4");
  for (const key of ["ArrowUp", "ArrowUp", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowUp", "ArrowLeft", "ArrowUp"]) {
    await page.keyboard.press(key);
    await until("!s.state.jog.busy && !s.state.jog.waiting");
  }
  await page.evaluate(() => window.__runforge.session.note("to the crane"));
  await until("s.stage() === 'plotting'");
  await shot("06-plotting");

  await page.keyboard.press("Enter"); // Finish
  await until("s.stage() === 'released'");
  await shot("07-carry-back");

  await page.keyboard.press("Enter"); // Run
  await until("s.state.phase === 'driving' && s.state.debug && s.state.debug.cursor >= 1");
  await shot("08-running");
  await until("s.stage() === 'plotting'", 60000);
  await page.keyboard.press("Enter"); // Finish
  await until("s.stage() === 'released'");

  await session("s.toggleBreak(3)");
  await page.keyboard.press("Enter"); // Run, to the breakpoint
  await until("s.stage() === 'paused'", 60000);
  await shot("09-paused");

  await page.click("[data-action=copy]");
  await page.waitForSelector("dialog.copy-dialog[open]");
  await shot("10-copy");
  await page.keyboard.press("Escape");

  await page.click("[data-action=settings]");
  await page.waitForSelector("dialog.settings[open]");
  await shot("11-settings");

  // Smooth arcs on, still paused (the Run as choice in the code panel, p in the keys), then
  // motor keys.
  await page.click("[data-field=arcs]");
  await page.click("[data-action=settings-close]");
  await until("s.config.arcs && s.stage() === 'paused'");
  await shot("12-arcs-on");
  await page.keyboard.press("m");
  await until("s.state.keys === 'motor'");
  await page.keyboard.press("ArrowUp");
  await until("!s.state.jog.busy && !s.state.jog.waiting");
  await shot("13-motor-keys");
} finally {
  await browser.close();
}
