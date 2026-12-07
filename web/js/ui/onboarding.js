// The guided setup: connect, find the motors by wiggling them, check the drive,
// calibrate (or skip), name the team, start driving. It replaces any config file.
//
// The setup program runs on the hub through SetupProbe (core/setup_flow.js). While it
// does, the Session's gate is closed, so the Session doesn't hear the setup program.

import { calibratedAxle, calibratedWheel, normalize, validate } from "../core/config.js";
import { SetupProbe, applyWiggleAnswer, driveReady, flipBothDrive, newDraft, nextPortToWiggle, swapDriveSides } from "../core/setup_flow.js";
import { h, icon, svg } from "./dom.js";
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

export class Onboarding {
  // root: the section to draw in. app: { gate, hub, session, config(), finish(cfg), cancel(), demo(), importFile() }
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.probe = null;
    this.draft = null;
    this.ports = [];
    this.asked = [];
    this.port = null;
    this.sim = [];
    this.step = "welcome";
    this.busy = false;
    this.fromSettings = false;
    this.builtKey = "";
    this._offSim = app.hub.on("sim", (text) => {
      this.sim.push(text);
      this.sim = this.sim.slice(-2);
      this._renderSim();
    });
  }

  get open() {
    return !this.root.hidden;
  }

  // Start at a step: "welcome", "motors" (find the motors again), "cal-wheel" (calibrate again).
  async start(step = "welcome", { fromSettings = false } = {}) {
    this.fromSettings = fromSettings;
    this.root.hidden = false;
    document.body.classList.add("onboarding-open");
    const config = this.app.config();
    this.draft = step === "motors" || step === "welcome" ? newDraft(config) : copy(config);
    this.asked = [];
    this.port = null;
    this.target = step;
    if (step !== "welcome" && !this.app.gate.connected) {
      this.go("connect");
      return;
    }
    this.go(step);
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

  // ------------------------------------------------------------ drawing

  go(step, extra = {}) {
    this.step = step;
    this.extra = extra;
    this.sim = extra.sim || [];
    const view = this[`_view_${step.replace("-", "_")}`](extra);
    const isFake = this.app.hub.isFake;
    this.simBox = h("div", { class: "sim-bubble", hidden: true, "aria-live": "polite" });
    const steps = ["connect", "motors", "check", "cal-wheel", "cal-turn", "team"];
    const at = steps.indexOf({ ask: "motors", "no-motors": "motors", "no-wheels": "motors" }[step] || step);
    this.root.replaceChildren(
      h(
        "div",
        { class: "ob-card", "data-step": step },
        isFake && h("span", { class: "badge ob-badge", title: "No real robot: a pretend one stands in" }, icon("robot", 18), "Pretend robot"),
        at >= 0 && h("ol", { class: "ob-progress", "aria-label": "Setup steps" }, ...["Connect", "Motors", "Check", "Wheels", "Turns", "Team"].map((label, i) => h("li", { class: i < at ? "done" : i === at ? "now" : "" }, label))),
        isFake && this.simBox,
        view,
        this.fromSettings && step !== "welcome" && h("button", { type: "button", class: "btn ghost ob-cancel", onclick: () => this._cancel() }, "Back to driving"),
      ),
    );
    this._renderSim();
    const focus = this.root.querySelector("[data-autofocus]") || this.root.querySelector(".ob-card .btn.primary");
    focus?.focus();
  }

  _renderSim() {
    if (!this.simBox) return;
    this.simBox.hidden = !this.sim.length;
    this.simBox.replaceChildren(h("span", { class: "sim-who" }, "The pretend robot says…"), ...this.sim.map((t) => h("p", { class: "sim-text" }, t)));
  }

  async _cancel() {
    await this.close();
    this.app.cancel();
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
      working.replaceWith(
        this._error(message, () => (lost ? this.go("connect") : this.go(this.step, this.extra)), lost ? "Connect again" : "Try again"),
      );
    } finally {
      if (outer) this.busy = false;
    }
  }

  // ------------------------------------------------------------ the steps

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
        h("button", { type: "button", class: "btn primary huge", "data-action": "ob-connect", "data-autofocus": true, onclick: () => this.go("connect") }, icon("bluetooth", 32), "Connect your hub"),
        h(
          "div",
          { class: "row" },
          h("button", { type: "button", class: "btn", "data-action": "ob-demo", onclick: () => this.app.demo() }, icon("robot"), "Try it without a robot"),
          h("button", { type: "button", class: "btn", "data-action": "ob-import", onclick: () => this.app.importFile() }, icon("file"), "Load a setup file"),
        ),
        h("p", { class: "hint" }, "You need a hub with Pybricks firmware 3.3 or newer, and Chrome or Edge on a laptop or Chromebook."),
      ),
    );
  }

  _view_connect({ error } = {}) {
    const connect = () =>
      this._work("Pick your hub in the list… (turn it on first: blinking blue light)", async () => {
        try {
          await this.app.gate.connect();
        } catch (e) {
          this.go("connect", { error: e });
          return;
        }
        const target = this.target === "welcome" ? "motors" : this.target;
        this.go(target);
      });
    const help = error ? connectHelp(error) : null;
    return h(
      "div",
      {},
      h("h1", {}, "Connect your hub"),
      h("ol", { class: "ob-list" }, h("li", {}, "Turn the hub on. Its light blinks blue."), h("li", {}, "Press Connect, pick the hub in the list, then press Pair.")),
      help && h("div", { class: "ob-error", role: "alert" }, h("p", {}, icon("warn"), " ", help)),
      h(
        "div",
        { class: "ob-actions" },
        h("button", { type: "button", class: "btn primary huge", "data-action": "ob-do-connect", "data-autofocus": true, onclick: connect }, icon("bluetooth", 32), error ? "Try again" : "Connect"),
        !this.fromSettings && h("button", { type: "button", class: "btn ghost", onclick: () => this.go("welcome") }, "Back"),
      ),
    );
  }

  _view_motors() {
    const begin = () =>
      this._work("Starting the setup on the hub…", async () => {
        await this._probe();
        if (!this.ports.length) {
          this.go("no-motors");
          return;
        }
        this.draft = newDraft(this.app.config());
        this.asked = [];
        await this._next(true);
      });
    return h(
      "div",
      {},
      h("h1", {}, "Find the motors"),
      h("p", { class: "lead" }, "RunForge turns each motor a little and asks what moved. Put the robot on the table with room in front and behind, and watch it."),
      h("div", { class: "ob-actions" }, h("button", { type: "button", class: "btn primary huge", "data-action": "ob-start-motors", "data-autofocus": true, onclick: begin }, icon("search", 28), "Start")),
    );
  }

  _view_no_motors() {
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
      this.go(driveReady(this.draft) ? "check" : "no-wheels");
      return;
    }
    this.port = port;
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
    const found = [];
    const d = this.draft;
    if (d.drive.left) found.push(`left wheel: port ${d.drive.left.port}`);
    if (d.drive.right) found.push(`right wheel: port ${d.drive.right.port}`);
    if (d.attachments.left) found.push(`left attachment: port ${d.attachments.left.port}`);
    if (d.attachments.right) found.push(`right attachment: port ${d.attachments.right.port}`);
    const answer = (value) => {
      this.draft = applyWiggleAnswer(this.draft, port, value);
      this.asked.push(port);
      this._next();
    };
    return h(
      "div",
      {},
      h("h1", {}, "I just wiggled one motor. What moved?"),
      h("p", { class: "ob-port" }, `Motor on port ${port}`, found.length ? h("span", { class: "found" }, ` · found so far: ${found.join(", ")}`) : null),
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

  _view_no_wheels() {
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
    this.draft = newDraft(this.app.config());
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
        h("p", { class: "lead" }, `The robot will drive forward ${CHECK_MM} mm. Give it some room in front.`),
        h("div", { class: "ob-actions" }, h("button", { type: "button", class: "btn primary huge", "data-action": "ob-check-drive", "data-autofocus": true, onclick: drive }, icon("up", 28), `Drive ${CHECK_MM} mm`)),
      );
    }
    return h(
      "div",
      {},
      h("h1", {}, "Did it drive straight forward?"),
      h(
        "div",
        { class: "ob-actions column" },
        h("button", { type: "button", class: "btn primary huge", "data-action": "ob-check-yes", onclick: () => this.go("cal-wheel") }, icon("check", 28), "Yes, straight forward"),
        h(
          "div",
          { class: "row" },
          h("button", { type: "button", class: "btn", "data-action": "ob-check-backward", onclick: () => ((this.draft = flipBothDrive(this.draft)), this.go("check")) }, icon("down"), "No, it went backward"),
          h("button", { type: "button", class: "btn", "data-action": "ob-check-spun", onclick: () => this._retryMotors() }, icon("turnRight"), "No, it spun or curved"),
        ),
      ),
    );
  }

  _skip(label = "Skip: keep the usual sizes") {
    return h("button", { type: "button", class: "btn ghost", "data-action": "ob-skip", onclick: () => this.go("team") }, label);
  }

  _view_cal_wheel({ driven, result } = {}) {
    const drive = (label) =>
      this._work(`Driving ${DRIVE_MM} mm… measure where it stops`, async () => {
        await this._probe();
        await this._build();
        await this.probe.straight(DRIVE_MM);
        this.go("cal-wheel", { driven: true, sim: this.sim.slice() });
      });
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
          h("button", { type: "button", class: "btn primary huge", "data-action": "ob-next", "data-autofocus": true, onclick: () => this.go("cal-turn") }, "Next: turns"),
          h("button", { type: "button", class: "btn", "data-action": "ob-again", onclick: () => this.go("cal-wheel") }, icon("undo"), "Measure again"),
        ),
      );
    }
    if (!driven) {
      return h(
        "div",
        {},
        h("h1", {}, "Measure the wheels"),
        h("p", { class: "lead" }, `Put a ruler or tape measure next to the robot. It will drive ${DRIVE_MM} mm.`),
        h("p", { class: "hint" }, `Wheel size now: ${wheel} mm. Skipping keeps it; you can calibrate later in the settings.`),
        h(
          "div",
          { class: "ob-actions" },
          h("button", { type: "button", class: "btn primary huge", "data-action": "ob-drive-500", "data-autofocus": true, onclick: drive }, icon("up", 28), `Drive ${DRIVE_MM} mm`),
          this._skip(),
        ),
      );
    }
    const input = h("input", { type: "number", class: "num-input", "data-field": "real-mm", min: 100, max: 1000, step: 1, inputmode: "numeric", placeholder: String(DRIVE_MM), "aria-label": "How far it really went, in mm", "data-autofocus": true });
    const error = h("p", { class: "field-error", role: "alert" });
    const use = (mm) => {
      try {
        const after = calibratedWheel(wheel, DRIVE_MM, Number(mm));
        this.draft.drive.wheelDiameter = after;
        this.go("cal-wheel", { result: { before: wheel, after } });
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
        this._skip(),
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
    return h("div", {}, h("h1", {}, "How far did it really go?"), h("p", { class: "lead" }, `It was asked to drive ${DRIVE_MM} mm. Measure from where it started to where it stopped.`), form);
  }

  _view_cal_turn({ turned, result } = {}) {
    const spin = () =>
      this._work("Spinning 4 full turns… watch where its nose ends up", async () => {
        await this._probe();
        await this._build();
        await this.probe.turn(TURN_DEG);
        this.go("cal-turn", { turned: true, sim: this.sim.slice() });
      });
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
          h("button", { type: "button", class: "btn primary huge", "data-action": "ob-next", "data-autofocus": true, onclick: () => this.go("team") }, "Next: team name"),
          h("button", { type: "button", class: "btn", "data-action": "ob-again", onclick: () => this.go("cal-turn") }, icon("undo"), "Measure again"),
        ),
      );
    }
    if (!turned) {
      return h(
        "div",
        {},
        h("h1", {}, "Measure the turns"),
        h("p", { class: "lead" }, "Line the robot's nose up with something, like a line on the table. It will spin 4 full turns to the right."),
        h("p", { class: "hint" }, `Wheel spacing now: ${axle} mm.`),
        h(
          "div",
          { class: "ob-actions" },
          h("button", { type: "button", class: "btn primary huge", "data-action": "ob-spin", "data-autofocus": true, onclick: spin }, icon("turnRight", 28), "Spin 4 turns"),
          this._skip("Skip: keep the wheel spacing"),
        ),
      );
    }
    const input = h("input", { type: "number", class: "num-input", "data-field": "real-deg", min: 720, max: 2160, step: 1, inputmode: "numeric", value: TURN_DEG, "aria-label": "How far it really turned, in degrees", "data-autofocus": true });
    const error = h("p", { class: "field-error", role: "alert" });
    const use = (deg) => {
      try {
        const after = calibratedAxle(axle, TURN_DEG, Number(deg));
        this.draft.drive.axleTrack = after;
        this.go("cal-turn", { result: { before: axle, after } });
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
        h("button", { type: "button", class: "btn ghost", "data-action": "ob-wrong-way", onclick: () => ((this.draft = swapDriveSides(this.draft)), this.go("cal-turn")) }, "It turned left, not right"),
        this._skip("Skip: keep the wheel spacing"),
      ),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      use(input.value);
    });
    return h("div", {}, h("h1", {}, "How far did it really turn?"), h("p", { class: "lead" }, "It was asked to spin 4 full turns. Where does its nose point now?"), form);
  }

  _view_team() {
    const input = h("input", { type: "text", class: "text-input big", "data-field": "team", maxlength: 40, placeholder: "My Team", value: this.draft.team && this.draft.team !== "My Team" ? this.draft.team : "", "aria-label": "Team name", "data-autofocus": true, autocomplete: "off" });
    const error = h("p", { class: "field-error", role: "alert" });
    const form = h(
      "form",
      { class: "ob-measure" },
      h("label", { class: "field" }, h("span", { class: "field-label" }, "Your team's name (you can leave it empty)"), input),
      error,
      h("div", { class: "ob-actions" }, h("button", { type: "submit", class: "btn primary huge", "data-action": "ob-finish" }, icon("play", 28), "Start driving")),
    );
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const cfg = normalize({ ...this.draft, team: input.value.trim() || "My Team" });
      const check = validate(cfg);
      if (!check.ok) {
        error.textContent = check.errors.join(" ");
        return;
      }
      await this.close();
      this.app.finish(cfg);
    });
    return h("div", {}, h("h1", {}, "Last thing: your team"), h("p", { class: "lead" }, "It goes at the top of the screen."), form);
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
