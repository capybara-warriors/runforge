// The page: picks the hub (real, or pretend for ?demo / ?fake), makes the Session, and
// redraws the screen from session.state on every "change".
//
//   ?demo        pretend hub, a ready-made setup, straight into driving; nothing is
//                saved over this browser's real setup or attempts
//   ?fake        the pretend hub everywhere (onboarding too), real localStorage
//   ?fake=fast   the same, 20x faster (the end-to-end tests)

import "./theme.js"; // first: the page gets its colours before anything draws
import { arcCode, mergeMotors, namesFromConfig, simulate, stepsCode } from "../core/codegen.js";
import * as configStore from "../core/config.js";
import { Session } from "../core/session.js";
import { WebBluetoothHub } from "../hub/ble.js";
import { FakeHub } from "../hub/fake.js";
import { Banner } from "./banner.js";
import { CodePanel, renderAttempts } from "./codepanel.js";
import { Controls } from "./controls.js";
import { openCopy } from "./copy.js";
import { anyDialogOpen, ask, confirmBox, toast } from "./dialogs.js";
import { $, fill, h, icon, pickFile, setText, show } from "./dom.js";
import { HubGate } from "./hubgate.js";
import { installKeys } from "./keys.js";
import { MapView, poseText } from "./map.js";
import { Onboarding, connectHelp } from "./onboarding.js";
import { miniPixels, pixelCanvas, spritePixels, titlePixels } from "./pixelart.js";
import { openSettings } from "./settings.js";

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
  tab: "steps", // the code tab: "steps" or "arc"
  errorsSeen: 0,
  errorsLast: null,
};

const ghostCache = new WeakMap(); // attempt -> {key, path}

// ---------------------------------------------------------------- the page

const root = $("#app");
const header = $("#top");
const brand = $("#brand");
const banner = new Banner($("#banner"), { onConnect: () => connect(), onReconnect: () => reconnect() });
const map = new MapView($("#map"));
const readout = $("#readout");
const chips = $("#attempts");
const messages = $("#hub-messages");
const onboarding = new Onboarding($("#onboarding"), {
  gate,
  hub,
  session,
  config: () => session.config,
  finish: (cfg) => finishSetup(cfg),
  cancel: () => render(),
  demo: () => (location.href = "?demo"),
  importFile: () => importSetup(true),
});

function drawBrand() {
  const team = session.config.team || "My Team";
  fill(
    brand,
    pixelCanvas(spritePixels(), 2, "The Capybara Warrior"),
    h("div", { class: "brand-words" }, pixelCanvas(titlePixels("RUNFORGE"), 3, "RunForge"), pixelCanvas(miniPixels(team), 2, team)),
  );
  brand.dataset.team = team;
}

const settingsBtn = h("button", { type: "button", class: "icon-button", "data-action": "settings", "aria-label": "Settings", title: "Settings", onclick: () => settings() }, icon("gear", 26));
const menuBtn = h("button", { type: "button", class: "icon-button", "data-action": "menu", "aria-label": "More", "aria-haspopup": "true", "aria-expanded": "false", title: "More", onclick: () => toggleMenu() }, icon("menu", 26));
const menu = h(
  "div",
  { class: "menu", role: "menu", hidden: true },
  h("button", { type: "button", role: "menuitem", class: "menu-item", "data-action": "clear-all", onclick: () => (toggleMenu(false), clearAll()) }, "Clear all attempts…"),
  h("button", { type: "button", role: "menuitem", class: "menu-item", "data-action": "disconnect", onclick: () => (toggleMenu(false), session.disconnect()) }, "Disconnect the hub"),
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
  settingsBtn,
  h("div", { class: "menu-wrap" }, menuBtn, menu),
);

// ---------------------------------------------------------------- actions

