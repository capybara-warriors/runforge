// The page: picks the hub (real, or pretend for ?demo / ?fake), makes the Session, and
// redraws the screen from session.state on every "change".
//
//   ?demo        pretend hub, a ready-made setup, straight into driving; nothing is
//                saved over this browser's real setup or program
//   ?fake        the pretend hub everywhere (onboarding too), real localStorage
//   ?fake=fast   the same, 20x faster (the end-to-end tests)

import "./theme.js"; // first: the page gets its colours before anything draws
import { INTERNAL_NAMES, simulate } from "../core/codegen.js";
import * as configStore from "../core/config.js";
import { STEPS, Session } from "../core/session.js";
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
const storage = DEMO ? new MemoryStorage() : browserStorage();

let config = DEMO ? demoConfig() : configStore.load(storage);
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
};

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
  const [mm, deg] = STEPS[session.state.stepIndex] || STEPS[1];
  return { mm, deg, speed: 10, ms: 100 }[unit] || 1;
}

const actions = {
  move: (dir) => session.move(dir),
  setStep: (i) => session.setStep(i),
  stepBy: (d) => session.stepBy(d),
  undo: () => session.undo(),
  async note() {
    if (kindNow() === "arc") return toast("Notes go in the step code. Press s to see it.");
    if (lineMoving()) return toast("Wait until the robot stops, then add the note.");
    const at = codePanel.noteLine();
    const label = at === null ? "A note for the code, where the robot is now" : `A note for the code, above line ${at + 1}`;
    const text = await ask({ title: "Add a note", label, placeholder: "lined up with the bridge", okLabel: "Add note", emptyOk: false });
    if (text !== null) session.note(text.trim(), at);
    render();
  },
  async mark() {
    if (!session.config.arcs) return;
    if (session.state.phase !== "paused") return session.mark("");
    const number = session.code("steps", INTERNAL_NAMES).filter((l) => /^#\s*spot \d+/.test(l.trim())).length + 1;
    const name = await ask({ title: `Must-hit spot ${number}`, label: "Name it (or just press Enter)", placeholder: "the lever", okLabel: "Mark it" });
    if (name !== null) session.mark(name);
  },
  // Enter and the Run button: always Run (from the launch spot, or on from a pause).
  main: () => actions.go(),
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
  stop: () => session.stop(),
  restart: () => session.state.debug && session.restart(),
  async startOver() {
    if (!session.code("steps").length && !session.state.debug) return;
    const ok = await confirmBox({ title: "Start over?", text: "This empties the code. The robot's setup stays.", okLabel: "Empty the code", danger: true });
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
    session.setKind(kind === "arc" ? "arc" : "steps"); // away from the start it says "go back to the start (r)"
    render();
  },
  // the code panel's lines
  toggleBreak: (i) => (session.toggleBreak(i, kindNow()), render()),
  numbers: (i) => session.numbers(i),
  setNumber: (i, n, text) => session.setNumber(i, n, text),
  nudgeSize,
  deleteLine: (i) => session.deleteLine(i),
  changed: () => render(),
};

// Run and Step: with the hub connected, nothing moving, and some code to run.
function canGo() {
  const s = session.state;
  if (!gate.connected || lineMoving() || !session.code(kindNow()).length) return false;
  return s.phase === "ready" || s.phase === "paused";
}

// Step also works while a line is moving: it means "pause after this line".
function canStep() {
  const d = session.state.debug;
  return canGo() || (gate.connected && Boolean(d && d.status === "running"));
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
// Start over) and while the code is being sent; else at the end of the line moving now, or
// of the line before the cursor.
function robotPose(sim, d) {
  if (!d || d.status === "starting") return [0, 0, 0];
  const i = d.current !== null && d.current !== undefined ? d.current : d.cursor - 1;
  if (i < 0 || !sim.lineEnds.length) return [0, 0, 0];
  return sim.lineEnds[Math.min(i, sim.lineEnds.length - 1)];
}

// The Run button: what it does to the robot right now.
function runInfo(d, count) {
  if (d && d.status === "paused" && d.cursor > 0 && d.cursor < count) {
    return { label: "Continue", title: `Carry on from line ${d.cursor + 1}`, hint: "continue" };
  }
  return { label: "Run", title: "Run from the launch spot", hint: "run from the launch spot" };
}

// The quiet line of key hints: what the keys do right now.
function keyHints(state, motorKeys, count, run) {
  const arcs = session.config.arcs;
  const phase = state.phase;
  const drive = motorKeys ? [["← →", "pick a motor"], ["↑ ↓", "move it"]] : [["↑ ↓", "drive"], ["← →", "turn"]];
  if (phase === "driving") return [["x", "stop the robot now"], ["Space", "pause after this line"]];
  if (["uploading", "calibrating"].includes(phase)) return [["x", "stop the robot now"]];
  if (phase === "paused") {
    return [
      ...drive,
      count && ["Enter", run.hint],
      count && ["Space", "one line"],
      ["r", "back to start"],
      ["u", "undo"],
      ["#", "note"],
      arcs && !motorKeys && ["p", "mark a spot"],
      hasArms() && ["m", motorKeys ? "drive keys" : "motor keys"],
    ].filter(Boolean);
  }
  if (phase === "ready") {
    return [["↑ ↓ ← →", "drive"], count && ["Enter", "run from the launch spot"], count && ["Space", "one line"], count && ["n", "start over"], count && ["c", "copy"], arcs && ["s a", "pick the code"]].filter(Boolean);
  }
  return [[[], "Connect the hub to drive."]];
}

// The line under the toolbar. The line number comes from the debugger, now, and only here.
function statusText(d, count) {
  if (!gate.connected) return count ? "Connect the hub to run this code." : "";
  if (!d) return count ? "Enter runs it from the launch spot. Space runs one line. Click a line number to stop there." : "";
  if (d.status === "starting") return "Sending the code. Put the robot on the launch spot.";
  if (d.status === "running") return `Line ${(d.current ?? d.cursor) + 1} is moving.`;
  if (d.cursor >= count) return count ? "The end. The arrow keys add moves at the end." : "";
  const line = d.cursor + 1;
  return d.jogged ? `Paused before line ${line}. Your moves are in the code.` : `Paused before line ${line}. The arrow keys add moves here.`;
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

  // The map comes from the code alone: the path, the spots, and the robot where the code
  // has got to.
  const steps = session.code("steps", INTERNAL_NAMES);
  const stepsSim = simulate(steps);
  const arcSim = cfg.arcs ? simulate(session.code("arc", INTERNAL_NAMES)) : null;
  const pose = robotPose(kind === "arc" && arcSim ? arcSim : stepsSim, d);
  map.update({
    config: cfg,
    pose,
    codePath: stepsSim.path,
    arcPath: arcSim ? arcSim.path : null,
    pins: pinsOf(steps, stepsSim),
    fitKey: steps.length ? "code" : "empty",
    legend: [{ kind: "code", text: "the code" }, cfg.arcs && { kind: "arc", text: "smooth arcs" }].filter(Boolean),
  });
  setText(readout, poseText(pose));

  const run = runInfo(d, lines.length);
  controls.render(state, cfg, { hints: keyHints(state, motorKeys, lines.length, run) });

  const stoppable = session.canStop();
  codePanel.render({
    lines,
    kind,
    arcs: cfg.arcs,
    debug: d,
    breaks: session.breaks(kind),
    editable: kind === "steps",
    moving: lineMoving(),
    status: statusText(d, lines.length),
    empty: connected ? "Drive with the arrow keys. Every move is written here as code." : "Connect the hub, then drive with the arrow keys. Every move is written here as code.",
    run: { ...run, enabled: canGo() },
    canStep: canStep(),
    canStop: stoppable,
    canRestart: Boolean(state.debug) && !stoppable,
    canCopy: lines.length > 0,
    canStartOver: session.code("steps").length > 0 && !stoppable,
  });

  renderMessages(state.errors);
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
  startOver: actions.startOver,
  copy: actions.copy,
  stop: actions.stop,
  restart: actions.restart,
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
  window.__runforge = { session, hub, gate, onboarding, storage, render };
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
