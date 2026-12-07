// The code panel: the centre of the screen, an old-school debugger for the one program.
// A toolbar (Run / Continue, Step, Stop, Back to start), a line-number gutter (click it:
// a breakpoint), the line about to run (an arrow and a band), the lines that have run
// (dim, with a tick), the line moving now (a stronger band) and an "end" row where the
// arrow keys write their moves.
//
// Nothing is typed as code: the numbers in a line are quiet tokens. Click one (or e / F2
// on the selected line) and it becomes a small number field: type, or Up / Down by the
// step size, then Enter. The session checks the number; its words show under the line.

import { h, icon, setText, show } from "./dom.js";
import { highlight } from "./syntax.js";

const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const UNIT_WORDS = { mm: "millimetres", deg: "degrees", ms: "milliseconds", speed: "speed" };

// actions: { go(), step(), stop(), restart(), copy(), startOver(), setTab(kind),
//            toggleBreak(i), numbers(i), setNumber(i, n, text), nudgeSize(unit),
//            deleteLine(i), changed() }
export class CodePanel {
  constructor(root, actions) {
    this.root = root;
    this.actions = actions;
    this.sel = null; // the selected line: only the screen knows about it
    this.field = null; // the open number field: { i, n, input, original, error, closing }
    this.flash = null; // { i, text }: a short message under a line (a refused change)
    this.view = null;
    this._key = "";

    this.title = h("h2", { class: "code-title" }, "The code");
    this.tabs = h("div", { class: "segmented code-tabs", role: "tablist", "aria-label": "Which code" });
    this.stepsTab = h("button", { type: "button", role: "tab", class: "seg", "data-kind": "steps", title: "Step code (s)", onclick: () => actions.setTab("steps") }, "Step code", h("kbd", {}, "s"));
    this.arcTab = h("button", { type: "button", role: "tab", class: "seg", "data-kind": "arc", title: "Smooth arcs (a)", onclick: () => actions.setTab("arc") }, "Smooth arcs", h("kbd", {}, "a"));
    this.tabs.append(this.stepsTab, this.arcTab);

    const tool = (action, iconName, label, key, onclick) =>
      h(
        "button",
        { type: "button", class: `tool tool-${action}`, "data-action": action, "aria-keyshortcuts": key === "Space" ? "Space" : key, onclick },
        icon(iconName, 20),
        h("span", { class: "tool-label" }, label),
        h("kbd", {}, key),
      );
    this.runBtn = tool("run", "play", "Run", "Enter", () => actions.go());
    this.stepBtn = tool("step", "stepOver", "Step", "Space", () => actions.step());
    this.stepBtn.title = "Run one line, then wait (Space)";
    this.stopBtn = tool("stop", "stop", "Stop", "x", () => actions.stop());
    this.restartBtn = tool("restart", "restart", "Back to start", "r", () => actions.restart());
    this.restartBtn.title = "Back to the start: put the robot back on the launch spot (r)";
    this.copyBtn = tool("copy", "copy", "Copy", "c", () => actions.copy());
    this.copyBtn.title = "Copy the code (c)";
    this.startOverBtn = h("button", { type: "button", class: "quiet-btn", "data-action": "start-over", title: "Start over: empty the code (n)", onclick: () => actions.startOver() }, "Start over", h("kbd", {}, "n"));
    this.toolbar = h("div", { class: "code-toolbar", role: "toolbar", "aria-label": "Run the code" }, this.runBtn, this.stepBtn, this.stopBtn, this.restartBtn);

    this.status = h("div", { class: "code-status", "aria-live": "polite" });
    this.list = h("ol", { class: "code-lines", "aria-label": "Code" });
    this.empty = h("p", { class: "code-empty" });
    this.scroll = h("div", { class: "code-scroll" }, this.list, this.empty);
    root.append(
      h("div", { class: "code-head" }, h("div", { class: "code-title-row" }, this.title, this.tabs, this.startOverBtn, this.copyBtn), this.toolbar),
      this.status,
      this.scroll,
    );
  }

  // ------------------------------------------------------------ what the keys can ask

