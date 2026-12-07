// Picking an attachment's gears: real LEGO gear sizes from a list, motor gear first, one
// pair per shared axle, and what that does to the arm in words. Nobody types [12, 36].
// Used by the setup's attachments step, the "Robot setup" screen and motor keys.

import { GEAR_SIZES, gearsFromPairs, pairsFromGears, ratioWords } from "../core/config.js";
import { h, icon } from "./dom.js";

// Gears in words, the short way: "12 to 36", "12 to 28, then 12 to 20".
export function gearsText(gears) {
  return pairsFromGears(gears)
    .map((p) => p.join(" to "))
    .join(", then ");
}

// The picker. Returns { root, gears() } where gears() is what set_gears() takes.
export function gearPicker(gears = [12, 12]) {
  let pairs = pairsFromGears(gears).map((p) => p.slice());
  const list = h("div", { class: "gear-pairs" });
  const words = h("span", { "data-value": "ratio" });
  const result = h("p", { class: "gear-ratio", "aria-live": "polite" }, "So ", words, ".");
  const add = h("button", { type: "button", class: "btn small", "data-action": "gear-add-pair", onclick: () => (pairs.push([12, 12]), draw()) }, icon("plus", 18), "Add another pair (gears on a shared axle)");

  const select = (value, label, onchange, field) => {
    const s = h("select", { class: "select gear-select", "aria-label": label, "data-field": field }, ...GEAR_SIZES.map((n) => h("option", { value: n }, `${n} teeth`)));
    s.value = String(value);
    s.addEventListener("change", () => onchange(Number(s.value)));
    return s;
  };

  function draw() {
    list.replaceChildren(
      ...pairs.map((pair, i) =>
        h(
          "div",
          { class: "gear-pair", "data-pair": i },
          h("span", { class: "gear-num" }, `${i + 1}`),
          h(
            "label",
            { class: "field" },
            h("span", { class: "field-label" }, i === 0 ? "Gear on the motor" : "Gear on that same axle"),
            select(pair[0], `Pair ${i + 1}: ${i === 0 ? "gear on the motor" : "gear on the same axle"}`, (v) => ((pair[0] = v), say()), `gear-${i}-motor`),
          ),
          h("span", { class: "gear-arrow", "aria-hidden": "true" }, icon("right", 22)),
          h(
            "label",
            { class: "field" },
            h("span", { class: "field-label" }, i === pairs.length - 1 ? "Gear that turns the arm" : "Gear it turns"),
            select(pair[1], `Pair ${i + 1}: gear it turns`, (v) => ((pair[1] = v), say()), `gear-${i}-arm`),
          ),
          pairs.length > 1 &&
            h("button", { type: "button", class: "icon-button small gear-remove", "aria-label": `Take pair ${i + 1} out`, title: "Take this pair out", "data-action": "gear-remove-pair", onclick: () => (pairs.splice(i, 1), draw()) }, icon("close", 18)),
        ),
      ),
    );
    say();
  }

  function say() {
    words.textContent = ratioWords(gearsFromPairs(pairs));
  }

  draw();
  const root = h(
    "div",
    { class: "gear-picker" },
    h("p", { class: "hint" }, "Count the teeth. Start at the motor; the last gear turns the arm."),
    list,
    h("div", { class: "row wrap" }, add),
    result,
  );
  return { root, gears: () => gearsFromPairs(pairs) };
}

// An attachment's name and gears, with Save (and Delete for one already saved).
// onSave(name, gears) returns an error to show, or nothing.
export function attachmentForm({ name = "", gears = [12, 12] } = {}, { title = "", saveLabel = "Save", onSave, onCancel = null, onDelete = null, cancelLabel = "Cancel" }) {
  const input = h("input", { type: "text", class: "text-input", "data-field": "attachment-name", value: name, maxlength: 40, placeholder: "lift arm", autocomplete: "off", "aria-label": "What is it called?" });
  const picker = gearPicker(gears);
  const error = h("p", { class: "field-error", role: "alert" });
  const form = h(
    "form",
    { class: "attach-form" },
    title && h("h3", {}, title),
    h("label", { class: "field" }, h("span", { class: "field-label" }, "What is it called?"), input),
    picker.root,
    error,
    h(
      "div",
      { class: "row wrap form-actions" },
      h("button", { type: "submit", class: "btn primary", "data-action": "attachment-save" }, icon("check", 20), saveLabel),
      onCancel && h("button", { type: "button", class: "btn", "data-action": "attachment-cancel", onclick: () => onCancel() }, cancelLabel),
      onDelete && h("button", { type: "button", class: "btn ghost danger-text", "data-action": "attachment-delete", onclick: () => onDelete() }, icon("close", 18), "Delete it"),
    ),
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const label = input.value.trim();
    if (!label) {
      error.textContent = 'Give it a name, like "lift arm".';
      input.focus();
      return;
    }
    const problem = onSave(label, picker.gears());
    if (problem) error.textContent = problem;
  });
  form.focusName = () => input.focus();
  return form;
}
