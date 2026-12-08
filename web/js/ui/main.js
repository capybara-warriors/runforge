// The page: picks the hub (real, or pretend for ?demo / ?fake), makes the Session, and
// redraws the screen from session.state on every "change".
//
//   ?demo        pretend hub, a ready-made setup, straight into driving; the demo keeps
//                its own setup and program (under "runforge.demo:" keys), so nothing is
//                saved over this browser's real setup or program, and a reload keeps the
//                demo's settings (Smooth arcs) and code
//   ?fake        the pretend hub everywhere (onboarding too), real localStorage
//   ?fake=fast   the same, 20x faster (the end-to-end tests)

import "./theme.js"; // first: the page gets its colours before anything draws
import { INTERNAL_NAMES, simulate } from "../core/codegen.js";
import * as configStore from "../core/config.js";
import { lineMotion } from "../core/lines.js";
import { unitsOf } from "../core/units.js";
import { RUN_SPEED, STEPS, Session } from "../core/session.js";
import { WebBluetoothHub } from "../hub/ble.js";
import { HubError } from "../hub/errors.js";
import { FakeHub } from "../hub/fake.js";
import { Banner } from "./banner.js";
import { CodePanel } from "./codepanel.js";
import { Controls } from "./controls.js";
import { openCopy } from "./copy.js";
import { anyDialogOpen, ask, confirmBox, openDialog, toast } from "./dialogs.js";
import { $, fill, h, icon, pickFile, setText, show } from "./dom.js";
import { HubGate } from "./hubgate.js";
import { installKeys } from "./keys.js";
import { MapView, poseText } from "./map.js";
import { Onboarding, connectHelp } from "./onboarding.js";
import { miniPixels, pixelCanvas, spritePixels, titlePixels } from "./pixelart.js";
import { openSettings } from "./settings.js";
import { openSong } from "./song.js";

// ---------------------------------------------------------------- mode, hub, storage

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
  removeItem(k) {
    this.map.delete(k);
  }
}

// The demo's own corner of localStorage: the same keys with "runforge.demo:" in front.
class PrefixedStorage {
  constructor(storage, prefix) {
    this.storage = storage;
    this.prefix = prefix;
  }
  getItem(k) {
    return this.storage.getItem(this.prefix + k);
  }
  setItem(k, v) {
    this.storage.setItem(this.prefix + k, v);
  }
  removeItem(k) {
    this.storage.removeItem(this.prefix + k);
  }
}

function browserStorage() {
  try {
    const s = window.localStorage;
    s.setItem("runforge.probe", "1");
    s.removeItem("runforge.probe");
    return s;
  } catch {
    return new MemoryStorage(); // storage switched off: this visit only
  }
}

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const FAKE = DEMO || params.has("fake");
const FAST = params.get("fake") === "fast" || params.get("demo") === "fast";

const hub = FAKE ? new FakeHub({ delayScale: FAST ? 0.05 : 1 }) : new WebBluetoothHub();
const gate = new HubGate(hub);
const storage = DEMO ? new PrefixedStorage(browserStorage(), "runforge.demo:") : browserStorage();

let config = DEMO ? configStore.load(storage) || demoConfig() : configStore.load(storage);
const firstRun = !config;
const bootErrors = config ? configStore.validate(config).errors : [];
const session = new Session({ config: config || configStore.defaults(), storage });
config = session.config;

function demoConfig() {
  const cfg = configStore.defaults();
  cfg.team = "Demo";
  cfg.savedAttachments = [{ name: "lift arm", gears: [12, 36] }];
  return cfg;
}

// ---------------------------------------------------------------- UI state

const ui = {
  errorsSeen: 0,
  errorsLast: null,
  lastKey: null, // "move" after an arrow key: only those changes flash in the code
  prevSteps: null, // the step code as last drawn, to see what an arrow key changed
  flash: null, // { lines, nums, until }: what the arrow keys just changed
  flashes: 0, // how many times a line has flashed (the tests read it)
  switchedSeen: undefined, // the session.switchedToSteps already said
  fitEpoch: 0, // the map starts its zoom over when this changes (Back to start, Clear run)
  hadDebug: false,
};
const reducedMotion = () => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

// ---------------------------------------------------------------- the page