  // j / k: move the selection.
  selectBy(delta) {
    const n = this.view?.lines.length || 0;
    if (!n) return;
    const cursor = this.view.debug ? this.view.debug.cursor : 0;
    const from = this.sel ?? Math.min(cursor, n) - (delta > 0 ? 1 : 0);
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
    const cursor = this.view?.debug ? this.view.debug.cursor : 0;
    return cursor < (this.view?.lines.length || 0) ? cursor : null;
  }

  toggleBreakHere() {
    const i = this.target();
    if (i !== null) this.actions.toggleBreak(i);
  }

  // e / F2: the first number in the selected line (or the cursor line).
  editHere() {
    const i = this.target();
    if (i === null || !this.view?.editable) return;
    if (!this.openNumber(i, 0)) this._flash(i, "This line has no numbers to change.");
  }

  // Delete: only a line picked with j / k (or a click), never by accident.
  deleteHere() {
    if (this.sel !== null) this._delete(this.sel);
  }

  // The line a note goes above: the selected one, or null (where the robot is).
  noteLine() {
    return this.sel;
  }

  // ------------------------------------------------------------ the number field

  // Open line i's number n as a field. false when there is no such number.
  openNumber(i, n) {
    if (!this.view || !this.view.editable) return false;
    if (this.view.moving) {
      this._flash(i, "Wait until the robot stops, then change the numbers.");
      return true;
    }
    if (this.field && this.field.i === i && this.field.n === n) return true;
    if (this.field && !this._commit()) return true; // the open one has a bad number
    const nums = this.actions.numbers(i) || [];
    if (!nums.length || n < 0 || n >= nums.length) return false;
    const original = this.view.lines[i].slice(nums[n].start, nums[n].end);
    const input = h("input", {
      type: "text",
      class: "num-field",
      inputmode: "numeric",
      value: original,
      spellcheck: "false",
      autocomplete: "off",
      "aria-label": `Line ${i + 1}: ${UNIT_WORDS[nums[n].unit] || "number"}`,
      title: "Type a number, or ↑ ↓ to change it by the step size. Enter keeps it, Esc puts it back.",
    });
    const error = h("div", { class: "line-error", role: "alert" });
    const field = { i, n, unit: nums[n].unit, input, original, error, closing: false };
    this.field = field;
    this.sel = i;
    this.flash = null;
    const fit = () => (input.style.width = `${Math.max(2, input.value.length) + 1}ch`);
    fit();
    input.addEventListener("input", () => (fit(), this._showError("")));
    input.addEventListener("keydown", (e) => this._fieldKey(e, field, fit));
    input.addEventListener("blur", () => this._fieldBlur(field));
    this._redraw(true);
    input.focus();
    input.select();
    return true;
  }

  _fieldKey(e, field, fit) {
    const stop = () => (e.preventDefault(), e.stopPropagation());
    if (e.key === "Enter") {
      stop();
      this._commit();
    } else if (e.key === "Escape") {
      stop();
      this._close();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      stop();
      const by = this.actions.nudgeSize(field.unit) * (e.key === "ArrowUp" ? 1 : -1);
      const now = Number.parseInt(field.input.value, 10);
      field.input.value = String((Number.isFinite(now) ? now : Number.parseInt(field.original, 10) || 0) + by);
      fit();
      this._showError("");
    } else if (e.key === "Tab") {
      stop();
      const { i, n } = field;
      const next = n + (e.shiftKey ? -1 : 1);
      if (!this._commit()) return;
      const count = (this.actions.numbers(i) || []).length;
      if (next >= 0 && next < count) this.openNumber(i, next);
    }
  }

  _showError(text) {
    const f = this.field;
    if (!f) return;
    setText(f.error, text || "");
    f.input.classList.toggle("bad", Boolean(text));
    f.input.setAttribute("aria-invalid", text ? "true" : "false");
  }

  // Enter: keep the number if the session takes it, else say why and stay open.
  _commit() {
    const f = this.field;
    if (!f) return true;
    const text = f.input.value.trim();
    if (text === f.original) return this._close(), true;
    const r = this.actions.setNumber(f.i, f.n, text);
    if (!r || !r.ok) {
      this._showError(r?.error || "That number can't be used.");
      return false;
    }
    this._close(false);
    this.actions.changed();
    return true;
  }