const names = () => namesFromConfig(session.config);
const isJogging = () => session.state.phase === "jog";
const isPaused = () => session.state.phase === "paused";
const hasArms = () => Boolean(session.config.attachments?.left || session.config.attachments?.right);
const MOVING = ["uploading", "calibrating", "driving", "paused", "jog"]; // Stop is armed
// The debugger session for the attempt on screen, if there is one.
const debugHere = () => {
  const d = session.state.debug;
  return d && d.index === session.state.selected ? d : null;
};
const lineMoving = () => {
  const d = session.state.debug;
  return Boolean(d && (d.status === "running" || d.status === "starting"));
};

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

// The code tab in use: the debugger's, while it runs one.
const kindNow = () => {
  const d = session.state.debug;
  if (d) return d.kind;
  return ui.tab === "arc" && session.config.arcs ? "arc" : "steps";
};

const actions = {
  move: (dir) => session.move(dir),
  setStep: (i) => session.setStep(i),
  stepBy: (d) => session.stepBy(d),
  undo: () => session.undo(),
  async note() {
    if (isJogging() || isPaused()) {
      const text = await ask({ title: "Add a note", label: "A note for the code, about where the robot is now", placeholder: "lined up with the bridge", okLabel: "Add note", emptyOk: false });
      if (text !== null) session.note(text);
      return;
    }
    if (session.state.selected === null) return;
    const at = codePanel.insertPoint();
    const text = await ask({ title: "Add a note", label: `A note for the code, above line ${at + 1}`, placeholder: "lined up with the bridge", okLabel: "Add note", emptyOk: false });
    if (text === null) return;
    const r = session.insertLine(at, `# ${text.trim()}`, kindNow());
    if (r && !r.ok) toast(r.error, "warn");
    render();
  },
  async mark() {
    if (!session.config.arcs) return;
    if (!isJogging()) return session.mark("");
    const number = session.state.jog.moves.filter((m) => m[0] === "P").length + 1;
    const name = await ask({ title: `Must-hit spot ${number}`, label: "Name it (or just press Enter)", placeholder: "the lever", okLabel: "Mark it" });
    if (name !== null) session.mark(name);
  },
  // Enter: Done while driving a new attempt; Run / Continue otherwise.
  main() {
    if (isJogging()) return session.done();
    return actions.go();
  },
  async go() {
    if (isJogging()) return session.done();
    if (!canGo()) return;
    const kind = kindNow();
    ui.tab = kind;
    await session.go(kind); // from a pause: on; finished or nothing loaded: from the top
    render();
  },
  async step() {
    if (!canStep()) return;
    const kind = kindNow();
    ui.tab = kind;
    await session.step(kind);
    render();
  },
  newAttempt: () => session.newAttempt(),
  stop: () => session.stop(),
  restart: () => session.state.debug && session.restart(),
  copy() {
    if (session.state.selected === null) {
      toast("Drive an attempt and press Enter first: then there's code to copy.");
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
  select: (i) => session.select(i),
  setTab(kind) {
    if (session.state.debug) return; // the debugger is running one of them
    ui.tab = kind === "arc" && session.config.arcs ? "arc" : "steps";
    render();
  },
  // the code panel's lines
  toggleBreak: (i) => (session.toggleBreak(i, kindNow()), render()),
  editLine: (i, text) => session.editLine(i, text, kindNow()),
  insertLine: (i, text) => session.insertLine(i, text, kindNow()),
  deleteLine: (i) => session.deleteLine(i, kindNow()),
  checkLine: (text) => session.checkLine(text),
  changed: () => render(),
  async revert() {
    const ok = await confirmBox({ title: "Throw your changes away?", text: "The code goes back to what was driven. Your changes to the lines are lost.", okLabel: "Throw them away", danger: true });
    if (ok) {
      session.revertCode(kindNow());
      render();
    }
  },
};

function canGo() {
  const s = session.state;
  if (!gate.connected || s.selected === null || isJogging() || lineMoving()) return false;
  if (s.debug && s.debug.index !== s.selected) return false;
  return s.phase === "ready" || s.phase === "paused";
}

// Step also works while a line is moving: it means "pause after this line".
function canStep() {
  if (canGo()) return true;
  return gate.connected && Boolean(debugHere()) && lineMoving();
}

async function clearAll() {
  if (!session.state.attempts.length) return;
  const ok = await confirmBox({ title: "Clear all attempts?", text: session.state.attempts.length === 1 ? "This throws away attempt A and its code." : `This throws away all ${session.state.attempts.length} attempts and their code. The next one starts at A.`, okLabel: "Clear them all", danger: true });
  if (ok) session.clearAll();
}

// ---------------------------------------------------------------- setup and settings

function saveConfig(cfg) {
  try {
    configStore.save(storage, cfg);
  } catch (e) {
    toast(`Couldn't save the setup in this browser: ${e.message}`, "warn");
  }
  session.setConfig(cfg);
  if (!cfg.arcs && !session.state.debug) ui.tab = "steps";
  if (!(cfg.attachments.left || cfg.attachments.right) && session.state.keys === "motor") session.setKeys("drive");
  drawBrand();
  render();
}

session.on("config", (cfg) => saveConfig(cfg));

async function finishSetup(cfg) {
  saveConfig(cfg);
  gate.closed = false;
  if (session._hub && gate.connected) await session.newAttempt();
  else await connect();
}

async function importSetup(fromWelcome = false) {
  const text = await pickFile();
  if (text === null) return;
  try {
    const cfg = configStore.importText(text);
    saveConfig(cfg);
    if (fromWelcome) await onboarding.close();
    toast("Setup loaded. Press Connect to drive.", "ok");
  } catch (e) {
    toast(e.message, "warn");
  }
}

function settings(errors = []) {
  openSettings(
    {
      config: () => session.config,
      save: saveConfig,
      connected: () => gate.connected,
      reconnect: () => (session._hub ? reconnect() : connect()),
      onboard: (step) => onboarding.start(step, { fromSettings: true }),
      startOver: () => {
        try {
          storage.removeItem(configStore.SETUP_KEY);
        } catch {
          // nothing saved
        }
        session.disconnect();
        session.setConfig(configStore.defaults());
        drawBrand();
        onboarding.start("welcome");
      },
    },
    { errors },
  );
}

// ---------------------------------------------------------------- drawing

function codeFor(kind, moves, pose, n) {
  if (kind === "arc") return session.config.arcs ? arcCode(mergeMotors(moves), pose, n) : [];
  return stepsCode(moves, n);
}

function ghostPath(attempt, index, n) {
  // An attempt's own lines when it has been edited, else what was driven.
  const lines = session.codeFor ? session.codeFor(index, "steps", n) : stepsCode(attempt.moves, n);
  const key = JSON.stringify([n, lines]);
  const hit = ghostCache.get(attempt);
  if (hit && hit.key === key) return hit.path;
  const path = simulate(lines, n).path;
  ghostCache.set(attempt, { key, path });
  return path;
}

function pinsOf(moves) {
  let n = 0;
  return moves.filter((m) => m[0] === "P").map((m) => ({ number: ++n, name: m[2], pose: m[1] }));
}

// Where the robot is in the code: at the end of the line moving now, else at the end of
// the line before the cursor (the start pose before line 1 or while the code is starting).
function debugPose(sim, d) {
  if (d.status === "starting") return [0, 0, 0];
  const i = d.current !== null && d.current !== undefined ? d.current : d.cursor - 1;
  if (i < 0) return [0, 0, 0];
  return sim.lineEnds[Math.min(i, sim.lineEnds.length - 1)] || [0, 0, 0];
}

// The quiet line of key hints: what the keys do right now.
function keyHints(state, motorKeys, attempt) {
  const arcs = session.config.arcs;
  const phase = state.phase;
  const d = debugHere();
  const drive = motorKeys ? [["← →", "pick a motor"], ["↑ ↓", "move it"]] : [["↑ ↓", "drive"], ["← →", "turn"]];
  if (phase === "jog") {
    return [...drive, ["Enter", "done"], ["x", "stop"], ["u", "undo"], ["#", "note"], arcs && !motorKeys && ["p", "mark a spot"], hasArms() && ["m", motorKeys ? "drive keys" : "motor keys"]].filter(Boolean);
  }
  if (phase === "paused") {
    const finished = d && d.status === "finished";
    return [
      [motorKeys ? "↑ ↓" : "↑ ↓ ← →", finished ? "add moves at the end" : "add moves here"],
      ["Enter", finished ? "run again" : "continue"],
      ["Space", finished ? "step from the top" : "step"],
      ["x", "stop"],
      ["r", "back to start"],
      ["u", "undo"],
    ];
  }
  if (["uploading", "calibrating", "driving"].includes(phase)) return d ? [["Space", "pause after this line"], ["x", "stop"]] : [["x", "stop"]];
  if (phase === "ready" && attempt) {
    return [["Enter", "run"], ["Space", "step"], ["b", "breakpoint"], ["e", "change a line"], ["n", "new attempt"], ["c", "copy"], arcs && ["s a", "pick the code"]].filter(Boolean);
  }
  if (phase === "ready") return [["n", "drive a new attempt"]];
  return [[[], "Connect the hub to drive."]];
}

function statusText(state, live, d, lines) {
  if (live) return "Driving now: the code grows as you go. Press Enter when you're there.";
  if (!d && state.selected !== null && !gate.connected) return "Connect the hub to run this code.";
  if (!d) return state.selected === null ? "" : "Enter runs it all. Space runs one line. Click a line number to stop there.";
  if (d.status === "starting") return "Sending the code. Put the robot on START.";
  if (d.status === "running") return `Line ${(d.current ?? d.cursor) + 1} is moving.`;
  if (d.status === "finished") return "The end. The arrows add moves at the end.";
  const line = d.cursor + 1;
  return d.jogged ? `Paused before line ${line}. Your moves are in the code.` : `Paused before line ${line}. The arrows add moves here.`;
}

function render() {
  const state = session.state;
  const cfg = session.config;
  const n = names();
  const connected = gate.connected;
  const debug = debugHere();
  const live = !state.debug && ["uploading", "calibrating", "jog"].includes(state.phase);
  if (!cfg.arcs && ui.tab === "arc") ui.tab = "steps";
  if (state.debug) ui.tab = state.debug.kind;
  const tab = ui.tab;
  const selected = state.selected;
  const attempt = selected === null ? null : state.attempts[selected];
  const motorKeys = state.keys === "motor" && hasArms();

  root.dataset.phase = state.phase;
  root.dataset.keys = motorKeys ? "motor" : "drive";
  banner.render(state);

  // What the screen is about: the jog going on now, or the picked attempt.
  let pose = [0, 0, 0];
  let trail = [[0, 0]];
  let lines = [];
  let codePath = [[0, 0]];
  let arcPath = null;
  let pins = [];
  let title = "";
  const ghosts = [];
  if (live) {
    const jog = state.jog;
    pose = jog.pose;
    trail = jog.trail;
    lines = codeFor(tab, jog.moves, jog.pose, n);
    codePath = simulate(stepsCode(jog.moves, n), n).path;
    if (cfg.arcs) arcPath = simulate(arcCode(mergeMotors(jog.moves), jog.pose, n), n).path;
    pins = pinsOf(jog.moves);
    title = `Attempt ${session.nextLetter()} · driving now`;
    state.attempts.forEach((a, i) => ghosts.push({ letter: a.letter, path: ghostPath(a, i, n) }));
  } else if (attempt) {
    trail = attempt.trail || [[0, 0]];
    lines = session.code(tab);
    const steps = simulate(session.code("steps"), n);
    codePath = steps.path;
    let arcSim = null;
    if (cfg.arcs) {
      arcSim = simulate(session.code("arc"), n);
      arcPath = arcSim.path;
    }
    pins = pinsOf(attempt.moves);
    const edited = session.isEdited?.("steps");
    pose = edited ? steps.lineEnds.at(-1) || [0, 0, 0] : attempt.pose;
    if (debug) {
      pose = debugPose(debug.kind === "arc" && arcSim ? arcSim : steps, debug);
    }
    title = `Attempt ${attempt.letter}`;
    state.attempts.forEach((a, i) => i !== selected && ghosts.push({ letter: a.letter, path: ghostPath(a, i, n) }));
  }

  map.update({
    config: cfg,
    pose,
    trail,
    codePath,
    arcPath,
    ghosts,
    pins,
    fitKey: live ? `live:${session.nextLetter()}` : `a:${selected}`,
    legend: [
      { kind: "trail", text: "driven" },
      { kind: "code", text: "the code" },
      cfg.arcs && { kind: "arc", text: "smooth arcs" },
      ghosts.length && { kind: "ghost", text: "other attempts" },
    ].filter(Boolean),
  });
  setText(readout, poseText(pose));
  renderAttempts(chips, state, actions, live ? session.nextLetter() : null);

  controls.render(state, cfg, { hints: keyHints(state, motorKeys, attempt) });

  const finished = debug && debug.status === "finished";
  codePanel.render({
    lines,
    title: title || "The code",
    kind: tab,
    arcs: cfg.arcs,
    live,
    hasAttempt: Boolean(attempt) && !live,
    tabLocked: state.debug ? state.debug.kind : null,
    debug: debug && debug.kind === tab ? debug : null,
    breaks: attempt && !live && session.breaks ? session.breaks(tab) : [],
    edited: Boolean(attempt) && !live && Boolean(session.isEdited?.(tab)),
    moving: lineMoving(),
    status: statusText(state, live, debug, lines),
    empty: live ? "Drive with the arrows: the code appears here as you go." : connected ? "Press n to drive a new attempt: its code shows up here." : "Connect the hub and drive with the arrows: the code shows up here.",
    run: { label: debug && debug.status === "paused" ? "Continue" : finished ? "Run again" : "Run", enabled: canGo() },
    canStep: canStep(),
    canStop: MOVING.includes(state.phase) || hub.running,
    canRestart: Boolean(state.debug),
    canCopy: Boolean(attempt) && !live,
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
  newAttempt: actions.newAttempt,
  copy: actions.copy,
  stop: actions.stop,
  restart: actions.restart,
  pick: (step) => session.pick(step),
  hasAttempts: () => session.state.attempts.length > 0,
  arcs: () => Boolean(session.config.arcs),
  mark: actions.mark,
  setTab: actions.setTab,
  toggleBreak: () => codePanel.toggleBreakHere(),
  edit: () => codePanel.editHere(),
  deleteLine: () => codePanel.deleteHere(),
  insertLine: () => codePanel.insertHere(),
  select: (delta) => codePanel.selectBy(delta),
  escape: () => codePanel.clearSelection(),
});

// A mouse click leaves the focus on the button; give it back to the page, so Tab picks
// attempts again and Enter / Space mean Run / Step (keyboard users keep their focus).
root.addEventListener("pointerup", (e) => {
  const button = e.target.closest?.("button");
  if (button && e.pointerType !== "") setTimeout(() => button.blur(), 0);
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
  onboarding.start("welcome");
} else if (bootErrors.length) {
  settings(bootErrors);
}

// Offline: cache the app so a venue with bad wifi still works. Service workers only
// exist on secure origins (https, localhost); never put one in front of ?fake on plain http.
if ("serviceWorker" in navigator && !(FAKE && !window.isSecureContext)) {
  navigator.serviceWorker.register("sw.js").catch(() => {
    // offline support is a bonus: the app works without it
  });
}
