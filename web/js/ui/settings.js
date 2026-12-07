// The settings (the gear icon): preferences only. Colours, smooth arcs, and the names the
// copied code uses. Everything about the robot itself is in "Robot setup".
// Every change is checked with validate() and saved at once when it's good; when it
// isn't, the screen says what to fix and nothing is saved.

import { normalize, validate } from "../core/config.js";
import { openDialog } from "./dialogs.js";
import { h, icon } from "./dom.js";
import { THEMES, setTheme, themeSetting } from "./theme.js";

const copy = (v) => JSON.parse(JSON.stringify(v));

// app: { config(), save(cfg), robotSetup() }
export function openSettings(app, { errors = [] } = {}) {
  let draft = copy(app.config());
  const errorBox = h("div", { class: "settings-errors", role: "alert", "aria-live": "assertive" });
  const savedNote = h("span", { class: "saved-note", role: "status", "aria-live": "polite" });

  const showErrors = (list) => {
    errorBox.replaceChildren(...(list.length ? [h("p", {}, icon("warn"), " Not saved yet. Fix this first:"), h("ul", {}, ...list.map((e) => h("li", {}, e)))] : []));
    errorBox.hidden = !list.length;
  };

  let noteTimer = null;
  const commit = () => {
    const check = validate(draft);
    showErrors(check.errors);
    if (!check.ok) return false;
    const cfg = normalize(draft);
    app.save(cfg);
    draft = copy(cfg);
    savedNote.textContent = "Saved";
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => (savedNote.textContent = ""), 1500);
    return true;
  };

  // ---- names
  const nameInput = (key, label) => {
    const input = h("input", { type: "text", class: "text-input mono", "data-field": `names.${key}`, value: draft.names[key], autocomplete: "off", spellcheck: "false", "aria-label": label });
    input.addEventListener("change", () => {
      draft.names[key] = input.value.trim();
      commit();
    });
    return h("label", { class: "field" }, h("span", { class: "field-label" }, label), input);
  };
  const names = h(
    "section",
    { class: "settings-section" },
    h("h3", {}, "Names in the copied code"),
    h("p", { class: "hint" }, "What your own program calls these, for “Just the moves”."),
    h("div", { class: "grid-2" }, nameInput("robot", "The drive base"), nameInput("gears", "The gears function"), nameInput("left", "Left attachment motor"), nameInput("right", "Right attachment motor")),
  );

  // ---- arcs
  const arcs = h("input", { type: "checkbox", role: "switch", class: "switch", "data-field": "arcs", checked: draft.arcs });
  arcs.addEventListener("change", () => {
    draft.arcs = arcs.checked;
    commit();
  });
  const arcSection = h(
    "section",
    { class: "settings-section" },
    h("label", { class: "switch-row" }, arcs, h("span", {}, h("strong", {}, "Smooth arcs"), h("small", {}, "A second way to run the same path: one flowing drive with arc(), through the spots you mark with p. Worth it for a long path with gentle bends, where stopping to turn wastes time."))),
  );

  // ---- dark or light (this browser only: not part of the setup file)
  const THEME_WORDS = { auto: "Auto", dark: "Dark", light: "Light" };
  const themeBar = h("div", { class: "segmented theme-switch", role: "group", "aria-label": "Colours" });
  const drawTheme = () => {
    const now = themeSetting();
    themeBar.replaceChildren(
      ...THEMES.map((t) =>
        h("button", { type: "button", class: "seg", "data-theme-choice": t, "aria-pressed": String(t === now), onclick: () => (setTheme(t), drawTheme()) }, THEME_WORDS[t]),
      ),
    );
  };
  drawTheme();
  const themeSection = h(
    "section",
    { class: "settings-section" },
    h("h3", {}, "Colours"),
    themeBar,
    h("p", { class: "hint" }, "Auto is dark, unless this computer is set to light. Saved in this browser only."),
  );

  const robot = h(
    "section",
    { class: "settings-section" },
    h(
      "p",
      { class: "hint" },
      "The robot's name, motors, sizes and attachments are in ",
      h("button", { type: "button", class: "link-button", "data-action": "settings-robot-setup", onclick: () => (d.close(), app.robotSetup()) }, "Robot setup"),
      ".",
    ),
  );

  const d = openDialog({
    title: "Settings",
    className: "wide settings",
    content: [
      errorBox,
      themeSection,
      arcSection,
      names,
      robot,
      h("div", { class: "dialog-actions sticky" }, savedNote, h("button", { type: "button", class: "btn primary", "data-action": "settings-close", onclick: () => d.close() }, "Done")),
    ],
  });
  showErrors(errors);
  return d;
}