  // Clicking away keeps a good number, and keeps a bad one open with its words showing.
  _fieldBlur(f) {
    if (f.closing || this._rebuilding) return;
    setTimeout(() => {
      if (this.field !== f || document.activeElement === f.input) return;
      this._commit();
    }, 0);
  }

  _close(redraw = true) {
    const f = this.field;
    if (!f) return;
    f.closing = true;
    this.field = null;
    if (redraw) this._redraw();
  }

  get editing() {
    return Boolean(this.field);
  }

  // ------------------------------------------------------------ deleting

  _delete(i) {
    const v = this.view;
    if (!v || !v.editable) return;
    if (v.moving) return this._flash(i, "Wait until the robot stops, then change the code.");
    if (this.field) this._close(false);
    if (!this.actions.deleteLine(i)) return this._flash(i, "That line can't be deleted now.");
    const n = Math.max(0, v.lines.length - 1);
    if (this.sel !== null) this.sel = n ? Math.min(this.sel, n - 1) : null;
    this.actions.changed();
  }

  _flash(i, text) {
    this.flash = { i, text };
    this._redraw();
    clearTimeout(this._flashTimer);
    this._flashTimer = setTimeout(() => {
      this.flash = null;
      this._redraw();
    }, 3500);
  }

  _redraw(scrollToSel = false) {
    if (this.view) this.render(this.view, { scrollToSel });
  }

  // ------------------------------------------------------------ drawing

  // view: { lines, kind, arcs, debug: {cursor, current, status, jogged} | null, breaks: [i],
  //         editable, moving, status, empty, run: {label, title, enabled}, canStep,
  //         canStop, canRestart, canCopy, canStartOver }
  render(view, { scrollToSel = false } = {}) {
    if (this.view && this.view.kind !== view.kind) {
      this.sel = null; // the two codes don't share line numbers
      this._close(false);
    }
    this.view = view;
    const n = view.lines.length;
    if (!view.editable && this.field) this._close(false);
    if (this.field && this.field.i >= n) this._close(false);
    if (this.sel !== null && this.sel >= n) this.sel = n ? n - 1 : null;

    show(this.tabs, view.arcs);
    this.stepsTab.setAttribute("aria-selected", String(view.kind === "steps"));
    this.arcTab.setAttribute("aria-selected", String(view.kind === "arc"));
    this.root.dataset.status = view.debug ? view.debug.status : "start";
    this.root.dataset.kind = view.kind;

    // toolbar
    setText(this.runBtn.querySelector(".tool-label"), view.run.label);
    this.runBtn.title = `${view.run.title} (Enter)`;
    this.runBtn.disabled = !view.run.enabled;
    this.stepBtn.disabled = !view.canStep;
    this.stopBtn.disabled = !view.canStop;
    this.stopBtn.classList.toggle("armed", Boolean(view.canStop));
    this.stopBtn.title = view.canStop ? "Stop the robot now (x)" : "Stop the robot now (x): nothing is moving";
    this.restartBtn.disabled = !view.canRestart;
    this.copyBtn.disabled = !view.canCopy;
    this.startOverBtn.disabled = !view.canStartOver;
    setText(this.status, view.status || "");
    show(this.status, Boolean(view.status));

    // With no program on the hub the code is drawn as at the start: cursor on line 1.
    const debug = view.debug;
    const cursor = debug ? debug.cursor : 0;
    const showEnd = cursor >= n;
    const f = this.field;
    const key = JSON.stringify([view.lines, view.kind, view.editable, f && [f.i, f.n], showEnd, this.flash]);
    if (key !== this._key) {
      this._key = key;
      this._build(view, showEnd);
    }

    // classes that change without a rebuild
    const breaks = new Set(view.breaks || []);
    let scrollTo = null;
    for (const li of this.list.children) {
      if (!li.dataset.line) continue;
      const i = Number(li.dataset.line);
      const isEnd = li.classList.contains("end");
      const current = Boolean(debug) && debug.current === i;
      const here = !current && (debug ? debug.current === null || debug.current === undefined : true) && i === cursor;
      const added = Boolean(debug) && !isEnd && debug.jogged > 0 && i >= cursor - debug.jogged && i < cursor;
      li.classList.toggle("bp", !isEnd && breaks.has(i));
      li.classList.toggle("ran", Boolean(debug) && !isEnd && i < cursor && !current && !added);
      li.classList.toggle("added", added); // the arrow keys just wrote these
      li.classList.toggle("cursor", here);
      li.classList.toggle("current", current);
      li.classList.toggle("sel", !isEnd && this.sel === i);
      const gutter = li.querySelector(".gutter");
      if (gutter && !isEnd) gutter.setAttribute("aria-pressed", String(breaks.has(i)));
      if (current || here) scrollTo = li;
      if (scrollToSel && this.sel === i) scrollTo = li;
    }
    const spot = scrollTo ? `${scrollTo.dataset.line}:${scrollTo.className}` : null;
    if (scrollTo && (spot !== this._spot || scrollToSel)) scrollTo.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
    this._spot = spot;

    show(this.empty, !n);
    setText(this.empty, view.empty || "");
  }

