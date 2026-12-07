// The driving strip under the map: the step size (the one control kids really use, so it
// stays big enough to read), the drive keys / motor keys switch and, in motor keys, the
// two attachment motors with their gears. Driving itself is the keyboard; one quiet line
// of key hints says which keys work right now.

import { MOTOR_STEPS, STEPS } from "../core/session.js";
import { openDialog } from "./dialogs.js";
import { h, icon, setText, show } from "./dom.js";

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
    this.stepButtons = [0, 1, 2, 3, 4].map((i) =>
      h("button", { type: "button", class: "seg step", "data-step": i, "data-level": i, onclick: () => a.setStep(i), title: `Step ${i + 1} (key ${i + 1}, or [ ])` }, h("span", { class: "step-text" }), h("span", { class: "step-sub" })),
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

  // view: { hints: [[keys, words], ...] }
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
    this.stepButtons.forEach((b, i) => {
      setText(b.firstChild, motor ? `${MOTOR_STEPS[i]}°` : `${STEPS[i][0]} mm`);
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

    // One quiet line: the keys that work right now.
    const key = JSON.stringify(view.hints);
    if (this.hints.dataset.key !== key) {
      this.hints.dataset.key = key;
      this.hints.replaceChildren(
        ...view.hints.map(([keys, words]) => h("span", { class: "hint-item" }, ...[].concat(keys).map((k) => h("kbd", {}, k)), " ", words)),
      );
    }
  }
}
