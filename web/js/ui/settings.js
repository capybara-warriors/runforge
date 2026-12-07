// The settings: re-open any setup step, edit the numbers directly (for coaches who know
// them), the names the copied code uses, smooth arcs, saved attachments, export /
// import, forget the setup. Every change is checked with validate() and saved at once when
// it's good; when it isn't, the screen says what to fix and nothing is saved.

import { DIRECTIONS, PORT_LETTERS, exportText, importText, normalize, validate } from "../core/config.js";
import { confirmBox, openDialog, toast } from "./dialogs.js";
import { download, h, icon, pickFile } from "./dom.js";
import { THEMES, setTheme, themeSetting } from "./theme.js";

const copy = (v) => JSON.parse(JSON.stringify(v));

// app: { config(), save(cfg), connected(), reconnect(), onboard(step), startOver() }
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
    // Check what was typed before tidying it: normalize() would quietly put the usual
    // size back into an emptied box.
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

  // ---- re-open a step
  const steps = h(
    "section",
    { class: "settings-section" },
    h("h3", {}, "Set up again"),
    h(
      "div",
      { class: "row wrap" },
      h("button", { type: "button", class: "btn", "data-action": "settings-reconnect", onclick: () => (d.close(), app.reconnect()) }, icon("bluetooth"), app.connected() ? "Connect again" : "Connect"),
      h("button", { type: "button", class: "btn", "data-action": "settings-motors", onclick: () => (d.close(), app.onboard("motors")) }, icon("search"), "Find the motors again"),
      h("button", { type: "button", class: "btn", "data-action": "settings-calibrate", onclick: () => (d.close(), app.onboard("cal-wheel")) }, icon("flag"), "Calibrate again"),
    ),
  );

  // ---- team
  const team = h("input", { type: "text", class: "text-input", "data-field": "team", value: draft.team, maxlength: 40, autocomplete: "off" });
  team.addEventListener("change", () => {
    draft.team = team.value.trim() || "My Team";
    commit();
  });

  // ---- motors and sizes
  const portSelect = (value, allowNone, onchange, label) => {
    const s = h(
      "select",
      { class: "select", "aria-label": label },
      allowNone && h("option", { value: "" }, "none"),
      ...PORT_LETTERS.map((p) => h("option", { value: p }, `port ${p}`)),
    );
    s.value = value || "";
    s.addEventListener("change", () => onchange(s.value));
    return s;
  };
  const dirSelect = (value, onchange, label) => {
    const s = h("select", { class: "select", "aria-label": label }, ...DIRECTIONS.map((dd) => h("option", { value: dd }, dd)));
    s.value = value;
    s.addEventListener("change", () => onchange(s.value));
    return s;
  };
  const motorRow = (label, group, side, allowNone, help) => {
    const m = draft[group][side];
    const dir = dirSelect(m ? m.direction : "clockwise", (v) => {
      if (draft[group][side]) draft[group][side].direction = v;
      commit();
    }, `${label}: direction`);
    dir.disabled = !m;
    const port = portSelect(m && m.port, allowNone, (v) => {
      if (!v) draft[group][side] = null;
      else draft[group][side] = { port: v, direction: draft[group][side]?.direction || dir.value };
      dir.disabled = !v;
      commit();
    }, `${label}: port`);
    port.dataset.field = `${group}.${side}.port`;
    dir.dataset.field = `${group}.${side}.direction`;
    return h("tr", {}, h("th", { scope: "row" }, label, h("small", {}, help)), h("td", {}, port), h("td", {}, dir));
  };
  const size = (key, label) => {
    const input = h("input", { type: "number", class: "num-input small", "data-field": key, value: draft.drive[key], min: 10, max: 1000, step: 0.1, "aria-label": label });
    input.addEventListener("change", () => {
      draft.drive[key] = input.value === "" ? null : Number(input.value);
      commit();
    });
    return h("label", { class: "field inline" }, h("span", { class: "field-label" }, label), h("span", { class: "with-unit" }, input, h("span", { class: "unit" }, "mm")));
  };
  const motors = h(
    "section",
    { class: "settings-section" },
    h("h3", {}, "Motors and sizes"),
    h("p", { class: "hint" }, "Direction = the way the motor turns when the robot drives forward (wheels), or when the arm goes up (attachments)."),
    h(
      "table",
      { class: "motor-table" },
      h("tbody", {}, motorRow("Left wheel", "drive", "left", false, ""), motorRow("Right wheel", "drive", "right", false, ""), motorRow("Left attachment", "attachments", "left", true, "optional"), motorRow("Right attachment", "attachments", "right", true, "optional")),
    ),
    h("div", { class: "row wrap" }, size("wheelDiameter", "Wheel diameter"), size("axleTrack", "Axle track (wheel to wheel)")),
  );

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
    h("label", { class: "switch-row" }, arcs, h("span", {}, h("strong", {}, "Smooth arcs"), h("small", {}, "Mark must-hit spots with p, and get a second version of the code that swoops through them with arc()."))),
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

  // ---- saved attachments
  const savedList = h("ul", { class: "saved-list" });
  const renderSaved = () => {
    const list = draft.savedAttachments || [];
    savedList.replaceChildren(
      ...(list.length
        ? list.map((a) =>
            h(
              "li",
              {},
              h("span", { class: "saved-name" }, a.name),
              h("code", {}, JSON.stringify(a.gears)),
              h("button", {
                type: "button",
                class: "btn small ghost",
                "aria-label": `Delete ${a.name}`,
                onclick: () => {
                  draft.savedAttachments = list.filter((x) => x !== a);
                  if (commit()) renderSaved();
                },
              }, icon("close", 18), "Delete"),
            ),
          )
        : [h("li", { class: "hint" }, "None yet. Add one from the gears menu in motor keys.")]),
    );
  };
  renderSaved();
  const saved = h("section", { class: "settings-section" }, h("h3", {}, "Saved attachments"), savedList);

  // ---- files
  const files = h(
    "section",
    { class: "settings-section" },
    h("h3", {}, "Share the setup"),
    h(
      "div",
      { class: "row wrap" },
      h("button", { type: "button", class: "btn", "data-action": "export", onclick: () => download("runforge-setup.json", exportText(app.config()), "application/json") }, icon("download"), "Export setup"),
      h("button", {
        type: "button",
        class: "btn",
        "data-action": "import",
        onclick: async () => {
          const text = await pickFile();
          if (text === null) return;
          try {
            const cfg = importText(text);
            app.save(cfg);
            d.close();
            toast("Setup loaded.", "ok");
          } catch (e) {
            showErrors([e.message]);
          }
        },
      }, icon("upload"), "Import setup"),
    ),
    h("p", { class: "hint" }, "One runforge-setup.json file: export it here, import it on the team's other laptops."),
  );

  const danger = h(
    "section",
    { class: "settings-section danger-zone" },
    h("button", {
      type: "button",
      class: "btn danger",
      "data-action": "start-over",
      onclick: async () => {
        const ok = await confirmBox({ title: "Forget this setup?", text: "This forgets the robot's setup saved in this browser (export it first to keep it), then the setup starts again. Your code stays.", okLabel: "Forget the setup", danger: true });
        if (ok) {
          d.close();
          app.startOver();
        }
      },
    }, "Forget this setup"),
  );

  const d = openDialog({
    title: "Settings",
    className: "wide settings",
    content: [
      errorBox,
      steps,
      arcSection,
      themeSection,
      h("section", { class: "settings-section" }, h("label", { class: "field" }, h("span", { class: "field-label" }, "Team name"), team)),
      motors,
      names,
      saved,
      files,
      danger,
      h("div", { class: "dialog-actions sticky" }, savedNote, h("button", { type: "button", class: "btn primary", "data-action": "settings-close", onclick: () => d.close() }, "Done")),
    ],
  });
  showErrors(errors);
  return d;
}