const root = $("#app");
const brand = $("#brand");
const banner = new Banner($("#banner"), { onConnect: () => connect(), onReconnect: () => reconnect() });
const map = new MapView($("#map"));
const readout = $("#readout");
const messages = $("#hub-messages");
const hasSetup = () => !DEMO && Boolean(storage.getItem(configStore.SETUP_KEY));
const onboarding = new Onboarding($("#onboarding"), {
  gate,
  hub,
  session,
  storage,
  config: () => session.config,
  hasSetup,
  save: (cfg) => saveConfig(cfg),
  finish: (cfg) => finishSetup(cfg),
  cancel: () => render(),
  demo: () => (location.href = "?demo"),
  importFile: () => importSetup(true),
  differentRobot: () => differentRobot(),
});

// The header: the team's pixel art, RUNFORGE, the team name small, and the robot's name.
function drawBrand() {
  const cfg = session.config;
  const team = cfg.team && cfg.team !== "My Team" ? cfg.team : "";
  const name = configStore.robotName(cfg);
  fill(
    brand,
    pixelCanvas(spritePixels(), 2, "The Capybara Warrior"),
    h("div", { class: "brand-words" }, pixelCanvas(titlePixels("RUNFORGE"), 3, "RunForge"), team && pixelCanvas(miniPixels(team), 2, team)),
    h("div", { class: "brand-robot", "data-value": "robot-name", title: "The robot" }, name),
  );
  brand.dataset.team = team;
  brand.dataset.robot = name;
}

const setupBtn = h("button", { type: "button", class: "btn small top-btn", "data-action": "robot-setup", title: "The robot's name, motors, sizes and attachments", onclick: () => robotSetup() }, icon("robot", 20), "Robot setup");
const settingsBtn = h("button", { type: "button", class: "icon-button", "data-action": "settings", "aria-label": "Settings", title: "Settings", onclick: () => settings() }, icon("gear", 26));
const menuBtn = h("button", { type: "button", class: "icon-button", "data-action": "menu", "aria-label": "More", "aria-haspopup": "true", "aria-expanded": "false", title: "More", onclick: () => toggleMenu() }, icon("menu", 26));
const menu = h(
  "div",
  { class: "menu", role: "menu", hidden: true },
  h("button", { type: "button", role: "menuitem", class: "menu-item", "data-action": "disconnect", onclick: () => (toggleMenu(false), session.disconnect()) }, "Disconnect the hub"),
  h("button", { type: "button", role: "menuitem", class: "menu-item", "data-action": "song", onclick: () => (toggleMenu(false), openSong(session)) }, "Song"),
  DEMO && h("a", { role: "menuitem", class: "menu-item", href: "./" }, "Leave the demo"),
);
function toggleMenu(open = menu.hidden) {
  menu.hidden = !open;
  menuBtn.setAttribute("aria-expanded", String(open));
  if (open) menu.querySelector(".menu-item")?.focus();
}
document.addEventListener("pointerdown", (e) => {
  if (!menu.hidden && !menu.contains(e.target) && !menuBtn.contains(e.target)) toggleMenu(false);
});
menu.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    toggleMenu(false);
    menuBtn.focus();
  }
});
$("#top-actions").append(
  FAKE ? h("span", { class: "badge", title: "No real robot: a pretend one stands in" }, icon("robot", 18), DEMO ? "Demo · pretend robot" : "Pretend robot") : "",
  setupBtn,
  settingsBtn,
  h("div", { class: "menu-wrap" }, menuBtn, menu),
);

// ---------------------------------------------------------------- actions

const hasArms = () => Boolean(session.config.attachments?.left || session.config.attachments?.right);
const lineMoving = () => {
  const d = session.state.debug;
  return Boolean(d && (d.status === "running" || d.status === "starting"));
};
// The code on screen: the step code, or the smooth arcs when arcs are on and picked.
const kindNow = () => (session.config.arcs && session.state.kind === "arc" ? "arc" : "steps");

async function connect() {
  const ok = await session.connect(gate);
  if (!ok) useHubMessage();
}

async function reconnect() {
  const ok = await session.reconnect();
  if (!ok) useHubMessage();
}

// The session has one fixed sentence per failure; when the hub said something more
// precise ("Bluetooth is switched off"), show that instead.
function useHubMessage() {
  const e = gate.lastConnectError;
  if (e && (e.code === "cancelled" || e.code === "unsupported")) {
    session.state.message = connectHelp(e);
    render();
  }
}

