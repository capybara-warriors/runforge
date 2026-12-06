// The controls beside the map: the keys switch (drive / motor), the step size, the
// on-screen D-pad, the action buttons and, in motor mode, the two attachment motors with
// their gears. Every button says its key, so the keyboard is learnt by looking.

import { MOTOR_STEPS, STEPS } from "../core/session.js";
import { openDialog } from "./dialogs.js";
import { h, icon, setText, show } from "./dom.js";

const DIRS = [
  ["forward", "up", "Forward", "↑"],
  ["left", "turnLeft", "Turn left", "←"],
  ["right", "turnRight", "Turn right", "→"],
  ["back", "down", "Back", "↓"],
];
const MOTOR_DIRS = { forward: ["up", "Arm up", "↑"], back: ["down", "Arm down", "↓"], left: ["left", "Pick the left motor", "←"], right: ["right", "Pick the right motor", "→"] };

const REPEAT_DELAY = 380; // ms before a held button starts repeating
const REPEAT_EVERY = 160;

export class Controls {
  constructor(root, actions) {
    this.root = root;
    this.actions = actions;
    this._build();
  }

  _btn(cls, action, iconName, label, key, onclick, extra = {}) {
    return h(
      "button",
      { type: "button", class: `btn ${cls}`, "data-action": action, "aria-keyshortcuts": extra.aria || undefined, title: key ? `${label} (${key})` : label, onclick, ...extra.attrs },
      iconName && icon(iconName),
      h("span", { class: "btn-label" }, label),
      key && h("kbd", {}, key),
    );
  }

  _build() {
    const a = this.actions;
    // Drive keys / motor keys
    this.keysSwitch = h(
      "div",
      { class: "segmented keys-switch", role: "group", "aria-label": "What the arrows do" },
      h("button", { type: "button", class: "seg", "data-keys": "drive", onclick: () => a.setKeys("drive") }, icon("robot", 20), "Drive keys"),
      h("button", { type: "button", class: "seg motor", "data-keys": "motor", onclick: () => a.setKeys("motor") }, icon("motor", 20), "Motor keys", h("kbd", {}, "m")),
    );

    // Step size
    this.stepLabel = h("span", { class: "section-label" }, "Step size");
    this.steps = h("div", { class: "segmented steps", role: "group", "aria-label": "Step size" });
    this.stepButtons = [0, 1, 2, 3, 4].map((i) =>
      h("button", { type: "button", class: "seg step", "data-step": i, "data-level": i, onclick: () => a.setStep(i), title: `Step ${i + 1} (key ${i + 1})` }, h("span", { class: "step-text" }), h("span", { class: "step-sub" })),
    );
    this.steps.append(...this.stepButtons);
    const stepRow = h("div", { class: "step-row" }, h("div", { class: "row-head" }, this.stepLabel, h("span", { class: "keys-hint" }, h("kbd", {}, "["), h("kbd", {}, "]"), " or ", h("kbd", {}, "1"), "–", h("kbd", {}, "5"))), this.steps);

    // Motors (motor keys only)
    this.motorCards = { D: this._motorCard("D", "Left arm"), C: this._motorCard("C", "Right arm") };
    this.motors = h("div", { class: "motors" }, this.motorCards.D.root, this.motorCards.C.root);

    // D-pad
    this.pad = {};
    const cells = DIRS.map(([dir, iconName, label, key]) => {
      const b = h("button", { type: "button", class: `pad-btn pad-${dir}`, "data-dir": dir, "aria-label": label, title: `${label} (${key})` }, h("span", { class: "pad-icon" }, icon(iconName, 34)));
      this._holdable(b, dir);
      this.pad[dir] = b;
      return b;
    });
    // The middle of the D-pad marks a must-hit spot where the robot is (arcs on only).
    this.markBtn = h("button", { type: "button", class: "pad-mark", "data-action": "mark", "aria-label": "Mark a must-hit spot here", title: "Mark a must-hit spot here (p)", onclick: () => a.mark() }, icon("pin", 26), h("kbd", {}, "p"));
    this.padDot = h("div", { class: "pad-center", "aria-hidden": "true" });
    this.dpad = h("div", { class: "dpad", role: "group", "aria-label": "Arrows" }, ...cells, this.padDot, this.markBtn);

    // Actions
    this.undoBtn = this._btn("small", "undo", "undo", "Undo", "u", () => a.undo());
    this.noteBtn = this._btn("small", "note", "note", "Note", "#", () => a.note());
    this.stopBtn = this._btn("small stop", "stop", "stop", "Stop", "x", () => a.stop());
    this.newBtn = this._btn("small", "new", "plus", "New attempt", "n", () => a.newAttempt());
    this.copyBtn = this._btn("small", "copy", "copy", "Copy", "c", () => a.copy());
    this.grid = h("div", { class: "action-grid" }, this.undoBtn, this.noteBtn, this.copyBtn, this.stopBtn, this.newBtn);
    this.newBtn.classList.add("wide");

    this.mainBtn = h("button", { type: "button", class: "btn primary main-action", "data-action": "main", onclick: () => a.main() }, h("span", { class: "main-icon" }), h("span", { class: "btn-label" }), h("kbd", {}, "Enter"));

    this.root.append(
      this.keysSwitch,
      stepRow,
      this.motors,
      h("div", { class: "pad-row" }, this.dpad, h("div", { class: "pad-side" }, this.grid, this.mainBtn)),
    );
  }

