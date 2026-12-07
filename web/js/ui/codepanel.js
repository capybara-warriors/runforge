// The code panel: the centre of the screen, an old-school debugger for the attempt's
// code. A toolbar (Run / Continue, Step, Stop, Back to start, Copy), a line-number
// gutter (click it: a breakpoint), the line about to run (an arrow and a band), the lines
// that have run (dim, with a tick), the line moving now (a stronger band), and editing in
// place: click a line's text, change it, Enter. The session checks every line; a line it
// can't read shows the session's own words under it and is not kept.
//
// Also the attempt chips (A B C, quiet, with run counts), drawn on the map.

import { h, icon, setText, show } from "./dom.js";
import { highlight } from "./syntax.js";

const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");
const CHECK_DELAY = 180; // ms after the last key press before the line is checked
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// actions: { go(), step(), stop(), restart(), copy(), setTab(kind), toggleBreak(i),
//            editLine(i, text), insertLine(i, text), deleteLine(i), checkLine(text),
//            revert(), changed() }
export class CodePanel {
  constructor(root, actions) {
    this.root = root;
    this.actions = actions;
    this.sel = null; // the selected line: only the screen knows about it
    this.editor = null; // { i, mode: "edit" | "insert", input, error, original }
    this.flash = null; // { i, text }: a short message under a line (a refused delete)
    this.view = null;
    this._key = "";

    this.title = h("h2", { class: "code-title" });
    this.editedTag = h(
      "span",
      { class: "edited-tag", hidden: true },
      h("span", { class: "edited-word" }, "edited"),
      h("button", { type: "button", class: "link-btn", "data-action": "revert", title: "Throw your changes away: the code goes back to what was driven", onclick: () => actions.revert() }, "Back to what was driven"),
    );
    this.tabs = h("div", { class: "segmented code-tabs", role: "tablist", "aria-label": "Which code" });
    this.stepsTab = h("button", { type: "button", role: "tab", class: "seg", "data-kind": "steps", title: "Step code (s)", onclick: () => actions.setTab("steps") }, "Step code", h("kbd", {}, "s"));
    this.arcTab = h("button", { type: "button", role: "tab", class: "seg", "data-kind": "arc", title: "Smooth arcs (a)", onclick: () => actions.setTab("arc") }, "Smooth arcs", h("kbd", {}, "a"));
    this.tabs.append(this.stepsTab, this.arcTab);

    const tool = (action, iconName, label, key, onclick, title) =>
      h(
        "button",
        { type: "button", class: `tool tool-${action}`, "data-action": action, title: `${title} (${key})`, "aria-keyshortcuts": key === "Space" ? "Space" : key, onclick },
        icon(iconName, 20),
        h("span", { class: "tool-label" }, label),
        h("kbd", {}, key),
      );
    this.runBtn = tool("run", "play", "Run", "Enter", () => actions.go(), "Run the code to the end, or to the next breakpoint");
    this.stepBtn = tool("step", "stepOver", "Step", "Space", () => actions.step(), "Run one line, then wait");
    this.stopBtn = tool("stop", "stop", "Stop", "x", () => actions.stop(), "Stop the robot now");
    this.restartBtn = tool("restart", "restart", "Back to start", "r", () => actions.restart(), "Start again from the top: put the robot back on START");
    this.copyBtn = tool("copy", "copy", "Copy", "c", () => actions.copy(), "Copy the code");
    this.toolbar = h("div", { class: "code-toolbar", role: "toolbar", "aria-label": "Run the code" }, this.runBtn, this.stepBtn, this.stopBtn, this.restartBtn);

    this.status = h("div", { class: "code-status", "aria-live": "polite" });
    this.list = h("ol", { class: "code-lines", "aria-label": "Code" });
    this.empty = h("p", { class: "code-empty" });
    this.scroll = h("div", { class: "code-scroll" }, this.list, this.empty);
    root.append(
      h("div", { class: "code-head" }, h("div", { class: "code-title-row" }, this.title, this.editedTag, this.tabs, this.copyBtn), this.toolbar),
      this.status,
      this.scroll,
    );
  }

  // ------------------------------------------------------------ what the keys can ask

  get editing() {
    return Boolean(this.editor);
  }