// How far Up / Down moves a number in the number field: the step size for distances and
// turns, round steps for the rest. It changes the field, not the robot.
function nudgeSize(unit) {
  const [mm, deg] = STEPS[session.state.stepIndex] || STEPS[0];
  return { mm, deg, speed: 10, ms: 100 }[unit] || 1;
}

const actions = {
  move(dir) {
    ui.lastKey = "move";
    return session.move(dir);
  },
  setStep: (i) => session.setStep(i),
  stepBy: (d) => session.stepBy(d),
  undo() {
    ui.lastKey = "undo";
    return session.undo();
  },
  async note() {
    ui.lastKey = "note";
    if (kindNow() === "arc") return toast("Notes go in the Steps. Press s to see them.");
    if (lineMoving()) return toast("Wait until the robot stops, then add the note.");
    const at = codePanel.noteLine();
    const label = at === null ? "A note for the code, where the robot is now" : `A note for the code, above line ${at + 1}`;
    const text = await ask({ title: "Add a note", label, placeholder: "lined up with the bridge", okLabel: "Add note", emptyOk: false });
    if (text !== null) session.note(text.trim(), at);
    render();
  },
  async mark() {
    if (!session.config.arcs) return;
    ui.lastKey = "mark";
    if (session.state.phase !== "paused") return session.mark("");
    const number = session.code("steps", INTERNAL_NAMES).filter((l) => /^#\s*spot \d+/.test(l.trim())).length + 1;
    const name = await ask({ title: `Must-hit spot ${number}`, label: "Name it (or just press Enter)", placeholder: "the lever", okLabel: "Mark it" });
    if (name !== null) session.mark(name);
  },
  // Enter: one rule. Live and away from the launch spot it means Finish (or Continue,
  // paused part-way); released, or live on the launch spot, it means Run.
  main() {
    const primary = session.primary();
    if (primary === "finish") return actions.finish();
    if (primary === "run" || primary === "continue") return actions.go();
    return undefined;
  },
  async go() {
    if (!canGo()) return;
    await session.go();
    render();
  },
  async step() {
    if (!canStep()) return;
    await session.step();
    render();
  },
  // x: only while a run can move the robot (the Stop button is on screen then).
  stop: () => (["running", "sending"].includes(session.stage()) ? session.stop() : undefined),
  // Finish (Enter at the end, f at a pause): the robot lets go, to be carried back.
  async finish() {
    if (!canFinish()) return;
    codePanel.clearSelection();
    await session.finish();
    render();
  },
  // Clear run (n): empty the code, after asking. Not while the robot is moving.
  async clearRun() {
    if (!session.code("steps").length) return;
    if (session.canStop() || lineMoving()) return toast("Wait until the robot stops, then clear the run.");
    const ok = await confirmBox({ title: "Clear this run?", text: "This empties the code. The robot's setup stays.", okLabel: "Clear run", danger: true });
    if (!ok) return;
    codePanel.clearSelection();
    await session.startOver();
    render();
  },
  copy() {
    if (!session.code(kindNow()).length) {
      toast("Drive first: then there's code to copy.");
      return;
    }
    openCopy(session, { kind: kindNow() });
  },
  setKeys(keys) {
    if (keys === "motor" && !hasArms()) return;
    session.setKeys(keys);
    if (keys === "motor") {
      const side = session.state.motor === "D" ? "left" : "right";
      if (!session.config.attachments?.[side]) session.pickMotor(side === "left" ? "C" : "D");
    }
  },
  toggleKeys() {
    actions.setKeys(session.state.keys === "drive" ? "motor" : "drive");
  },
  pickMotor: (port) => session.pickMotor(port),
  putOn(port, name) {
    const att = name ? (session.config.savedAttachments || []).find((a) => a.name === name) : null;
    session.putOn(port, att || null);
    render();
  },
  addAttachment(port, name, gears) {
    session.pickMotor(port);
    session.addAttachment(name, gears);
  },
  setTab(kind) {
    if (!session.config.arcs) return;
    session.setKind(kind === "arc" ? "arc" : "steps"); // away from the start it goes back to the start by itself
    render();
  },
  // the code panel's lines
  toggleBreak: (i) => (session.toggleBreak(i, kindNow()), render()),
  numbers: (i) => session.numbers(i),
  canChange: (i, what) => session.canChange(i, what),
  setNumber(i, n, text) {
    ui.lastKey = "edit";
    return session.setNumber(i, n, text);
  },
  nudgeSize,
  deleteLine(i) {
    ui.lastKey = "edit";
    return session.deleteLine(i);
  },
  changed: () => render(),
};

// Run (or Continue) and Step: released, on the launch spot or paused part-way, with
// some code to run. Never at the end of the code: that is Finish.
function canGo() {
  const stage = session.stage();
  if (!gate.connected || !session.code(kindNow()).length) return false;
  return stage === "released" || stage === "start" || stage === "paused";
}

// Step also works while a line is moving: it means "pause after this line".
function canStep() {
  return canGo() || session.stage() === "running";
}

// Finish: live and away from the launch spot, with nothing moving under a run.
function canFinish() {
  const stage = session.stage();
  return stage === "paused" || stage === "plotting";
}

// ---------------------------------------------------------------- setup and settings

function saveConfig(cfg) {
  try {
    configStore.save(storage, cfg);
  } catch (e) {
    toast(`Couldn't save the setup in this browser: ${e.message}`, "warn");
  }
  session.setConfig(cfg);
  if (!(cfg.attachments.left || cfg.attachments.right) && session.state.keys === "motor") session.setKeys("drive");
  drawBrand();
  render();
}

session.on("config", (cfg) => saveConfig(cfg));

// Before the program goes to a hub: is it the robot this setup is for? A hub with a
// different Bluetooth name asks first. The pretend robot in ?demo never asks.
gate.check = async (name) => {
  if (DEMO || onboarding.open || !hasSetup()) return;
  const saved = session.config.hubName;
  if (!saved) {
    if (name) saveConfig({ ...session.config, hubName: name }); // an older setup: learn the name
    return;
  }
  if (!name || name === saved) return;
  const answer = await whichRobot(saved, name);
  if (answer === "same") {
    saveConfig({ ...session.config, hubName: name });
    toast(`${configStore.robotName(session.config)} now connects as ${name}.`, "ok");
    return;
  }
  if (answer === "new") {
    setTimeout(() => onboarding.setUpThisOne(), 0);
    throw new HubError("cancelled", `Set up ${name} first.`);
  }
  try {
    await hub.disconnect();
  } catch {
    // gone already
  }
  throw new HubError("cancelled", "Connect again, then say which robot this is.");
};

// "Same robot, renamed" | "Set up this one" | null (closed).
function whichRobot(saved, name) {
  const robot = configStore.robotName(session.config);
  const d = openDialog({
    title: "A different hub",
    className: "small which-robot",
    content: [
      h("p", { class: "lead" }, "You picked ", h("strong", {}, name), `. ${robot} was set up on `, h("strong", {}, saved), "."),
      h("p", { class: "hint" }, "Renamed the hub, or swapped it? Then it's the same robot. A whole other robot needs its own setup."),
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { type: "button", class: "btn", "data-action": "hub-new-robot", onclick: () => d.close("new") }, "Set up this one"),
        h("button", { type: "button", class: "btn primary", "data-action": "hub-same-robot", onclick: () => d.close("same") }, `Same robot, renamed`),
      ),
    ],
  });
  d.dialog.querySelector("[data-action=hub-same-robot]").focus();
  return d.closed.then((v) => v || null);
}

