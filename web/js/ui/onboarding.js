// The guided setup and the "Robot setup" screen, drawn in one full-screen section.
//
// The setup (mode "flow") goes: welcome, then the spine of steps below. Each step can go
// Back; the optional ones say what skipping costs. Every step change is saved
// (saveProgress), so a closed tab carries on where it was. The last step is the summary.
//
// "Robot setup" (mode "edit") is that same summary for the saved setup, opened from the
// drive screen: each row's Change redoes just that part and saves it, nothing else.
//
// The setup program runs on the hub through SetupProbe (core/setup_flow.js). While it
// does, the Session's gate is closed, so the Session doesn't hear the setup program.

import * as store from "../core/config.js";
import { SetupProbe, applyWiggleAnswer, driveReady, flipBothDrive, newDraft, nextPortToWiggle, swapDriveSides } from "../core/setup_flow.js";
import { confirmBox, toast } from "./dialogs.js";
import { download, h, icon, pickFile, svg } from "./dom.js";
import { attachmentForm, gearsText } from "./gears.js";
import { pixelCanvas, spritePixels, titlePixels } from "./pixelart.js";

const copy = (v) => JSON.parse(JSON.stringify(v));

const ANSWERS = [
  ["left-forward", "Left wheel rolled forward"],
  ["left-backward", "Left wheel rolled backward"],
  ["right-forward", "Right wheel rolled forward"],
  ["right-backward", "Right wheel rolled backward"],
  ["attachment-left", "An attachment on the left"],
  ["attachment-right", "An attachment on the right"],
  ["nothing", "Nothing moved"],
];

const DRIVE_MM = 500;
const TURN_DEG = 1440;
const CHECK_MM = 100;

// The spine: the setup's steps in order, with the names kids see.
const SPINE = [
  ["connect", "Connect"],
  ["name", "Name"],
  ["motors", "Motors"],
  ["check", "Check"],
  ["wheel", "Wheel size"],
  ["turn", "Turns"],
  ["attachments", "Attachments"],
  ["summary", "All set"],
];
const SPINE_IDS = SPINE.map(([id]) => id);
const OPTIONAL = new Set(["wheel", "turn", "attachments"]);
// Screens inside a step.
const PART_OF = { ask: "motors", nomotors: "motors", nowheels: "motors" };
// Steps that drive the robot: after a reload the hub must be connected again first.
const NEEDS_HUB = new Set(["motors", "check", "wheel", "turn"]);
// Where Back goes in the setup.
const BACK = { connect: "welcome", name: "connect", motors: "name", ask: "motors", nomotors: "motors", nowheels: "motors", check: "motors", wheel: "check", turn: "wheel", attachments: "turn", summary: "attachments" };

// What skipping costs, in the summary's own words ("not measured yet: <this>").
function skipCost(id, fallback) {
  const row = store.summary(store.defaults()).find((r) => r.id === id);
  const words = row && row.flagged.includes(": ") ? row.flagged.split(": ").slice(1).join(": ") : "";
  return words || fallback;
}

// A robot seen from above, nose up, with the part that moved lit up and an arrow.
function picture(answer) {
  const parts = [
    svg("rect", { x: 22, y: 18, width: 36, height: 50, rx: 6, class: "pic-body" }),
    svg("path", { d: "M40 22 l6 8 h-12 z", class: "pic-nose" }),
  ];
  const wheel = (x, lit) => svg("rect", { x, y: 32, width: 10, height: 24, rx: 3, class: lit ? "pic-lit" : "pic-wheel" });
  const [what, way] = answer.split("-");
  parts.unshift(wheel(10, what === "left" && way), wheel(60, what === "right" && way));
  const arrow = (x, up) => svg("path", { d: up ? `M${x} 30 v-22 m-6 7 l6 -7 l6 7` : `M${x} 58 v22 m-6 -7 l6 7 l6 -7`, class: "pic-arrow" });
  if (what === "left") parts.push(arrow(15, way === "forward"));
  if (what === "right") parts.push(arrow(65, way === "forward"));
  if (what === "attachment") {
    const x = way === "left" ? 2 : 58;
    parts.push(svg("rect", { x, y: 6, width: 20, height: 8, rx: 3, class: "pic-lit" }));
    parts.push(svg("path", { d: `M${x + 10} 4 a10 10 0 0 1 10 10`, class: "pic-arrow thin" }));
  }
  if (what === "nothing") parts.push(svg("path", { d: "M8 8 L72 80", class: "pic-cross" }));
  return svg("svg", { viewBox: "0 0 80 88", class: "pic", "aria-hidden": "true" }, ...parts);
}

// The motors found so far, each with its port letter.
function foundList(draft) {
  const found = [];
  const d = draft.drive || {};
  const a = draft.attachments || {};
  if (d.left) found.push(["Left wheel", d.left.port]);
  if (d.right) found.push(["Right wheel", d.right.port]);
  if (a.left) found.push(["Left attachment", a.left.port]);
  if (a.right) found.push(["Right attachment", a.right.port]);
  return found;
}

function portChips(draft) {
  const found = foundList(draft);
  if (!found.length) return null;
  return h("ul", { class: "port-chips", "aria-label": "Motors found" }, ...found.map(([what, port]) => h("li", {}, h("span", { class: "port-letter" }, port), what)));
}

