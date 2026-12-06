// The code panel (the code the attempt makes, with the line a test run is on lit up)
// and the attempt chips (A B C, quiet, with run counts).

import { h, icon, setText, show } from "./dom.js";

const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");

export class CodePanel {
  constructor(root, actions) {
    this.root = root;
    this.actions = actions;
    this.title = h("h2", { class: "code-title" });
    this.tabs = h("div", { class: "segmented code-tabs", role: "tablist", "aria-label": "Which code" });
    this.stepsTab = h("button", { type: "button", role: "tab", class: "seg", "data-kind": "steps", onclick: () => actions.setTab("steps") }, "Step code", h("kbd", {}, "s"));
    this.arcTab = h("button", { type: "button", role: "tab", class: "seg", "data-kind": "arc", onclick: () => actions.setTab("arc") }, "Smooth arcs", h("kbd", {}, "a"));
    this.tabs.append(this.stepsTab, this.arcTab);
    this.list = h("ol", { class: "code-lines", "aria-label": "Code" });
    this.empty = h("p", { class: "code-empty" });
    this.runBtn = h("button", { type: "button", class: "btn small run-btn", "data-action": "run-tab", onclick: () => actions.runTab() }, icon("play", 20), h("span", { class: "btn-label" }, "Run"));
    this.copyBtn = h("button", { type: "button", class: "btn small", "data-action": "copy-tab", onclick: () => actions.copy() }, icon("copy", 20), h("span", { class: "btn-label" }, "Copy"));
    root.append(
      h("div", { class: "code-head" }, this.title, h("div", { class: "code-buttons" }, this.runBtn, this.copyBtn), this.tabs),
      h("div", { class: "code-scroll" }, this.list, this.empty),
    );
    this._key = "";
  }

  // view: { lines, title, kind, arcs, live, runLine, canRun, canCopy, empty }
  render(view) {
    setText(this.title, view.title);
    show(this.tabs, view.arcs);
    this.stepsTab.setAttribute("aria-selected", String(view.kind === "steps"));
    this.arcTab.setAttribute("aria-selected", String(view.kind === "arc"));
    this.root.dataset.live = view.live ? "yes" : "no";
    const key = view.lines.join("\n");
    if (key !== this._key) {
      this._key = key;
      this.list.replaceChildren(
        ...view.lines.map((line, i) =>
          h("li", { class: isCode(line) ? "code-line" : "code-line comment", "data-line": i }, h("span", { class: "ln" }, String(i + 1)), h("code", {}, line)),
        ),
      );
      if (view.live) this.list.lastElementChild?.scrollIntoView({ block: "nearest" });
      else this.list.parentElement.scrollTop = 0;
    }
    let current = null;
    for (const li of this.list.children) {
      const on = Number(li.dataset.line) === view.runLine;
      li.classList.toggle("running", on);
      if (on) current = li;
      li.classList.toggle("ran", view.runLine !== null && Number(li.dataset.line) < view.runLine);
    }
    if (current && current !== this._current) current.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    this._current = current;
    show(this.empty, !view.lines.length);
    setText(this.empty, view.empty);
    this.runBtn.disabled = !view.canRun;
    setText(this.runBtn.querySelector(".btn-label"), !view.arcs ? "Run" : view.kind === "arc" ? "Run arcs" : "Run steps");
    this.runBtn.title = view.kind === "arc" ? "Run the smooth-arc code (a)" : "Run the step code (s)";
    if (!view.arcs) this.runBtn.title = "Run it (Enter)";
    this.copyBtn.disabled = !view.canCopy;
  }
}

// The attempt chips: the newest is what the screen is about; earlier ones stay small.
export function renderAttempts(root, state, actions, liveLetter) {
  const key = JSON.stringify([state.attempts.map((a) => [a.letter, a.runs.steps + a.runs.arc, a.stoppedEarly]), state.selected, liveLetter]);
  if (root.dataset.key === key) return;
  root.dataset.key = key;
  const chips = state.attempts.map((a, i) => {
    const runs = a.runs.steps + a.runs.arc;
    return h(
      "button",
      {
        type: "button",
        class: "chip",
        "data-letter": a.letter,
        "aria-pressed": String(i === state.selected && !liveLetter),
        title: `Attempt ${a.letter}: run ${runs} time${runs === 1 ? "" : "s"}${a.stoppedEarly ? " (stopped before Done)" : ""}. Tab picks the next one.`,
        onclick: () => actions.select(i),
      },
      h("span", { class: "chip-letter" }, a.letter),
      runs ? h("span", { class: "chip-runs", "aria-label": `${runs} runs` }, `×${runs}`) : null,
      a.stoppedEarly ? h("span", { class: "chip-flag", "aria-hidden": "true" }, "!") : null,
    );
  });
  if (liveLetter) chips.push(h("span", { class: "chip live", "data-letter": liveLetter, title: `Attempt ${liveLetter}: driving now` }, h("span", { class: "chip-letter" }, liveLetter), h("span", { class: "chip-runs" }, "now")));
  root.replaceChildren(...(chips.length ? [h("span", { class: "chips-label" }, "Attempts"), ...chips] : []));
}