function robotSetup(errors = []) {
  toggleMenu(false);
  onboarding.openSetup({ errors });
}

// Forget this robot (asked first, on the Robot setup screen): the setup and any
// half-done setup go; the code stays.
async function differentRobot() {
  try {
    storage.removeItem(configStore.SETUP_KEY);
    configStore.clearProgress(storage);
  } catch {
    // nothing saved
  }
  await session.disconnect();
  session.setConfig(configStore.defaults());
  drawBrand();
  render();
  onboarding.start();
}

async function finishSetup(cfg) {
  saveConfig(cfg);
  gate.closed = false;
  await connect(); // a hub that is still connected stays so: this only sends the program
}

async function importSetup(fromWelcome = false) {
  const text = await pickFile();
  if (text === null) return;
  try {
    const cfg = configStore.importText(text);
    saveConfig(cfg);
    try {
      configStore.clearProgress(storage);
    } catch {
      // nothing saved
    }
    if (fromWelcome) await onboarding.close();
    toast("Setup loaded. Press Connect to drive.", "ok");
  } catch (e) {
    toast(e.message, "warn");
  }
}

function settings(errors = []) {
  openSettings({ config: () => session.config, save: saveConfig, robotSetup: () => robotSetup() }, { errors });
}

// ---------------------------------------------------------------- drawing

