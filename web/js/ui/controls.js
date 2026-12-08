// The driving strip under the map: the step size (the one control kids really use, so it
// stays big enough to read), the drive keys / motor keys switch and, in motor keys, the
// two attachment motors with their gears. Driving itself is the keyboard; under the strip
// the key hints say which keys work right now, as big keycaps a kid can read and learn,
// and each one is a button that does what its key does.

import { MOTOR_STEPS, STEPS } from "../core/session.js";
import { fmtLength } from "../core/units.js";
import { openDialog } from "./dialogs.js";
import { h, icon, setText, show } from "./dom.js";
import { attachmentForm, gearsText } from "./gears.js";

export class Controls {
  constructor(root, hintsRoot, actions) {
    this.root = root;
    this.hints = hintsRoot;
    this.actions = actions;
    this._build();
  }

  _build() {
    const a = this.actions;
    this.keysSwitch = h(
      "div",
      { class: "segmented keys-switch", role: "group", "aria-label": "What the arrows do" },
      h("button", { type: "button", class: "seg", "data-keys": "drive", title: "The arrows drive the robot (m)", onclick: () => a.setKeys("drive") }, icon("robot", 18), "Drive"),
      h("button", { type: "button", class: "seg motor", "data-keys": "motor", title: "The arrows move an attachment motor (m)", onclick: () => a.setKeys("motor") }, icon("motor", 18), "Motor", h("kbd", {}, "m")),
    );

    this.stepLabel = h("span", { class: "section-label" }, "Step");
    this.steps = h("div", { class: "segmented steps", role: "group", "aria-label": "Step size" });
    // as many buttons as the longer list (the motor steps); the drive keys use four
    this.stepButtons = [0, 1, 2, 3, 4].map((i) =>
      h(
        "button",
        { type: "button", class: "seg step", "data-step": i, "data-level": i, onclick: () => a.setStep(i), title: `Step ${i + 1} (key ${i + 1}, or [ ])` },
        h("span", { class: "step-text" }, h("span", { class: "step-mm" }), h("span", { class: "step-in" })),
        h("span", { class: "step-sub" }),
      ),
    );
    this.steps.append(...this.stepButtons);

    this.motorCards = { D: this._motorCard("D", "Left arm"), C: this._motorCard("C", "Right arm") };
    this.motors = h("div", { class: "motors" }, this.motorCards.D.root, this.motorCards.C.root);

    this.root.append(h("div", { class: "strip-row" }, h("div", { class: "strip-label" }, this.stepLabel, h("span", { class: "keys-hint" }, h("kbd", {}, "["), h("kbd", {}, "]"))), this.steps, this.keysSwitch), this.motors);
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
    const pick = h("button", { type: "button", class: "motor-pick", "data-motor": port, title: `Pick the ${label.toLowerCase()} (${port === "D" ? "←" : "→"})`, onclick: () => this.actions.pickMotor(port) }, h("span", { class: "motor-name" }, label), " ", h("span", { class: "motor-port" }));
    const root = h("div", { class: "motor-card", "data-motor": port }, pick, select);
    return { root, pick, select };
  }

  _attachName(port) {
    return this._state?.attach?.[port]?.name || "";
  }

  // Ask for a new attachment's name and gears (picked, not typed), then save it on that motor.
  addAttachment(port) {
    const form = attachmentForm(
      {},
      {
        saveLabel: "Save and put it on",
        onSave: (name, gears) => {
          d.close();
          this.actions.addAttachment(port, name, gears);
        },
        onCancel: () => d.close(),
      },
    );
    const d = openDialog({ title: `Add an attachment (${port === "D" ? "left" : "right"} arm)`, className: "small gears-dialog", content: form });
    form.focusName();
  }

  // view: { hints: [{ keys: [[cap, action, name]], words }], units: "in" | "mm" }
  render(state, config, view) {
    this._state = state;
    const hasArms = Boolean(config.attachments?.left || config.attachments?.right);
    const motor = state.keys === "motor" && hasArms;
    this.root.dataset.keys = motor ? "motor" : "drive";
    show(this.keysSwitch, hasArms);
    for (const b of this.keysSwitch.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.keys === (motor ? "motor" : "drive")));

    // The same five buttons show mm · degrees, or motor degrees.
    const stepIndex = motor ? state.motorStepIndex : state.stepIndex;
    setText(this.stepLabel, motor ? "Motor step" : "Step");
    // The steps stay in mm, because that is what the code says; in inches the inch
    // equivalent is beside it, small.
    const inches = view.units === "in" && !motor;
    this.stepButtons.forEach((b, i) => {
      show(b, motor ? i < MOTOR_STEPS.length : i < STEPS.length); // four drive steps, five motor steps
      if (!motor && i >= STEPS.length) return;
      setText(b.querySelector(".step-mm"), motor ? `${MOTOR_STEPS[i]}°` : `${STEPS[i][0]} mm`);
      setText(b.querySelector(".step-in"), inches ? `≈ ${fmtLength(STEPS[i][0], "in")}` : "");
      setText(b.lastChild, motor ? "" : `${STEPS[i][1]}°`);
      b.setAttribute("aria-label", motor ? `${MOTOR_STEPS[i]} degrees` : `${STEPS[i][0]} mm · ${STEPS[i][1]} degrees`);
      b.setAttribute("aria-pressed", String(i === stepIndex));
    });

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
        const options = [h("option", { value: "" }, "no gears"), ...saved.map((s) => h("option", { value: s.name }, `${s.name} (${gearsText(s.gears)})`)), h("option", { value: "__add" }, "Add an attachment…")];
        const key = JSON.stringify(saved);
        if (card.select.dataset.key !== key) {
          card.select.dataset.key = key;
          card.select.replaceChildren(...options);
        }
        const value = state.attach?.[port]?.name || "";
        if (card.select.value !== value) card.select.value = value;
      }
    }

    // The keys that work right now. A hint with one key is one button (the keycap and
    // its words); with two or more (the arrows) each keycap is its own button.
    this._hints = view.hints;
    const key = JSON.stringify(view.hints.map((hint) => [hint.keys.map((k) => k[0]), hint.words]));
    if (this.hints.dataset.key !== key) {
      this.hints.dataset.key = key;
      this.hints.replaceChildren(...view.hints.map((hint, n) => this._hint(hint, n)));
    }
  }

  _hint(hint, n) {
    // The click looks the action up when it happens: the hints are redrawn only when
    // their words change, and the actions behind them may be newer.
    const act = (k) => () => this._hints?.[n]?.keys?.[k]?.[1]?.();
    const cap = ([text]) => h("kbd", { class: "keycap" }, text);
    if (!hint.keys.length) return h("span", { class: "hint-item hint-note" }, hint.words);
    if (hint.keys.length === 1) {
      const [text, , name] = hint.keys[0];
      return h("button", { type: "button", class: "hint-item hint-btn", "data-key": name, title: `${hint.words} (${name})`, onclick: act(0) }, cap(hint.keys[0]), h("span", { class: "hint-words" }, hint.words));
    }
    return h(
      "span",
      { class: "hint-item" },
      ...hint.keys.map((k, i) => h("button", { type: "button", class: "hint-btn hint-key", "data-key": k[2], title: `${hint.words} (${k[2]})`, "aria-label": `${k[2]}: ${hint.words}`, onclick: act(i) }, cap(k))),
      h("span", { class: "hint-words" }, hint.words),
    );
  }
}