  // j / k: move the selection.
  selectBy(delta) {
    const n = this.view?.lines.length || 0;
    if (!n || this.view.live) return;
    const from = this.sel ?? (this.view.debug ? Math.min(this.view.debug.cursor, n) - (delta > 0 ? 1 : 0) : delta > 0 ? -1 : n);
    this.sel = Math.max(0, Math.min(n - 1, from + delta));
    this._redraw(true);
  }

  clearSelection() {
    if (this.sel === null) return false;
    this.sel = null;
    this._redraw();
    return true;
  }

  // The line the keys act on: the selected one, else the cursor line.
  target() {
    if (this.sel !== null) return this.sel;
    const d = this.view?.debug;
    if (d && d.cursor < (this.view?.lines.length || 0)) return d.cursor;
    return null;
  }

  // Where a new line goes when nothing is selected: above the cursor, else at the end.
  insertPoint() {
    if (this.sel !== null) return this.sel;
    const d = this.view?.debug;
    if (d) return Math.min(d.cursor, this.view.lines.length);
    return this.view?.lines.length || 0;
  }

  toggleBreakHere() {
    const i = this.target();
    if (i !== null && this._canTouch()) this.actions.toggleBreak(i);
  }

  editHere() {
    const i = this.target();
    if (i !== null) this.startEdit(i, "edit");
  }

  deleteHere() {
    const i = this.target();
    if (i !== null) this._delete(i);
  }

  insertHere() {
    this.startEdit(this.insertPoint(), "insert");
  }

  // ------------------------------------------------------------ editing in place

  _canTouch() {
    const v = this.view;
    return Boolean(v && !v.live && v.hasAttempt);
  }

  startEdit(i, mode = "edit") {
    if (!this._canTouch()) return;
    if (this.view.moving) return this._refused(i);
    if (this.editor) this._close();
    const original = mode === "edit" ? this.view.lines[i] ?? "" : "";
    const input = h("input", {
      type: "text",
      class: "line-input",
      value: original,
      spellcheck: "false",
      autocomplete: "off",
      "aria-label": mode === "edit" ? `Edit line ${i + 1}` : `New line ${i + 1}`,
    });
    const error = h("div", { class: "line-error", role: "alert" });
    this.editor = { i, mode, input, error, original, timer: 0, closing: false };
    this.sel = i;
    input.addEventListener("keydown", (e) => this._editorKey(e));
    input.addEventListener("input", () => this._checkSoon());
    input.addEventListener("blur", () => this._editorBlur());
    this._redraw(true);
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }

  _editorKey(e) {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      this._commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this._close();
    }
  }

  _checkSoon() {
    const ed = this.editor;
    if (!ed) return;
    clearTimeout(ed.timer);
    ed.timer = setTimeout(() => {
      if (this.editor !== ed) return;
      const text = ed.input.value;
      const r = text.trim() === "" ? { ok: true } : this.actions.checkLine(text);
      this._showError(r && !r.ok ? r.error : "");
    }, CHECK_DELAY);
  }

  _showError(text) {
    const ed = this.editor;
    if (!ed) return;
    setText(ed.error, text || "");
    ed.input.classList.toggle("bad", Boolean(text));
    ed.input.setAttribute("aria-invalid", text ? "true" : "false");
  }

  // Enter: keep the line if the session can read it, else say why and stay open.
  _commit() {
    const ed = this.editor;
    if (!ed) return true;
    const text = ed.input.value;
    if (ed.mode === "edit" && text === ed.original) return this._close(), true;
    if (ed.mode === "insert" && text.trim() === "") return this._close(), true;
    const r = ed.mode === "edit" ? this.actions.editLine(ed.i, text) : this.actions.insertLine(ed.i, text);
    if (!r || !r.ok) {
      this._showError(r?.error || "That line can't be used.");
      return false;
    }
    const i = ed.i;
    this._close(false);
    this.sel = i;
    this.actions.changed();
    return true;
  }

  // Clicking away keeps a good change, closes an unchanged one, and keeps a bad one open
  // with its error showing.
  _editorBlur() {
    const ed = this.editor;
    if (!ed || ed.closing || this._rebuilding) return;
    setTimeout(() => {
      if (this.editor !== ed || document.activeElement === ed.input) return;
      this._commit();
    }, 0);
  }

  _close(redraw = true) {
    const ed = this.editor;
    if (!ed) return;
    ed.closing = true;
    clearTimeout(ed.timer);
    this.editor = null;
    if (redraw) this._redraw();
  }

  cancelEdit() {
    this._close();
  }

  _delete(i) {
    if (!this._canTouch()) return;
    if (this.view.moving) return this._refused(i);
    const ok = this.actions.deleteLine(i);
    if (!ok) return this._flash(i, "That line can't be deleted now. Wait until the robot stops.");
    const n = Math.max(0, (this.view.lines.length || 1) - 1);
    if (this.sel !== null) this.sel = n ? Math.min(this.sel, n - 1) : null;
    this.actions.changed();
  }

  // A line is moving: the session refuses edits. Show its own words under the line.
  _refused(i) {
    const line = this.view.lines[i];
    const r = line === undefined ? null : this.actions.editLine(i, line);
    this._flash(Math.min(i, this.view.lines.length - 1), r && !r.ok && r.error ? r.error : "Wait until the robot stops, then change the code.");
  }

  _flash(i, text) {
    this.flash = { i, text };
    this._key = ""; // rebuild to show it
    this._redraw();
    clearTimeout(this._flashTimer);
    this._flashTimer = setTimeout(() => {
      this.flash = null;
      this._key = "";
      this._redraw();
    }, 3500);
  }

  _redraw(scrollToSel = false) {
    if (this.view) this.render(this.view, { scrollToSel });
  }

  // ------------------------------------------------------------ drawing

  // view: { lines, title, kind, arcs, live, hasAttempt, tabLocked, debug: {cursor, current,
  //         status} | null, breaks: [i], edited, moving, status, empty,
  //         run: {label, enabled}, canStep, canStop, canRestart, canCopy }
  render(view, { scrollToSel = false } = {}) {
    this.view = view;
    const n = view.lines.length;
    if (view.live || !view.hasAttempt) {
      this.sel = null;
      if (this.editor) this._close(false);
    }
    if (this.sel !== null && this.sel >= n) this.sel = n ? n - 1 : null;

    setText(this.title, view.title);
    show(this.editedTag, Boolean(view.edited) && !view.live);
    show(this.tabs, view.arcs);
    this.stepsTab.setAttribute("aria-selected", String(view.kind === "steps"));
    this.arcTab.setAttribute("aria-selected", String(view.kind === "arc"));
    this.stepsTab.disabled = Boolean(view.tabLocked && view.tabLocked !== "steps");
    this.arcTab.disabled = Boolean(view.tabLocked && view.tabLocked !== "arc");
    this.root.dataset.live = view.live ? "yes" : "no";
    this.root.dataset.status = view.debug ? view.debug.status : view.live ? "jog" : "idle";

    // toolbar
    setText(this.runBtn.querySelector(".tool-label"), view.run.label);
    this.runBtn.disabled = !view.run.enabled;
    this.stepBtn.disabled = !view.canStep;
    this.stopBtn.disabled = !view.canStop;
    this.stopBtn.classList.toggle("armed", Boolean(view.canStop));
    this.restartBtn.disabled = !view.canRestart;
    this.copyBtn.disabled = !view.canCopy;
    setText(this.status, view.status || "");
    show(this.status, Boolean(view.status));

    const debug = view.debug;
    const finished = debug && debug.status === "finished";
    const showEnd = Boolean(debug && (finished || debug.cursor >= n) && debug.status !== "starting");
    const showAdd = !view.live && view.hasAttempt;
    const ed = this.editor;
    const key = JSON.stringify([view.lines, ed && [ed.i, ed.mode], view.live, showEnd, showAdd, this.flash, view.kind]);
    if (key !== this._key) {
      this._key = key;
      this._build(view, showEnd, showAdd);
    }

    // classes that change without a rebuild
    const breaks = new Set(view.breaks || []);
    let scrollTo = null;
    for (const li of this.list.children) {
      if (!li.dataset.line) continue;
      const i = Number(li.dataset.line);
      const isEnd = li.classList.contains("end");
      const cursor = Boolean(debug) && debug.current === null && i === debug.cursor;
      const current = Boolean(debug) && debug.current === i;
      li.classList.toggle("bp", !isEnd && breaks.has(i));
      const added = Boolean(debug) && !isEnd && debug.jogged > 0 && i >= debug.cursor - debug.jogged && i < debug.cursor;
      li.classList.toggle("ran", Boolean(debug) && !isEnd && i < debug.cursor && !current && !added);
      li.classList.toggle("added", added); // the arrow keys just wrote these
      li.classList.toggle("cursor", cursor);
      li.classList.toggle("current", current);
      li.classList.toggle("sel", !isEnd && this.sel === i);
      const gutter = li.querySelector(".gutter");
      if (gutter && !isEnd) gutter.setAttribute("aria-pressed", String(breaks.has(i)));
      if (current || cursor) scrollTo = li;
      if (scrollToSel && this.sel === i) scrollTo = li;
    }
    const spot = scrollTo ? `${scrollTo.dataset.line}:${scrollTo.className}` : null;
    if (scrollTo && (spot !== this._spot || scrollToSel)) scrollTo.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
    this._spot = spot;

    show(this.empty, !n && !(ed && ed.mode === "insert"));
    setText(this.empty, view.empty);
  }

  _build(view, showEnd, showAdd) {
    const ed = this.editor;
    const hadFocus = ed && document.activeElement === ed.input;
    this._rebuilding = true;
    const rows = view.lines.map((line, i) => this._row(view, line, i));
    if (ed && ed.mode === "insert") rows.splice(Math.min(ed.i, rows.length), 0, this._newRow(ed));
    if (showEnd) {
      rows.push(
        h(
          "li",
          { class: "cl end", "data-line": String(view.lines.length) },
          h("span", { class: "gutter", "aria-hidden": "true" }, h("span", { class: "bp-dot" }), h("span", { class: "ln" }, ""), h("span", { class: "arrow" })),
          h("div", { class: "src end-text" }, "end: moves you drive now are added here"),
        ),
      );
    }
    if (showAdd) {
      rows.push(
        h(
          "li",
          { class: "add-row" },
          h("button", { type: "button", class: "add-line", "data-action": "add-line", title: "Add a line at the end", onclick: () => this.startEdit(view.lines.length, "insert") }, "+ line"),
        ),
      );
    }
    this.list.replaceChildren(...rows);
    this._rebuilding = false;
    if (hadFocus) ed.input.focus();
    if (view.live) this.list.lastElementChild?.scrollIntoView({ block: "nearest" });
  }

  _row(view, line, i) {
    const ed = this.editor;
    const editing = ed && ed.mode === "edit" && ed.i === i;
    const comment = !isCode(line);
    const li = h("li", { class: `cl${comment ? " comment" : ""}${editing ? " editing" : ""}`, "data-line": String(i) });
    const gutter = view.live
      ? h("span", { class: "gutter" }, h("span", { class: "bp-dot" }), h("span", { class: "ln" }, String(i + 1)), h("span", { class: "arrow" }))
      : h(
          "button",
          {
            type: "button",
            class: "gutter",
            "data-action": "break",
            title: "Breakpoint: click to stop here before this line runs (b)",
            "aria-label": `Line ${i + 1}: stop here`,
            onclick: () => this._canTouch() && this.actions.toggleBreak(i),
          },
          h("span", { class: "bp-dot" }),
          h("span", { class: "ln" }, String(i + 1)),
          h("span", { class: "arrow" }),
        );
    li.append(gutter);
    if (editing) {
      li.append(h("div", { class: "src" }, ed.input));
    } else {
      const src = h("div", { class: "src", title: view.live ? null : "Click to change this line (e)" }, line === "" ? " " : highlight(line));
      if (!view.live) src.addEventListener("click", () => this.startEdit(i, "edit"));
      li.append(src);
    }
    if (!view.live) {
      li.append(
        h(
          "span",
          { class: "row-tools" },
          h("button", { type: "button", class: "row-tool", "data-action": "insert-above", title: "Add a line above this one (i)", "aria-label": `Add a line above line ${i + 1}`, onclick: () => this.startEdit(i, "insert") }, "+"),
          h("button", { type: "button", class: "row-tool del", "data-action": "delete-line", title: "Delete this line (Delete)", "aria-label": `Delete line ${i + 1}`, onclick: () => this._delete(i) }, "×"),
        ),
      );
    }
    if (editing) li.append(ed.error);
    else if (this.flash && this.flash.i === i) li.append(h("div", { class: "line-error", role: "alert" }, this.flash.text));
    return li;
  }

  _newRow(ed) {
    return h(
      "li",
      { class: "cl editing new" },
      h("span", { class: "gutter", "aria-hidden": "true" }, h("span", { class: "bp-dot" }), h("span", { class: "ln" }, "+"), h("span", { class: "arrow" })),
      h("div", { class: "src" }, ed.input),
      ed.error,
    );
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