// The must-hit spots: the "# spot N" notes in the step code, where the robot is there.
function pinsOf(lines, sim) {
  const pins = [];
  lines.forEach((line, i) => {
    const m = /^#\s*spot (\d+)(?::\s*(.*))?$/.exec(line.trim());
    if (m) pins.push({ number: Number(m[1]), name: m[2] || "", pose: (i ? sim.lineEnds[i - 1] : null) || [0, 0, 0] });
  });
  return pins;
}

// Where the map robot is: wherever the code has got to, and nowhere else. On START facing
// ahead with no program on the hub (before the first key, after Stop, Back to start or
// Clear run) and while the code is being sent; else at the end of the line moving now, or
// of the line before the cursor. (While a line moves, driveRobot() moves it along the line.)
function robotPose(sim, d) {
  if (!d || d.status === "starting") return [0, 0, 0];
  const i = d.current !== null && d.current !== undefined ? d.current : d.cursor - 1;
  if (i < 0 || !sim.lineEnds.length) return [0, 0, 0];
  return sim.lineEnds[Math.min(i, sim.lineEnds.length - 1)];
}

// The toolbar for the stage the session is in (see session.stage()): only the buttons
// that can act now are on screen, and Enter is the primary one.
function toolsFor(stage, count, connected) {
  const code = count > 0;
  const run = (label, title) => ({ label, title, enabled: canGo(), primary: true });
  switch (stage) {
    case "released":
    case "start":
      return { run: run("Run", "Run from the launch spot"), step: { enabled: canStep() } };
    case "paused":
      return { run: run("Continue", `Carry on from line ${(session.state.debug?.cursor ?? 0) + 1}`), step: { enabled: canStep() }, finish: { enabled: true, primary: false } };
    case "plotting":
      return { finish: { enabled: true, primary: true } };
    case "sending":
      return { stop: { enabled: true } };
    case "running":
      return { step: { enabled: true, title: "Pause after this line" }, stop: { enabled: true } };
    case "ending":
      return { run: { label: "Run", title: "Run from the launch spot", enabled: false } };
    default:
      return { run: { label: "Run", title: connected ? "Run from the launch spot" : "Connect the hub to run", enabled: false }, step: { enabled: false } };
  }
}

// The key hints: what the keys do right now, short, each a button that does what its
// key does. [{ keys: [[cap, action, name]], words }]
const key = (cap, action, name = cap) => [cap, action, name];
function keyHints(stage, motorKeys, count) {
  const arcs = session.config.arcs;
  const code = count > 0;
  const go = (dir) => () => actions.move(dir);
  let arrows = motorKeys
    ? [{ keys: [key("←", go("left"), "Left"), key("→", go("right"), "Right")], words: "pick a motor" }, { keys: [key("↑", go("forward"), "Up"), key("↓", go("back"), "Down")], words: "turn it" }]
    : [{ keys: [key("↑", go("forward"), "Up"), key("↓", go("back"), "Down")], words: stage === "paused" ? "nudge" : "drive" }, { keys: [key("←", go("left"), "Left"), key("→", go("right"), "Right")], words: "turn" }];
  if (kindNow() === "arc" && stage === "paused") arrows = []; // the middle of an arcs run: the arrows change the Steps
  const one = (cap, action, words, name) => ({ keys: [key(cap, action, name)], words });
  const enter = (words) => one("Enter", () => actions.main(), words);
  const space = (words) => one("Space", () => actions.step(), words);
  const extras = [
    one("u", () => actions.undo(), "undo"),
    one("#", () => actions.note(), "note"),
    arcs && kindNow() === "steps" && !motorKeys && one("p", () => actions.mark(), "spot"),
    hasArms() && one("m", () => actions.toggleKeys(), motorKeys ? "drive keys" : "motor keys"),
  ];
  const runAs = arcs && { keys: [key("s", () => actions.setTab("steps")), key("a", () => actions.setTab("arc"))], words: "run as" };
  let hints;
  switch (stage) {
    case "released":
      hints = [code && enter("run"), code && space("one line"), ...arrows, code && one("c", () => actions.copy(), "copy"), code && one("n", () => actions.clearRun(), "clear"), runAs];
      break;
    case "start":
      hints = [code && enter("run"), code && space("one line"), ...arrows, ...extras, runAs];
      break;
    case "paused":
      hints = [enter("continue"), space("one line"), one("f", () => actions.finish(), "finish"), ...arrows, ...extras, runAs];
      break;
    case "plotting":
      hints = [enter("finish"), ...arrows, ...extras, runAs];
      break;
    case "running":
      hints = [one("x", () => actions.stop(), "stop"), space("pause")];
      break;
    case "sending":
      hints = [one("x", () => actions.stop(), "stop")];
      break;
    case "ending":
      hints = [];
      break;
    default:
      return [{ keys: [], words: "Connect the hub to drive." }];
  }
  return hints.filter(Boolean);
}