  _motorCard(port, label) {
    const select = h("select", { class: "gears-select", "aria-label": `Gears on the ${label.toLowerCase()}`, "data-port": port });
    select.addEventListener("change", () => {
      const value = select.value;
      select.blur(); // give the arrows back to the robot (in a menu they'd change the gears)
      if (value === "__add") {
        select.value = this._attachName(port);
        this.addAttachment(port);
      } else {
        this.actions.putOn(port, value || null);
      }
    });
    const pick = h("button", { type: "button", class: "motor-pick", "data-motor": port, onclick: () => this.actions.pickMotor(port) }, h("span", { class: "motor-name" }, label), " ", h("span", { class: "motor-port" }));
    const root = h("div", { class: "motor-card", "data-motor": port }, pick, h("label", { class: "gears" }, select));
    return { root, pick, select };
  }

  _attachName(port) {
    return this._state?.attach?.[port]?.name || "";
  }

  // Ask for a new attachment's name and gears, then save it on that motor.
  addAttachment(port) {
    const name = h("input", { type: "text", class: "text-input", placeholder: "lift arm", autocomplete: "off", "aria-label": "Name", required: true });
    const gears = h("input", { type: "text", class: "text-input mono", placeholder: "[12, 36]", autocomplete: "off", "aria-label": "Gears", spellcheck: "false" });
    const form = h(
      "form",
      { class: "ask-form" },
      h("label", { class: "field" }, h("span", { class: "field-label" }, "What is it called?"), name),
      h("label", { class: "field" }, h("span", { class: "field-label" }, "Its gears, motor first"), gears),
      h("p", { class: "hint" }, "Count the teeth from the motor to the arm: ", h("code", {}, "[12, 36]"), ". Two gear pairs on shared axles: ", h("code", {}, "[[12, 28], [12, 20]]"), "."),
      h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn", onclick: () => d.close() }, "Cancel"), h("button", { type: "submit", class: "btn primary" }, "Save and put it on")),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      d.close();
      this.actions.addAttachment(port, name.value, gears.value);
    });
    const d = openDialog({ title: `Add an attachment (${port === "D" ? "left" : "right"} arm)`, className: "small", content: form });
    name.focus();
  }

  _holdable(button, dir) {
    let timer = null;
    const stopRepeat = () => {
      clearTimeout(timer);
      timer = null;
      button.classList.remove("pressed");
    };
    button.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); // keep the focus where it was, so the keys keep working
      button.classList.add("pressed");
      this.actions.move(dir);
      const again = () => {
        this.actions.move(dir);
        timer = setTimeout(again, REPEAT_EVERY);
      };
      timer = setTimeout(again, REPEAT_DELAY);
      try {
        button.setPointerCapture(e.pointerId);
      } catch {
        // fine without
      }
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(type, stopRepeat);
    // Keyboard on a focused D-pad button (Enter / Space): one move per press.
    button.addEventListener("click", (e) => {
      if (e.detail === 0) this.actions.move(dir);
    });
  }

  // An arrow key is down / up: light the matching D-pad button.
  light(dir, on) {
    this.pad[dir]?.classList.toggle("pressed", on);
  }

  render(state, config, view) {
    this._state = state;
    const hasArms = Boolean(config.attachments?.left || config.attachments?.right);
    const motor = state.keys === "motor" && hasArms;
    this.root.dataset.keys = motor ? "motor" : "drive";
    show(this.keysSwitch, hasArms);
    for (const b of this.keysSwitch.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.keys === (motor ? "motor" : "drive")));

    // Steps: the same five buttons show mm · degrees, or motor degrees.
    const stepIndex = motor ? state.motorStepIndex : state.stepIndex;
    setText(this.stepLabel, motor ? "Motor step" : "Step size");
    this.stepButtons.forEach((b, i) => {
      setText(b.firstChild, motor ? `${MOTOR_STEPS[i]}°` : `${STEPS[i][0]} mm`);
      setText(b.lastChild, motor ? "" : `${STEPS[i][1]}°`);
      b.setAttribute("aria-label", motor ? `${MOTOR_STEPS[i]} degrees` : `${STEPS[i][0]} mm · ${STEPS[i][1]} degrees`);
      b.setAttribute("aria-pressed", String(i === stepIndex));
    });

    // Motors
    show(this.motors, motor);
    if (motor) {
      for (const port of ["D", "C"]) {
        const side = port === "D" ? "left" : "right";
        const card = this.motorCards[port];
        const m = config.attachments?.[side];
        show(card.root, Boolean(m));
        if (!m) continue;
        card.root.classList.toggle("picked", state.motor === port);
        card.pick.setAttribute("aria-pressed", String(state.motor === port));
        setText(card.pick.querySelector(".motor-port"), `port ${m.port} · ${port === "D" ? "←" : "→"}`);
        const saved = config.savedAttachments || [];
        const options = [h("option", { value: "" }, "no gears"), ...saved.map((s) => h("option", { value: s.name }, `${s.name} ${JSON.stringify(s.gears)}`)), h("option", { value: "__add" }, "Add an attachment…")];
        const key = JSON.stringify(saved);
        if (card.select.dataset.key !== key) {
          card.select.dataset.key = key;
          card.select.replaceChildren(...options);
        }
        const value = state.attach?.[port]?.name || "";
        if (card.select.value !== value) card.select.value = value;
      }
    }

    // D-pad labels follow the mode.
    for (const [dir, iconName, label] of DIRS) {
      const [mi, ml, mk] = MOTOR_DIRS[dir];
      const b = this.pad[dir];
      const want = motor ? mi : iconName;
      if (b.dataset.icon !== want) {
        b.dataset.icon = want;
        b.firstChild.replaceChildren(icon(want, 34));
      }
      b.setAttribute("aria-label", motor ? ml : label);
      b.title = motor ? `${ml} (${mk})` : `${label} (${DIRS.find((d) => d[0] === dir)[3]})`;
    }

    const jogging = state.phase === "jog";
    this.dpad.classList.toggle("live", jogging);
    show(this.markBtn, Boolean(config.arcs));
    show(this.padDot, !config.arcs);
    this.undoBtn.disabled = !jogging;
    this.noteBtn.disabled = !jogging;
    this.markBtn.disabled = !jogging;
    this.stopBtn.disabled = !view.hubRunning;
    this.newBtn.disabled = !view.connected;
    this.copyBtn.disabled = state.selected === null;

    // The big button: Done while driving, Run it otherwise.
    const main = view.mainAction;
    this.mainBtn.dataset.mode = main.mode;
    this.mainBtn.disabled = !main.enabled;
    setText(this.mainBtn.querySelector(".btn-label"), main.label);
    const mi = this.mainBtn.querySelector(".main-icon");
    if (mi.dataset.icon !== main.icon) {
      mi.dataset.icon = main.icon;
      mi.replaceChildren(icon(main.icon, 28));
    }
  }
}