  _build(view, showEnd) {
    const f = this.field;
    const hadFocus = f && document.activeElement === f.input;
    this._rebuilding = true;
    const rows = view.lines.map((line, i) => this._row(view, line, i));
    if (showEnd) {
      rows.push(
        h(
          "li",
          { class: "cl end", "data-line": String(view.lines.length) },
          h("span", { class: "gutter", "aria-hidden": "true" }, h("span", { class: "bp-dot" }), h("span", { class: "ln" }, ""), h("span", { class: "arrow" })),
          h("div", { class: "src end-text" }, view.lines.length ? "end: what you drive now is added here" : "end"),
        ),
      );
    }
    this.list.replaceChildren(...rows);
    this._rebuilding = false;
    if (hadFocus) f.input.focus();
  }

  _row(view, line, i) {
    const f = this.field;
    const comment = !isCode(line);
    const li = h("li", { class: `cl${comment ? " comment" : ""}${f && f.i === i ? " editing" : ""}`, "data-line": String(i) });
    li.append(
      h(
        "button",
        {
          type: "button",
          class: "gutter",
          "data-action": "break",
          title: "Breakpoint: click to stop here before this line runs (b)",
          "aria-label": `Line ${i + 1}: stop here`,
          onclick: () => this.actions.toggleBreak(i),
        },
        h("span", { class: "bp-dot" }),
        h("span", { class: "ln" }, String(i + 1)),
        h("span", { class: "arrow" }),
      ),
    );
    const src = h("div", { class: "src" });
    src.addEventListener("click", () => {
      this.sel = i;
      this._redraw();
    });
    const nums = view.editable && !comment ? this.actions.numbers(i) || [] : [];
    let pos = 0;
    nums.forEach((num, n) => {
      if (num.start > pos) src.append(...highlight(line.slice(pos, num.start)));
      if (f && f.i === i && f.n === n) {
        src.append(f.input);
      } else {
        src.append(
          h(
            "span",
            {
              class: "num-tok",
              role: "button",
              "data-n": String(n),
              title: "Click to change this number",
              onclick: (e) => {
                e.stopPropagation();
                this.openNumber(i, n);
              },
            },
            line.slice(num.start, num.end),
          ),
        );
      }
      pos = num.end;
    });
    if (pos < line.length) src.append(...highlight(line.slice(pos)));
    if (!line) src.append(" ");
    li.append(src);
    if (view.editable) {
      li.append(
        h(
          "span",
          { class: "row-tools" },
          h("button", { type: "button", class: "row-tool del", "data-action": "delete-line", title: "Delete this line (Delete)", "aria-label": `Delete line ${i + 1}`, onclick: () => this._delete(i) }, "×"),
        ),
      );
    }
    if (f && f.i === i) li.append(f.error);
    else if (this.flash && this.flash.i === i) li.append(h("div", { class: "line-error", role: "alert" }, this.flash.text));
    return li;
  }
}