export class Onboarding {
  // root: the section to draw in.
  // app: { gate, hub, session, storage, config(), hasSetup(), save(cfg), finish(cfg), cancel(), demo(), importFile(), differentRobot() }
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.mode = "flow";
    this.probe = null;
    this.draft = null;
    this.ports = [];
    this.asked = [];
    this.sim = [];
    this.step = "welcome";
    this.extra = {};
    this.busy = false;
    this.builtKey = "";
    this.returnTo = null; // "summary" while a summary row's Change is being redone
    this.snapshot = null; // the draft before that Change, for Back
    this.target = null; // the step to go to once the hub is connected
    this.armAnswers = {};
    this.errors = [];
    this._offSim = app.hub.on("sim", (text) => {
      this.sim.push(text);
      this.sim = this.sim.slice(-2);
      this._renderSim();
    });
  }

  get open() {
    return !this.root.hidden;
  }

  _show() {
    this.root.hidden = false;
    document.body.classList.add("onboarding-open");
  }

  _reset(mode, draft) {
    this.mode = mode;
    this.draft = draft;
    this.asked = [];
    this.returnTo = null;
    this.snapshot = null;
    this.target = null;
    this.armAnswers = {};
    this.errors = [];
  }

  // A new robot: the welcome, then the steps.
  start() {
    this._reset("flow", store.defaults());
    this._show();
    this.go("welcome");
  }

  // The hub picked is not the saved robot's, and the team said "Set up this one".
  setUpThisOne() {
    // A new robot, but the same browser: the preferences (Smooth arcs, the names in the
    // copied code) stay as they were set.
    const now = this.app.config();
    this._reset("flow", { ...store.defaults(), arcs: Boolean(now.arcs), names: copy(now.names) });
    this.draft.hubName = this.app.gate.name || "";
    this._show();
    this.go(this.app.gate.connected ? "name" : "connect");
  }

  // A setup was half done when the tab closed: ask to carry on.
  resume(progress) {
    this._reset("flow", progress.draft);
    this.resumeAt = SPINE_IDS.includes(progress.step) ? progress.step : "connect";
    this._show();
    this.go("carry");
  }

  // "Robot setup": the summary of the saved setup.
  openSetup({ errors = [] } = {}) {
    this._reset("edit", copy(this.app.config()));
    this.errors = errors;
    this._show();
    this.go("summary");
  }

  async close() {
    await this._endProbe();
    this.root.hidden = true;
    document.body.classList.remove("onboarding-open");
    this.root.replaceChildren();
  }

  async _endProbe() {
    const probe = this.probe;
    this.probe = null;
    this.builtKey = "";
    if (probe) await probe.finish();
    this.app.gate.closed = false;
  }

  // Get the setup program running (once): close the gate, halt whatever runs, start it.
  async _probe() {
    if (this.probe) return this.probe;
    const { gate, hub } = this.app;
    // End the program on the hub (if any) while the Session can still hear it stop;
    // only then take the hub for the setup. The code itself is kept either way.
    const session = this.app.session;
    if (session.canStop()) await session.stop();
    else if (session.state.debug) await session.restart();
    for (let i = 0; i < 50 && hub.running; i++) await new Promise((r) => setTimeout(r, 40));
    gate.closed = true;
    const probe = new SetupProbe(hub);
    this.probe = probe;
    try {
      this.ports = await probe.start();
    } catch (e) {
      this.probe = null;
      probe.close();
      throw e;
    }
    return probe;
  }

  async _build() {
    const key = JSON.stringify(this.draft.drive);
    if (key === this.builtKey) return;
    await this.probe.buildDrive(this.draft.drive);
    this.builtKey = key;
  }

  // ------------------------------------------------------------ moving between steps

  _spineStep(step = this.step) {
    const s = PART_OF[step] || step;
    return SPINE_IDS.includes(s) ? s : null;
  }

  go(step, extra = {}) {
    this.step = step;
    this.extra = extra;
    this.sim = extra.sim || [];
    const spineStep = this._spineStep(step);
    if (this.mode === "flow" && spineStep) {
      try {
        store.saveProgress(this.app.storage, spineStep, this.draft);
      } catch {
        // storage full or off: the setup still works, it just won't survive a reload
      }
    }
    const view = this[`_view_${step}`](extra);
    this.simBox = h("div", { class: "sim-bubble", hidden: true, "aria-live": "polite" });
    this.root.replaceChildren(
      h(
        "div",
        { class: "ob-card", "data-step": step, "data-mode": this.mode },
        this.app.hub.isFake && h("span", { class: "badge ob-badge", title: "No real robot: a pretend one stands in" }, icon("robot", 18), "Pretend robot"),
        this._spine(spineStep),
        this.app.hub.isFake && this.simBox,
        view,
        this._foot(),
      ),
    );
    this._renderSim();
    const focus = this.root.querySelector("[data-autofocus]") || this.root.querySelector(".ob-card .btn.primary");
    focus?.focus();
  }

  // "Step 3 of 8", and the steps in order (or, while changing one part, what's changing).
  _spine(spineStep) {
    if (this.returnTo || this.mode === "edit") {
      if (spineStep === "summary") return null;
      const label = SPINE.find(([id]) => id === spineStep)?.[1] || "";
      return h("p", { class: "ob-crumb" }, this.mode === "edit" ? "Robot setup" : "All set", " › ", h("strong", {}, `Changing: ${label.toLowerCase()}`));
    }
    if (!spineStep) return null;
    const at = SPINE_IDS.indexOf(spineStep);
    return h(
      "nav",
      { class: "ob-spine", "aria-label": "Setup steps" },
      h("p", { class: "ob-step-of", "data-value": "step-of" }, `Step ${at + 1} of ${SPINE.length}`, h("span", {}, `: ${SPINE[at][1]}`)),
      h(
        "ol",
        { class: "ob-progress" },
        ...SPINE.map(([id, label], i) =>
          h("li", { class: i < at ? "done" : i === at ? "now" : "", "data-spine": id, "aria-current": i === at ? "step" : null }, label, OPTIONAL.has(id) && h("small", {}, "can skip")),
        ),
      ),
    );
  }

  _backTarget() {
    if (this.returnTo) return "summary";
    if (this.mode === "edit") return null;
    return BACK[this.step] || null;
  }

  _foot() {
    const back = this._backTarget();
    // (Robot setup's own page has "Back to driving" at the top.)
    const leave = (this.mode === "edit" && !(this.step === "summary" && !this.returnTo)) || (this.mode === "flow" && this.app.hasSetup());
    if (!back && !leave) return null;
    return h(
      "div",
      { class: "ob-foot" },
      back && h("button", { type: "button", class: "btn ghost", "data-action": "ob-back", onclick: () => this.back() }, icon("left", 20), "Back"),
      leave && h("button", { type: "button", class: "btn ghost ob-leave", "data-action": "ob-leave", onclick: () => this._leave() }, "Back to driving"),
    );
  }

  back() {
    if (this.busy) return; // the hub is in the middle of something: wait for it
    const target = this._backTarget();
    if (!target) return;
    if (this.returnTo) {
      // Changing one part, and changed our mind: put the rest back as it was.
      this.draft = this.mode === "edit" ? copy(this.app.config()) : this.snapshot || this.draft;
      this.returnTo = null;
      this.snapshot = null;
      this.target = null;
    }
    this.go(target);
  }

  async _leave() {
    if (this.busy) return;
    if (this.mode === "flow") {
      try {
        store.clearProgress(this.app.storage);
      } catch {
        // nothing saved
      }
    }
    await this.close();
    this.app.cancel();
  }

  // A step is done: on to the next one, or back to the summary when it was a Change.
  _after(next) {
    if (this.returnTo) {
      this.returnTo = null;
      this.snapshot = null;
      if (this.mode === "edit" && !this._commit()) return;
      this.go("summary");
      return;
    }
    this.go(next);
  }

  // Robot setup: save the draft as the setup. False (and the reason on the summary) if it can't be.
  _commit() {
    const check = store.validate(this.draft);
    if (!check.ok) {
      this.errors = check.errors;
      this.draft = copy(this.app.config());
      this.go("summary");
      return false;
    }
    const cfg = store.normalize(this.draft);
    this.app.save(cfg);
    this.draft = copy(cfg);
    this.errors = [];
    return true;
  }

  // Go to a step that needs the hub, connecting first if it isn't.
  _withHub(step) {
    if (this.app.gate.connected) this.go(step);
    else {
      this.target = step;
      this.go("connect", { again: true });
    }
  }

  // A summary row's Change: redo that part only.
  change(id, name) {
    if (this.busy) return;
    this.snapshot = copy(this.draft);
    this.returnTo = "summary";
    if (id === "name") this.go("name");
    else if (id === "hub" || id === "motors") this._withHub("motors");
    else if (id === "wheel") this._withHub("wheel");
    else if (id === "axle") this._withHub("turn");
    else if (id === "attachments") this.go("attachments", { only: true, editing: name === undefined ? "new" : name });
  }

  _renderSim() {
    if (!this.simBox) return;
    this.simBox.hidden = !this.sim.length;
    this.simBox.replaceChildren(h("span", { class: "sim-who" }, "The pretend robot says…"), ...this.sim.map((t) => h("p", { class: "sim-text" }, t)));
  }

  _error(err, retry, retryLabel = "Try again") {
    return h(
      "div",
      { class: "ob-error", role: "alert" },
      h("p", {}, icon("warn"), " ", err),
      this.probe?.errors?.length ? h("pre", { class: "hub-says" }, this.probe.errors.join("\n")) : null,
      h("button", { type: "button", class: "btn primary", onclick: retry }, retryLabel),
    );
  }

  // Run something that talks to the hub, showing "working" and any error on this step.
  async _work(label, fn, nested = false) {
    // A second click while the hub is busy does nothing; a step that leads straight
    // into the next one (start -> first wiggle) is nested, not a second click.
    if (this.busy && !nested) return;
    const outer = !this.busy;
    this.busy = true;
    const card = this.root.querySelector(".ob-card");
    const working = h("div", { class: "ob-working", role: "status" }, h("span", { class: "spinner dark" }), label);
    card?.querySelector(".ob-actions")?.replaceWith(working);
    card?.querySelector(".ob-skip")?.setAttribute("hidden", "");
    try {
      await fn();
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      const lost = !this.app.gate.connected;
      if (this.probe && (lost || /stopped|closed|didn't answer/.test(message))) {
        const p = this.probe;
        this.probe = null;
        this.builtKey = "";
        p.close();
      }
      const step = this.step;
      working.replaceWith(
        this._error(message, () => (lost ? ((this.target = this._spineStep(step) || step), this.go("connect", { again: true })) : this.go(step, this.extra)), lost ? "Connect again" : "Try again"),
      );
    } finally {
      if (outer) this.busy = false;
    }
  }

  // "Skip for now", and what skipping costs, on an optional step (not while changing one part).
  _skip(next, cost) {
    if (this.returnTo) return null;
    return h(
      "div",
      { class: "ob-skip" },
      h("button", { type: "button", class: "btn", "data-action": "ob-skip", onclick: () => this.go(next) }, "Skip for now"),
      h("p", { class: "hint" }, `If you skip: ${cost}.`),
    );
  }

  // ------------------------------------------------------------ welcome, carry on, connect

  _view_welcome() {
    return h(
      "div",
      { class: "ob-welcome" },
      // The team's pixel-art header, as on the driving screen.
      h("div", { class: "ob-hero" }, pixelCanvas(spritePixels(), 4, "The Capybara Warrior"), pixelCanvas(titlePixels("RUNFORGE"), 6, "RunForge")),
      h("h1", {}, "Drive it. Fix it. Forge the code."),
      h("p", { class: "lead" }, "Drive your robot to a mission spot with the arrow keys. RunForge writes the Pybricks code to drive there again, and runs it to test if it repeats."),
      h(
        "div",
        { class: "ob-actions column" },
        h("button", { type: "button", class: "btn primary huge", "data-action": "ob-connect", "data-autofocus": true, onclick: () => this.go("connect") }, icon("bluetooth", 32), "Set up your robot"),
        h(
          "div",
          { class: "row" },
          h("button", { type: "button", class: "btn", "data-action": "ob-demo", onclick: () => this.app.demo() }, icon("robot"), "Try it without a robot"),
          h("button", { type: "button", class: "btn", "data-action": "ob-import", onclick: () => this.app.importFile() }, icon("file"), "Load a setup file"),
        ),
        h("p", { class: "hint" }, "You need a hub with Pybricks firmware 3.3 or newer, and Chrome or Edge on a laptop or Chromebook. Setting up takes about 5 minutes."),
      ),
    );
  }

  _view_carry() {
    const at = SPINE_IDS.indexOf(this.resumeAt);
    const needsHub = NEEDS_HUB.has(this.resumeAt) && !this.app.gate.connected;
    const carryOn = () => {
      if (needsHub) {
        this.target = this.resumeAt;
        this.go("connect", { again: true });
      } else this.go(this.resumeAt);
    };
    const again = () => {
      try {
        store.clearProgress(this.app.storage);
      } catch {
        // nothing saved
      }
      this.start();
    };
    return h(
      "div",
      {},
      h("h1", {}, `Carry on setting up ${store.robotName(this.draft)}?`),
      h("p", { class: "lead" }, `You got to step ${at + 1} of ${SPINE.length}: ${SPINE[at][1]}.`),
      needsHub && h("p", { class: "hint" }, "That step needs the robot, so you'll connect the hub again first."),
      h(
        "div",
        { class: "ob-actions" },
        h("button", { type: "button", class: "btn primary huge", "data-action": "ob-carry-on", "data-autofocus": true, onclick: carryOn }, icon("play", 28), "Carry on"),
        h("button", { type: "button", class: "btn", "data-action": "ob-start-again", onclick: again }, icon("restart"), "Start again"),
      ),
    );
  }

  // After connecting: where the steps were going, or the name.
  _connected() {
    const target = this.target;
    this.target = null;
    if (this.mode === "flow" && !this.returnTo && this.app.gate.name && !target) this.draft.hubName = this.app.gate.name;
    this.go(target || "name");
  }

  _view_connect({ error, again } = {}) {
    const gate = this.app.gate;
    if (gate.connected && !error) {
      return h(
        "div",
        {},
        h("h1", {}, "Hub connected"),
        h("p", { class: "lead" }, "Connected to ", h("strong", {}, gate.name || "the hub"), "."),
        h(
          "div",
          { class: "ob-actions" },
          h("button", { type: "button", class: "btn primary huge", "data-action": "ob-next", "data-autofocus": true, onclick: () => this._connected() }, "Next"),
          h("button", { type: "button", class: "btn", "data-action": "ob-other-hub", onclick: async () => (await this._endProbe(), await gate.disconnect(), this.go("connect")) }, icon("bluetooth"), "Use a different hub"),
        ),
      );
    }
    const connect = () =>
      this._work("Pick your hub in the list… (turn it on first: blinking blue light)", async () => {
        try {
          await gate.connect();
        } catch (e) {
          this.go("connect", { error: e, again });
          return;
        }
        this._connected();
      });
    const help = error ? connectHelp(error) : null;
    return h(
      "div",
      {},
      h("h1", {}, again ? "Connect the hub again" : "Connect your hub"),
      again && h("p", { class: "lead" }, "The next step drives the robot, so RunForge needs the hub."),
      h("ol", { class: "ob-list" }, h("li", {}, "Turn the hub on. Its light blinks blue."), h("li", {}, "Press Connect, pick the hub in the list, then press Pair.")),
      help && h("div", { class: "ob-error", role: "alert" }, h("p", {}, icon("warn"), " ", help)),
      h(
        "div",
        { class: "ob-actions" },
        h("button", { type: "button", class: "btn primary huge", "data-action": "ob-do-connect", "data-autofocus": true, onclick: connect }, icon("bluetooth", 32), error ? "Try again" : "Connect"),
      ),
    );
  }

  // ------------------------------------------------------------ the name

  _view_name() {
    const gate = this.app.gate;
    const suggested = this.draft.robotName || (gate.connected ? gate.name : "") || this.draft.hubName || "";
    const robot = h("input", { type: "text", class: "text-input big", "data-field": "robot-name", maxlength: 40, value: suggested, placeholder: "Chompy", "aria-label": "The robot's name", "data-autofocus": true, autocomplete: "off", spellcheck: "false" });
    const team = h("input", { type: "text", class: "text-input", "data-field": "team", maxlength: 40, value: this.draft.team && this.draft.team !== "My Team" ? this.draft.team : "", placeholder: "you can leave it empty", "aria-label": "Team name", autocomplete: "off" });
    const form = h(
      "form",
      { class: "ob-measure" },
      h("label", { class: "field" }, h("span", { class: "field-label" }, "Robot name"), robot),
      h("p", { class: "hint" }, (gate.name || this.draft.hubName) ? "It starts as the hub's own name: type the name your team calls it. It goes at the top of the screen." : "It goes at the top of the screen and on the setup file."),
      h("label", { class: "field" }, h("span", { class: "field-label" }, "Team name (optional)"), team),
      h("div", { class: "ob-actions" }, h("button", { type: "submit", class: "btn primary huge", "data-action": "ob-name-next" }, this.returnTo ? "Save" : "Next")),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      this.draft.robotName = robot.value.trim();
      this.draft.team = team.value.trim();
      this._after("motors");
    });
    setTimeout(() => robot.select(), 0);
    return h("div", {}, h("h1", {}, "What's your robot called?"), form);
  }

  // ------------------------------------------------------------ the motors

  _view_motors() {
    const begin = () =>
      this._work("Starting the setup on the hub…", async () => {
        await this._probe();
        if (!this.ports.length) {
          this.go("nomotors");
          return;
        }
        this.draft = newDraft(this.draft);
        this.draft.measured = { ...this.draft.measured, motors: false };
        this.asked = [];
        await this._next(true);
      });
    const known = this.draft.measured?.motors && driveReady(this.draft);
    return h(
      "div",
      {},
      h("h1", {}, "Find the motors"),
      h("p", { class: "lead" }, "RunForge turns each motor a little and asks what moved. Put the robot on the table with room in front and behind, and watch it."),
      h("p", { class: "hint" }, "Each motor plugs into a port on the hub with a letter, A to F. You'll see which letter each one is."),
      known && portChips(this.draft),
      h(
        "div",
        { class: "ob-actions" },
        h("button", { type: "button", class: "btn primary huge", "data-action": "ob-start-motors", "data-autofocus": true, onclick: begin }, icon("search", 28), known ? "Find them again" : "Start"),
        known && !this.returnTo && h("button", { type: "button", class: "btn", "data-action": "ob-keep-motors", onclick: () => this.go("check") }, "Keep these"),
      ),
    );
  }

  _view_nomotors() {
    return h(
      "div",
      {},
      h("h1", {}, "No motors found"),
      h("p", { class: "lead" }, "The hub has no motors plugged in. Plug the wheel motors in, then try again."),
      h("div", { class: "ob-actions" }, h("button", { type: "button", class: "btn primary huge", onclick: () => this._restartProbe("motors") }, "Try again")),
    );
  }

  async _restartProbe(step) {
    const p = this.probe;
    this.probe = null;
    this.builtKey = "";
    if (p) await p.finish();
    this.go(step);
  }

  // Wiggle the next port, or move on when every port has been asked about.
  async _next(nested = false) {
    const port = nextPortToWiggle(this.ports, this.draft, this.asked);
    if (!port) {
      if (driveReady(this.draft)) {
        this.draft.measured = { ...this.draft.measured, motors: true };
        this.go("check");
      } else this.go("nowheels");
      return;
    }
    this.go("ask", { port, wiggling: true });
    await this._wiggle(port, nested);
  }

  async _wiggle(port, nested = false) {
    this.sim = [];
    this._renderSim();
    await this._work(`Wiggling the motor on port ${port}… watch the robot`, async () => {
      await this.probe.wiggle(port);
      this.go("ask", { port, wiggling: false, sim: this.sim.slice() });
    }, nested);
  }

  _view_ask({ port, wiggling }) {
    const answer = (value) => {
      this.draft = applyWiggleAnswer(this.draft, port, value);
      this.asked.push(port);
      this._next();
    };
    return h(
      "div",
      {},
      h("h1", {}, "I just wiggled one motor. What moved?"),
      h("p", { class: "ob-port" }, h("span", { class: "port-letter big", "data-port": port }, port), `This motor is on port ${port}.`),
      portChips(this.draft),
      h(
        "div",
        { class: "answers", role: "group", "aria-label": "What moved" },
        ...ANSWERS.map(([value, label]) =>
          h("button", { type: "button", class: "answer", "data-answer": value, disabled: wiggling, onclick: () => answer(value) }, picture(value), h("span", {}, label)),
        ),
      ),
      h(
        "div",
        { class: "ob-actions" },
        h("button", { type: "button", class: "btn", "data-action": "ob-wiggle-again", disabled: wiggling, onclick: () => this._wiggle(port) }, icon("undo"), "Wiggle it again"),
      ),
    );
  }

  _view_nowheels() {
    const d = this.draft.drive;
    const missing = [!d.left && "the left wheel", !d.right && "the right wheel"].filter(Boolean).join(" or ");
    return h(
      "div",
      {},
      h("h1", {}, "The wheels weren't both found"),
      h("p", { class: "lead" }, `Every motor was wiggled, but none was picked as ${missing}. Check that both wheel motors are plugged in, then try again and watch the wheels closely.`),
      h("div", { class: "ob-actions" }, h("button", { type: "button", class: "btn primary huge", "data-action": "ob-retry-motors", onclick: () => this._retryMotors() }, "Try again")),
    );
  }

  async _retryMotors() {
    this.draft = newDraft(this.draft);
    this.draft.measured = { ...this.draft.measured, motors: false };
    this.asked = [];
    if (!this.probe) {
      this.go("motors");
      return;
    }
    await this._next();
  }

  _view_check({ asked } = {}) {
    const drive = () =>
      this._work(`Driving forward ${CHECK_MM} mm…`, async () => {
        await this._probe();
        await this._build();
        await this.probe.straight(CHECK_MM);
        this.go("check", { asked: true, sim: this.sim.slice() });
      });
    if (!asked) {
      return h(
        "div",
        {},
        h("h1", {}, "Check the drive"),
        portChips(this.draft),
        h("p", { class: "lead" }, `The robot will drive forward ${CHECK_MM} mm. Give it some room in front.`),
        h("div", { class: "ob-actions" }, h("button", { type: "button", class: "btn primary huge", "data-action": "ob-check-drive", "data-autofocus": true, onclick: drive }, icon("up", 28), `Drive ${CHECK_MM} mm`)),
      );
    }
    const yes = () => {
      this.draft.measured = { ...this.draft.measured, motors: true };
      if (this.app.gate.connected && this.app.gate.name) this.draft.hubName = this.app.gate.name;
      this._after("wheel");
    };
    return h(
      "div",
      {},
      h("h1", {}, "Did it drive straight forward?"),
      h(
        "div",
        { class: "ob-actions column" },
        h("button", { type: "button", class: "btn primary huge", "data-action": "ob-check-yes", onclick: yes }, icon("check", 28), "Yes, straight forward"),
        h(
          "div",
          { class: "row" },
          h("button", { type: "button", class: "btn", "data-action": "ob-check-backward", onclick: () => ((this.draft = flipBothDrive(this.draft)), this.go("check")) }, icon("down"), "No, it went backward"),
          h("button", { type: "button", class: "btn", "data-action": "ob-check-spun", onclick: () => this._retryMotors() }, icon("turnRight"), "No, it spun or curved"),
        ),
      ),
    );
  }

  // ------------------------------------------------------------ the sizes

  _view_wheel({ driven, result } = {}) {
    const drive = () =>
      this._work(`Driving ${DRIVE_MM} mm… measure where it stops`, async () => {
        await this._probe();
        await this._build();
        await this.probe.straight(DRIVE_MM);
        this.go("wheel", { driven: true, sim: this.sim.slice() });
      });
    const skip = this._skip("turn", skipCost("wheel", "distances will be roughly right, not exact"));
    const wheel = this.draft.drive.wheelDiameter;
    if (result) {
      return h(
        "div",
        {},
        h("h1", {}, "Wheels measured"),
        h("p", { class: "result" }, "Wheel size: ", h("s", {}, `${result.before} mm`), " → ", h("strong", { "data-value": "wheel" }, `${result.after} mm`)),
        h("p", { class: "lead" }, "Drive again to check it: now it should go exactly 500 mm."),
        h(
          "div",
          { class: "ob-actions" },
          h("button", { type: "button", class: "btn primary huge", "data-action": "ob-next", "data-autofocus": true, onclick: () => this._after("turn") }, this.returnTo ? "Done" : "Next: turns"),
          h("button", { type: "button", class: "btn", "data-action": "ob-again", onclick: () => this.go("wheel") }, icon("undo"), "Measure again"),
        ),
      );
    }
    if (!driven) {
      return h(
        "div",
        {},
        h("h1", {}, "Measure the wheels"),
        h("p", { class: "lead" }, `Put a ruler or tape measure next to the robot. It will drive ${DRIVE_MM} mm.`),
        h("p", { class: "hint" }, `Wheel size now: ${wheel} mm${this.draft.measured?.wheel ? " (measured)" : ""}.`),
        h("div", { class: "ob-actions" }, h("button", { type: "button", class: "btn primary huge", "data-action": "ob-drive-500", "data-autofocus": true, onclick: drive }, icon("up", 28), `Drive ${DRIVE_MM} mm`)),
        skip,
      );
    }
    const input = h("input", { type: "number", class: "num-input", "data-field": "real-mm", min: 100, max: 1000, step: 1, inputmode: "numeric", placeholder: String(DRIVE_MM), "aria-label": "How far it really went, in mm", "data-autofocus": true });
    const error = h("p", { class: "field-error", role: "alert" });
    const use = (mm) => {
      try {
        const after = store.calibratedWheel(wheel, DRIVE_MM, Number(mm));
        this.draft.drive.wheelDiameter = after;
        this.draft.measured = { ...this.draft.measured, wheel: true };
        this.go("wheel", { result: { before: wheel, after } });
      } catch (e) {
        error.textContent = e.message;
      }
    };
    const form = h(
      "form",
      { class: "ob-measure" },
      h("label", { class: "field" }, h("span", { class: "field-label" }, "Millimetres it really drove"), h("span", { class: "with-unit" }, input, h("span", { class: "unit" }, "mm"))),
      error,
      h(
        "div",
        { class: "ob-actions" },
        h("button", { type: "submit", class: "btn primary huge", "data-action": "ob-use-mm" }, "Use this"),
        h("button", { type: "button", class: "btn", onclick: () => use(DRIVE_MM) }, `Exactly ${DRIVE_MM} mm`),
        h("button", { type: "button", class: "btn ghost", onclick: drive }, icon("undo"), "Drive again"),
      ),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (input.value === "") {
        error.textContent = "Type how far it went, in mm.";
        return;
      }
      use(input.value);
    });
    return h("div", {}, h("h1", {}, "How far did it really go?"), h("p", { class: "lead" }, `It was asked to drive ${DRIVE_MM} mm. Measure from where it started to where it stopped.`), form, skip);
  }

  _view_turn({ turned, result } = {}) {
    const spin = () =>
      this._work("Spinning 4 full turns… watch where its nose ends up", async () => {
        await this._probe();
        await this._build();
        await this.probe.turn(TURN_DEG);
        this.go("turn", { turned: true, sim: this.sim.slice() });
      });
    const skip = this._skip("attachments", skipCost("axle", "arcs will be roughly right, not exact"));
    const axle = this.draft.drive.axleTrack;
    if (result) {
      return h(
        "div",
        {},
        h("h1", {}, "Turns measured"),
        h("p", { class: "result" }, "Wheel spacing: ", h("s", {}, `${result.before} mm`), " → ", h("strong", { "data-value": "axle" }, `${result.after} mm`)),
        h("p", { class: "lead" }, "Spin again to check it: now it should land back where it started."),
        h(
          "div",
          { class: "ob-actions" },
          h("button", { type: "button", class: "btn primary huge", "data-action": "ob-next", "data-autofocus": true, onclick: () => this._after("attachments") }, this.returnTo ? "Done" : "Next: attachments"),
          h("button", { type: "button", class: "btn", "data-action": "ob-again", onclick: () => this.go("turn") }, icon("undo"), "Measure again"),
        ),
      );
    }
    if (!turned) {
      return h(
        "div",
        {},
        h("h1", {}, "Measure the turns"),
        h("p", { class: "lead" }, "Line the robot's nose up with something, like a line on the table. It will spin 4 full turns to the right."),
        h("p", { class: "hint" }, `Wheel spacing now: ${axle} mm${this.draft.measured?.axle ? " (measured)" : ""}.`),
        h("div", { class: "ob-actions" }, h("button", { type: "button", class: "btn primary huge", "data-action": "ob-spin", "data-autofocus": true, onclick: spin }, icon("turnRight", 28), "Spin 4 turns")),
        skip,
      );
    }
    const input = h("input", { type: "number", class: "num-input", "data-field": "real-deg", min: 720, max: 2160, step: 1, inputmode: "numeric", value: TURN_DEG, "aria-label": "How far it really turned, in degrees", "data-autofocus": true });
    const error = h("p", { class: "field-error", role: "alert" });
    const use = (deg) => {
      try {
        const after = store.calibratedAxle(axle, TURN_DEG, Number(deg));
        this.draft.drive.axleTrack = after;
        this.draft.measured = { ...this.draft.measured, axle: true };
        this.go("turn", { result: { before: axle, after } });
      } catch (e) {
        error.textContent = e.message;
      }
    };
    const nudge = (by) => () => (input.value = String((Number(input.value) || TURN_DEG) + by));
    const form = h(
      "form",
      { class: "ob-measure" },
      h(
        "label",
        { class: "field" },
        h("span", { class: "field-label" }, "Degrees it really turned"),
        h(
          "span",
          { class: "with-unit" },
          h("button", { type: "button", class: "btn small", "aria-label": "5 degrees less", onclick: nudge(-5) }, "−5"),
          input,
          h("span", { class: "unit" }, "°"),
          h("button", { type: "button", class: "btn small", "aria-label": "5 degrees more", onclick: nudge(5) }, "+5"),
        ),
      ),
      h("p", { class: "hint" }, "4 full turns = 1440°. Stopped a bit short? Type less than 1440. Went a bit past? Type more. A quarter turn is 90°."),
      error,
      h(
        "div",
        { class: "ob-actions" },
        h("button", { type: "submit", class: "btn primary huge", "data-action": "ob-use-deg" }, "Use this"),
        h("button", { type: "button", class: "btn", onclick: () => use(TURN_DEG) }, "Exactly back where it started (1440)"),
        h("button", { type: "button", class: "btn ghost", "data-action": "ob-wrong-way", onclick: () => ((this.draft = swapDriveSides(this.draft)), this.go("turn")) }, "It turned left, not right"),
      ),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      use(input.value);
    });
    return h("div", {}, h("h1", {}, "How far did it really turn?"), h("p", { class: "lead" }, "It was asked to spin 4 full turns. Where does its nose point now?"), form, skip);
  }

  // ------------------------------------------------------------ attachments and gears

  // Save an attachment into the draft: a new one, or (old = its name before) a changed one.
  _putAttachment(old, name, gears) {
    const list = (this.draft.savedAttachments || []).slice();
    const at = old === null ? -1 : list.findIndex((a) => a.name === old);
    const item = { name, gears };
    const rest = list.filter((a, i) => i !== at && a.name !== name);
    if (at >= 0) rest.splice(Math.min(at, rest.length), 0, item);
    else rest.push(item);
    this.draft.savedAttachments = rest;
  }

  _dropAttachment(name) {
    this.draft.savedAttachments = (this.draft.savedAttachments || []).filter((a) => a.name !== name);
    for (const side of Object.keys(this.armAnswers)) if (this.armAnswers[side] === name) delete this.armAnswers[side];
  }

  // editing: null | "new" | "left" / "right" (the motor's question) | a saved attachment's name.
  // only: just that one form (a summary row's Change); Save or Delete goes back to the summary.
  _view_attachments({ editing = null, only = false } = {}) {
    const list = this.draft.savedAttachments || [];
    const formFor = (key) => {
      const saved = list.find((a) => a.name === key);
      const motorSide = key === "left" || key === "right" ? key : null;
      const old = saved ? saved.name : null;
      const done = () => (only ? this._after("summary") : this.go("attachments"));
      return attachmentForm(saved || {}, {
        title: only ? "" : saved ? `Change ${saved.name}` : motorSide ? `The attachment on port ${this.draft.attachments[motorSide].port}` : "Another attachment",
        saveLabel: "Save it",
        onSave: (name, gears) => {
          this._putAttachment(old, name, gears);
          if (motorSide) this.armAnswers[motorSide] = name;
          done();
        },
        onCancel: only ? null : () => this.go("attachments"),
        onDelete: saved
          ? () => {
              this._dropAttachment(saved.name);
              done();
            }
          : null,
      });
    };

    if (only) {
      const saved = list.find((a) => a.name === editing);
      return h("div", {}, h("h1", {}, saved ? `Change ${saved.name}` : "Add an attachment"), h("p", { class: "lead" }, "Its name, and the gears from the motor to the arm."), formFor(saved ? saved.name : "new"));
    }

    const arms = ["left", "right"].filter((side) => this.draft.attachments && this.draft.attachments[side]);
    const question = (side) => {
      const port = this.draft.attachments[side].port;
      const said = this.armAnswers[side];
      const head = h("p", { class: "arm-head" }, h("span", { class: "port-letter" }, port), `${side === "left" ? "Left" : "Right"} attachment motor, port ${port}`);
      if (editing === side) return h("div", { class: "arm-q", "data-arm": side }, head, formFor(side));
      let body;
      if (said === "no") body = h("div", { class: "row wrap" }, h("span", { class: "muted" }, "Nothing on it now."), h("button", { type: "button", class: "btn small ghost", onclick: () => (delete this.armAnswers[side], this.go("attachments")) }, "Change"));
      else if (said) body = h("p", { class: "arm-said" }, icon("check", 18), `On it now: ${said}`);
      else
        body = h(
          "div",
          { class: "row wrap" },
          h("span", { class: "arm-ask" }, "Is an attachment on it now?"),
          h("button", { type: "button", class: "btn small", "data-action": "arm-yes", onclick: () => this.go("attachments", { editing: side }) }, "Yes"),
          h("button", { type: "button", class: "btn small", "data-action": "arm-no", onclick: () => ((this.armAnswers[side] = "no"), this.go("attachments")) }, "No"),
        );
      return h("div", { class: "arm-q", "data-arm": side }, head, body);
    };

    const savedRows = list.map((a) =>
      editing === a.name
        ? h("li", { class: "editing" }, formFor(a.name))
        : h(
            "li",
            { "data-attachment": a.name },
            h("span", { class: "saved-name" }, a.name),
            h("span", { class: "saved-gears" }, `gears ${gearsText(a.gears)}`),
            h("button", { type: "button", class: "btn small ghost", "data-action": "attachment-edit", onclick: () => this.go("attachments", { editing: a.name }) }, "Change"),
          ),
    );

    return h(
      "div",
      {},
      h("h1", {}, "Attachments and gears"),
      h("p", { class: "lead" }, "With the gears, the motor keys move the arm by the right amount."),
      arms.length ? arms.map(question) : h("p", { class: "hint" }, "No attachment motors were found. You can still save attachments for later."),
      list.length > 0 && h("div", { class: "saved-block" }, h("h3", {}, "Saved attachments"), h("ul", { class: "saved-list" }, ...savedRows)),
      editing === "new"
        ? formFor("new")
        : h("button", { type: "button", class: "btn", "data-action": "attachment-add", onclick: () => this.go("attachments", { editing: "new" }) }, icon("plus", 20), "Add another attachment"),
      h("p", { class: "hint" }, "Add the ones that aren't on the robot right now too: you pick which one is on in motor keys."),
      h(
        "div",
        { class: "ob-actions" },
        h("button", { type: "button", class: "btn primary huge", "data-action": "ob-attachments-next", onclick: () => this._after("summary") }, this.returnTo ? "Done" : "Next: check everything"),
      ),
      this._skip("summary", "the motor keys turn the motor, not the arm, until you add the gears"),
    );
  }

  // ------------------------------------------------------------ the summary (and "Robot setup")

  _view_summary() {
    const flow = this.mode === "flow";
    const cfg = store.normalize(this.draft);
    const rows = store.summary(cfg);
    const errorBox = this.errors.length
      ? h("div", { class: "ob-error", role: "alert" }, h("p", {}, icon("warn"), " Fix this first:"), h("ul", {}, ...this.errors.map((e) => h("li", {}, e))))
      : null;
    const list = h(
      "ul",
      { class: "summary-list" },
      ...rows.map((row) =>
        h(
          "li",
          { class: row.flagged ? "flagged" : "", "data-row": row.id, "data-label": row.label },
          h("span", { class: "sum-label" }, row.label),
          h("span", { class: "sum-value" }, row.value, row.flagged && h("span", { class: "flag", "data-flag": row.id }, icon("warn", 16), row.flagged)),
          h("button", { type: "button", class: "btn small", "data-action": "change", "data-change": row.id, "data-name": row.name ?? null, "aria-label": `Change: ${row.label}`, onclick: () => this.change(row.id, row.name) }, "Change"),
        ),
      ),
    );
    if (flow) {
      const finish = async () => {
        const check = store.validate(cfg);
        if (!check.ok) {
          this.errors = check.errors;
          this.go("summary");
          return;
        }
        try {
          store.clearProgress(this.app.storage);
        } catch {
          // nothing saved
        }
        await this.close();
        this.app.finish(cfg);
      };
      return h(
        "div",
        {},
        h("h1", {}, `${store.robotName(cfg)} is set up`),
        h("p", { class: "lead" }, "This is what RunForge knows about your robot. Something wrong? Change just that part."),
        errorBox,
        list,
        h("div", { class: "ob-actions" }, h("button", { type: "button", class: "btn primary huge", "data-action": "ob-finish", "data-autofocus": true, onclick: finish }, icon("play", 28), "Start driving")),
        h("p", { class: "hint" }, "You can change all of this later: Robot setup, at the top of the drive screen."),
      );
    }
    const exportIt = () => download(store.exportFileName(cfg), store.exportText(cfg), "application/json");
    const importIt = async () => {
      const text = await pickFile();
      if (text === null) return;
      try {
        const loaded = store.importText(text);
        this.app.save(loaded);
        this.draft = copy(loaded);
        this.errors = [];
        this.go("summary");
        toast("Setup loaded.", "ok");
      } catch (e) {
        this.errors = [e.message];
        this.go("summary");
      }
    };
    const different = async () => {
      const ok = await confirmBox({
        title: "Set up a different robot?",
        text: `This forgets everything about ${store.robotName(cfg)} in this browser (save it to a file first to keep it), then the setup starts again. Your code stays.`,
        okLabel: "Forget it and start again",
        danger: true,
      });
      if (ok) this.app.differentRobot();
    };
    return h(
      "div",
      {},
      h(
        "div",
        { class: "ob-title-row" },
        h("h1", {}, "Robot setup"),
        h("button", { type: "button", class: "btn primary", "data-action": "ob-leave", "data-autofocus": true, onclick: () => this._leave() }, icon("play", 20), "Back to driving"),
      ),
      h("p", { class: "lead" }, `Everything RunForge knows about ${store.robotName(cfg)}. Change one part: the rest stays as it is.`),
      errorBox,
      list,
      h(
        "div",
        { class: "ob-files" },
        h("button", { type: "button", class: "btn", "data-action": "export", onclick: exportIt }, icon("download"), "Save setup to a file"),
        h("button", { type: "button", class: "btn", "data-action": "import", onclick: importIt }, icon("upload"), "Load a setup file"),
        h("button", { type: "button", class: "btn ghost danger-text", "data-action": "different-robot", onclick: different }, icon("restart"), "Set up a different robot"),
      ),
      h("p", { class: "hint" }, "The file is how the team's other laptops get the same setup."),
    );
  }
}

// Clear, specific help for a failed connect, by HubError code.
export function connectHelp(e) {
  const code = e && e.code;
  const own = e && e.message && !/^(No hub was picked\.|This browser can't use Bluetooth\. Try Chrome or Edge on a laptop\.)$/.test(e.message) ? e.message : "";
  if (code === "unsupported") return own || "This browser can't talk to a hub. Use Chrome or Edge on a laptop or Chromebook.";
  if (code === "cancelled") return own || "No hub was picked. Press Connect, choose your hub in the list, then Pair. Not in the list? Turn the hub on: its light blinks blue.";
  if (code === "firmware") return "That hub needs Pybricks firmware 3.3 or newer. Install it at code.pybricks.com, then connect again.";
  if (code === "timeout") return "The hub stopped answering. Turn it off and on again, keep it close to the laptop, then try again.";
  return (e && e.message) || "Couldn't connect. Turn the hub off and on, then try again.";
}