// The line under the toolbar. The line number comes from the debugger, now, and only here.
function statusText(stage, d, count) {
  if (!gate.connected) return count ? "Connect the hub to run this code." : "";
  if (stage === "released") return count ? "The robot is let go. Any number can change. Click a line number to stop there." : "";
  if (!d) return "";
  if (d.status === "starting") return "Sending the code. Put the robot on the launch spot.";
  if (d.status === "running") return `Line ${(d.current ?? d.cursor) + 1} is moving.`;
  if (stage === "plotting") return "The end. The arrow keys add moves. Change the last line and the robot moves too.";
  if (stage === "start") return count ? "On the launch spot. Lines can change; click a line number to stop there." : "";
  const line = d.cursor + 1;
  return d.jogged ? `Paused before line ${line}. Your moves are in the code.` : `Paused before line ${line}. Change the line just done and the robot moves too.`;
}

function render() {
  const state = session.state;
  const cfg = session.config;
  const connected = gate.connected;
  const kind = kindNow();
  const d = state.debug && state.debug.kind === kind ? state.debug : null;
  const lines = session.code(kind);
  const motorKeys = state.keys === "motor" && hasArms();

  root.dataset.phase = state.phase;
  root.dataset.keys = motorKeys ? "motor" : "drive";
  banner.render(state);

  // An arrow key in the arcs view went back to the Steps: say so, once.
  if (session.switchedToSteps && session.switchedToSteps !== ui.switchedSeen) {
    ui.switchedSeen = session.switchedToSteps;
    toast("Switched to Steps to drive.");
  }

  // The map comes from the code alone: the path, the spots, and the robot where the code
  // has got to. Back to start (the program on the hub ends) lets the zoom start over.
  if (ui.hadDebug && !state.debug) ui.fitEpoch += 1;
  ui.hadDebug = Boolean(state.debug);
  const steps = session.code("steps", INTERNAL_NAMES);
  const stepsSim = simulate(steps);
  const arcSim = cfg.arcs ? simulate(session.code("arc", INTERNAL_NAMES)) : null;
  const pose = robotPose(kind === "arc" && arcSim ? arcSim : stepsSim, d);
  const driving = startDriving(d);
  map.update({
    config: cfg,
    pose,
    driving,
    codePath: stepsSim.path,
    arcPath: arcSim ? arcSim.path : null,
    pins: pinsOf(steps, stepsSim),
    fitKey: steps.length ? `code-${ui.fitEpoch}` : "empty",
    legend: [{ kind: "code", text: "the code" }, cfg.arcs && { kind: "arc", text: "smooth arcs" }].filter(Boolean),
    units: unitsOf(cfg),
  });
  if (!driving) setText(readout, poseText(pose, unitsOf(cfg)));

  const stage = session.stage();
  controls.render(state, cfg, { hints: keyHints(stage, motorKeys, lines.length), units: unitsOf(cfg) });

  const flash = kind === "steps" ? jogFlash(d) : null;
  ui.prevSteps = session.code("steps");

  codePanel.render({
    lines,
    kind,
    arcs: cfg.arcs,
    debug: d,
    breaks: session.breaks(kind),
    editable: kind === "steps",
    moving: lineMoving(),
    status: statusText(stage, d, lines.length),
    empty: connected ? "Drive with the arrow keys. Every move is written here as code." : "Connect the hub, then drive with the arrow keys. Every move is written here as code.",
    tools: toolsFor(stage, lines.length, connected),
    canSwitch: !["sending", "running"].includes(stage),
    rules: kind === "steps" ? lines.map((_, i) => session.canChange(i)) : null,
    canCopy: lines.length > 0,
    canClear: session.code("steps").length > 0 && !session.canStop() && !lineMoving(),
    mark: cfg.arcs && kind === "steps" ? { enabled: connected && state.phase === "paused" && !motorKeys } : null,
    arcWarn: kind === "arc" && steps.length > 0 && !steps.some((l) => /^#\s*spot \d+/.test(l.trim())),
    flash,
  });

  renderMessages(state.errors);
}

// What the arrow keys just changed in the step code: the lines from cursor - jogged up to
// the cursor that differ from the code as last drawn, and in a line that was there
// before, the numbers that changed. Only after an arrow key (not undo, not a typed number).
function jogFlash(d) {
  const now = session.code("steps");
  const before = ui.prevSteps;
  if (ui.flash && (Date.now() >= ui.flash.until || !d || d.status === "starting" || d.status === "running")) ui.flash = null; // a run puts it out
  if (!before || !d || !(d.jogged > 0) || ui.lastKey !== "move" || sameLines(before, now)) return ui.flash;
  let head = 0;
  while (head < now.length && head < before.length && now[head] === before[head]) head += 1;
  let tail = 0;
  while (tail < now.length - head && tail < before.length - head && now[now.length - 1 - tail] === before[before.length - 1 - tail]) tail += 1;
  const lines = new Set();
  const nums = new Map();
  for (let i = Math.max(head, d.cursor - d.jogged); i < Math.min(now.length - tail, d.cursor); i++) {
    lines.add(i);
    // The same line with a number changed: mark that number (a new line is all new).
    const old = now.length === before.length ? before[i] : null;
    const changed = old === null ? null : changedNumbers(old, now[i], session.numbers(i));
    if (changed && changed.size) nums.set(i, changed);
  }
  if (!lines.size) return ui.flash;
  ui.flashes += 1;
  ui.flash = { lines, nums, until: Date.now() + 700, at: Date.now() };
  return ui.flash;
}

const sameLines = (a, b) => a.length === b.length && a.every((line, i) => line === b[i]);

// Which of a line's numbers (session.numbers(i): positions in the new text) differ from
// the line before the change. null when the words around the numbers changed too.
function changedNumbers(oldLine, newLine, numbers) {
  const NUM = /-?\d+(?:\.\d+)?/g;
  if (oldLine.replace(NUM, "#") !== newLine.replace(NUM, "#")) return null;
  const was = [...oldLine.matchAll(NUM)];
  const is = [...newLine.matchAll(NUM)];
  const out = new Set();
  numbers.forEach((num, n) => {
    const k = is.findIndex((m) => m.index === num.start || m.index + m[0].length === num.end);
    if (k >= 0 && was[k] && was[k][0] !== is[k][0]) out.add(n);
  });
  return out;
}

// ---------------------------------------------------------------- the robot in motion

// While a line moves, the map robot drives along that line's own shape (a straight, a
// turn on the spot, an arc) over about the time the hub takes, one animation frame at a
// time; only the robot (and the readout) is touched. It holds at the end of the line if
// the hub takes longer, and settles on the end when the line lands (render() puts it
// there). With reduced motion it just shows the end of the line.
const motion = { key: "", line: null, seenAt: 0, frame: 0 };

function startDriving(d) {
  const moving = Boolean(d) && d.status === "running" && d.current !== null && d.current !== undefined && !reducedMotion();
  if (!moving) {
    motion.key = "";
    motion.line = null;
    if (motion.frame) cancelAnimationFrame(motion.frame);
    motion.frame = 0;
    return false;
  }
  const lines = session.code(d.kind, INTERNAL_NAMES);
  const key = `${d.kind}|${d.current}|${lines.join("\n")}`;
  if (key !== motion.key) {
    motion.key = key;
    motion.line = lineMotion(lines, d.current, RUN_SPEED);
    motion.seenAt = Date.now();
  }
  if (!motion.line) return false;
  driveFrame();
  return true;
}

// The gentle ease: half straight, half ease-in-out, like a robot speeding up and slowing down.
const ease = (f) => 0.5 * f + 0.25 * (1 - Math.cos(Math.PI * f));

function driveFrame() {
  if (motion.frame) cancelAnimationFrame(motion.frame);
  motion.frame = 0;
  const m = motion.line;
  if (!m) return;
  // movingSince is when the line was sent. Just before that (the hub is setting its run
  // speed first) it is still an older line's time: hold at the start of the line.
  const since = session.movingSince;
  const sent = typeof since === "number" && since >= motion.seenAt - 250;
  const f = sent && m.ms > 0 ? Math.min(1, (Date.now() - since) / m.ms) : 0;
  const pose = m.at(ease(f));
  map.placeRobot(pose, true);
  setText(readout, poseText(pose, unitsOf(session.config)));
  motion.frame = requestAnimationFrame(driveFrame);
}

function renderMessages(errors) {
  const unseen = errors.length && (errors.length !== ui.errorsSeen || errors.at(-1) !== ui.errorsLast);
  show(messages, Boolean(unseen));
  if (!unseen) return;
  const key = errors.join("\n");
  if (messages.dataset.key === key) return;
  messages.dataset.key = key;
  fill(
    messages,
    h(
      "div",
      { class: "messages-head" },
      h("strong", {}, icon("warn", 20), " Messages from the hub"),
      h("button", {
        type: "button",
        class: "icon-button small",
        "aria-label": "Dismiss the messages",
        "data-action": "dismiss-messages",
        onclick: () => {
          ui.errorsSeen = session.state.errors.length;
          ui.errorsLast = session.state.errors.at(-1);
          render();
        },
      }, icon("close", 18)),
    ),
    h("pre", {}, errors.join("\n")),
  );
}

const controls = new Controls($("#controls"), $("#key-hints"), actions);
const codePanel = new CodePanel($("#code"), actions);

let frame = 0;
session.on("change", () => {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    render();
  });
});
hub.on("running", () => render());

installKeys({
  blocked: () => onboarding.open || anyDialogOpen(),
  move: actions.move,
  stepBy: actions.stepBy,
  setStep: actions.setStep,
  undo: actions.undo,
  note: actions.note,
  toggleKeys: actions.toggleKeys,
  main: actions.main,
  step: actions.step,
  clearRun: actions.clearRun,
  copy: actions.copy,
  stop: actions.stop,
  finish: actions.finish,
  arcs: () => Boolean(session.config.arcs),
  mark: actions.mark,
  setTab: actions.setTab,
  toggleBreak: () => codePanel.toggleBreakHere(),
  edit: () => codePanel.editHere(),
  deleteLine: () => codePanel.deleteHere(),
  select: (delta) => codePanel.selectBy(delta),
  escape: () => codePanel.clearSelection(),
});

// A mouse click must never leave the keyboard focus on a button: if it did, the next
// Enter or Space would press that button again (a clicked line number would lose its
// breakpoint instead of the code running). So on the drive screen a press on a button
// doesn't take the focus at all (the click still happens), and whatever had the focus
// lets go of it (a number field keeps its number, as when clicking away). Tab still
// moves the focus for keyboard users, who then press the focused button on purpose.
root.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || !e.target.closest?.("button, [role=button], a[href]")) return;
  e.preventDefault();
  const el = document.activeElement;
  if (el && el !== document.body && root.contains(el)) el.blur();
});

// ---------------------------------------------------------------- start

drawBrand();
render();

if (FAKE) {
  // A handle for the end-to-end tests and for poking at the pretend robot by hand.
  window.__runforge = { session, hub, gate, onboarding, storage, render, map, flashes: () => ui.flashes };
}

if (DEMO) {
  connect();
} else if (firstRun) {
  // First run is explicit: no saved setup -> the setup (or carry on with a half-done one).
  const progress = configStore.loadProgress(storage);
  if (progress) onboarding.resume(progress);
  else onboarding.start();
} else if (bootErrors.length) {
  robotSetup(bootErrors);
}

// Offline: cache the app so a venue with bad wifi still works. Service workers only
// exist on secure origins (https, localhost); never put one in front of ?fake on plain http.
if ("serviceWorker" in navigator && !(FAKE && !window.isSecureContext)) {
  navigator.serviceWorker.register("sw.js").catch(() => {
    // offline support is a bonus: the app works without it
  });
}
