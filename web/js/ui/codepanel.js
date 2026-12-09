// The code panel: the center of the screen, an old-school debugger for the one program.
// A toolbar (Run / Continue, Step, Finish, Stop: only the ones that can act now), a
// line-number gutter (click it:
// a breakpoint), the line about to run (an arrow and a band), the lines that have run
// (dim, with a tick), the line moving now (a stronger band) and an "end" row where the
// arrow keys write their moves.
//
// Nothing is typed as code: the numbers in a line are quiet tokens. Click one (or e / F2
// on the selected line) and it becomes a small number field: type, or Up / Down by the
// move size, then Enter. The session checks the number; its words show under the line.
// While the robot is live only some lines can change (session.canChange()): the line it
// has just done shows its numbers as "live" (changing one moves the robot), the lines it
// drove before that are locked and say why when clicked.

import { h, icon, setText, show } from "./dom.js";
import { highlight } from "./syntax.js";

const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const UNIT_WORDS = { mm: "millimeters", deg: "degrees", ms: "milliseconds", speed: "speed" };

// With arcs on in the settings, "Steps | Smooth arcs" picks how the same path is run. It
// is on screen only with the robot let go (the one moment the choice means something:
// "how do I run this now?"), in the row of buttons after Run and Step. The arcs view says
// what it is in one line (and warns when no spots are marked).
//
// The head is one row in every state: the run buttons on the left, the primary one (what
// Enter does: Run, Continue or Finish; Stop while a line moves) always first and at a
// fixed width so Step never jumps; Clear run and Copy at the far end, always in the same
// place. When a row is too tight the key chips go first (_fitHead()), never the words.
//
// actions: { go(), step(), stop(), finish(), copy(), clearRun(), setTab(kind),
//            toggleBreak(i), numbers(i), canChange(i, what), setNumber(i, n, text),
//            nudgeSize(unit), deleteLine(i), changed() }
export class CodePanel {
  constructor(root, actions) {
    this.root = root;
    this.actions = actions;
    this.sel = null; // the selected line: only the screen knows about it
    this.field = null; // the open number field: { i, n, input, original, error, closing }
    this.flash = null; // { i, text }: a short message under a line (a refused change)
    this.view = null;
    this._key = "";

    this.tabs = h("div", { class: "segmented code-tabs", role: "tablist", "aria-label": "Run as", title: "Run as: Steps (one move at a time) or Smooth arcs (the same path as one flowing drive)" });
    this.stepsTab = h("button", { type: "button", role: "tab", class: "seg", "data-kind": "steps", title: "Run as Steps: one move at a time, the code you drive and change (s)", onclick: () => actions.setTab("steps") }, icon("pathSharp", 16), "Steps", h("kbd", {}, "s"));
    this.arcTab = h("button", { type: "button", role: "tab", class: "seg", "data-kind": "arc", title: "Run as Smooth arcs: the same path as one flowing drive (a)", onclick: () => actions.setTab("arc") }, icon("pathRound", 16), "Smooth arcs", h("kbd", {}, "a"));
    this.tabs.append(this.stepsTab, this.arcTab);
    this.runAs = h("div", { class: "run-as" }, this.tabs);

    const tool = (action, iconName, label, key, onclick) =>
      h(
        "button",
        { type: "button", class: `tool tool-${action}`, "data-action": action, "aria-keyshortcuts": key === "Space" ? "Space" : key, onclick },
        icon(iconName, 16),
        h("span", { class: "tool-label" }, label),
        h("kbd", {}, key),
      );
    // Run: its words are "Run", "Continue" or (at the end) "Run again" with "from the
    // launch spot" beside it.
    this.runLabel = h("span", { class: "tool-label" }, "Run");
    this.runSub = h("span", { class: "tool-sub", hidden: true });
    this.runBtn = h(
      "button",
      { type: "button", class: "tool tool-run", "data-action": "run", "aria-keyshortcuts": "Enter", onclick: () => actions.go() },
      icon("play", 16),
      h("span", { class: "tool-words" }, this.runLabel, this.runSub),
      h("kbd", {}, "Enter"),
    );
    this.stepBtn = tool("step", "stepOver", "Step", "Space", () => actions.step());
    this.stepBtn.title = "Run one line, then wait (Space)";
    this.stopBtn = tool("stop", "stop", "Stop", "x", () => actions.stop());
    this.stopBtn.title = "Stop the robot now (x)";
    // Finish: the robot lets go, to be carried back to the launch spot. Its key is
    // Enter when it is the main button (plotting, the end of a run), f at a pause.
    this.finishBtn = tool("finish", "restart", "Finish", "f", () => actions.finish());
    this.copyBtn = tool("copy", "copy", "Copy", "c", () => actions.copy());
    this.copyBtn.title = "Copy the code (c)";
    this.clearBtn = h("button", { type: "button", class: "tool clear-btn", "data-action": "clear-run", title: "Clear run: empty the code; a moving robot is stopped first (n)", "aria-keyshortcuts": "n", onclick: () => actions.clearRun() }, icon("trash", 16), h("span", { class: "tool-label" }, "Clear run"), h("kbd", {}, "n"));
    // In the row the primary button comes first (CSS order): Run / Continue, Finish when
    // it is what Enter does, or Stop while a line moves; then Step, then Finish at a pause.
    this.toolbar = h("div", { class: "code-toolbar", role: "toolbar", "aria-label": "Run the code" }, this.runBtn, this.stopBtn, this.stepBtn, this.finishBtn);

    // The arcs view: what it is, and a warning when no spots are marked.
    this.arcNote = h("div", { class: "code-note", "data-value": "arc-note" }, "Smooth arcs: the Steps' path as one flowing drive. It changes when the Steps do.");
    this.arcWarn = h(
      "div",
      { class: "code-warn", "data-value": "arc-warn", role: "note" },
      icon("warn", 18),
      h("span", {}, "No spots marked, so this is one curve from start to end and it cuts the corners. In Steps, press p where the robot must pass."),
    );
    this.status = h("span", { class: "code-status", "aria-live": "polite" });
    this.statusRow = h("div", { class: "code-status-row" }, this.status);
    this.list = h("ol", { class: "code-lines", "aria-label": "Code" });
    this.empty = h("p", { class: "code-empty" });
    this.scroll = h("div", { class: "code-scroll" }, this.list, this.empty);
    this.head = h("div", { class: "code-head" }, h("div", { class: "code-run" }, this.toolbar, this.runAs), h("div", { class: "code-end" }, this.clearBtn, this.copyBtn));
    root.append(
      // One row: the run buttons (and Run as, when it is on screen) on the left, Clear run
      // and Copy at the far end.
      this.head,
      this.arcNote,
      this.arcWarn,
      this.statusRow,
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
    const rule = this.actions.canChange(i, "number");
    if (rule && !rule.ok) {
      if (this.field && !this._commit()) return true;
      this.sel = i;
      this._flash(i, rule.error);
      return true;
    }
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
      title: "Type a number, or ↑ ↓ to change it by the move size. Enter keeps it, Esc puts it back.",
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
    const rule = this.actions.canChange(i, "delete");
    if (rule && !rule.ok) return this._flash(i, rule.error);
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

  // The head is one row. When the run buttons don't fit beside Clear run and Copy, their
  // key chips go, a step at a time: Run as's (s, a), then Step's and Finish's (Space, f),
  // then the primary button's (Enter, which also lets go of its fixed width); the glyphs
  // only after that. (Clear run's and Copy's own chips go by the panel's width alone, in
  // the CSS, so the two never move.)
  _fitHead() {
    if (!this._headWatch && window.ResizeObserver) (this._headWatch = new ResizeObserver(() => this._fitHead())).observe(this.root);
    const head = this.head;
    const run = head.firstChild;
    const end = head.lastChild;
    const pad = parseFloat(getComputedStyle(head).paddingRight) || 0;
    const fits = () => run.getBoundingClientRect().right <= end.getBoundingClientRect().left - 4 && end.getBoundingClientRect().right <= head.getBoundingClientRect().right - pad + 0.5;
    let tight = 0;
    head.dataset.tight = "0";
    while (tight < 4 && !fits()) head.dataset.tight = String(++tight);
  }

  // view: { lines, kind, runAs, debug: {cursor, current, status, jogged} | null, breaks: [i],
  //         editable, moving, status, empty, tools, canCopy, canClear,
  //         arcWarn, rules: [canChange(i) result] | null,
  //         flash: null | {lines: Set, nums: Map(i -> Set(n)), until} }
  //   tools: { run: null | {label, title, enabled, primary}, step: null | {enabled, title},
  //            finish: null | {enabled, primary}, stop: null | {enabled} }: null = not on screen
  //   flash: lines (and numbers in them) an arrow key just added or changed.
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

    show(this.runAs, Boolean(view.runAs));
    show(this.arcNote, view.kind === "arc");
    show(this.arcWarn, view.kind === "arc" && Boolean(view.arcWarn));
    this.stepsTab.setAttribute("aria-selected", String(view.kind === "steps"));
    this.arcTab.setAttribute("aria-selected", String(view.kind === "arc"));
    this.root.dataset.status = view.debug ? view.debug.status : "start";
    this.root.dataset.kind = view.kind;

    // toolbar: only the buttons that mean something now
    const t = view.tools;
    show(this.runBtn, Boolean(t.run));
    if (t.run) {
      setText(this.runLabel, t.run.label);
      show(this.runSub, false);
      this.runBtn.title = `${t.run.title} (Enter)`;
      this.runBtn.disabled = !t.run.enabled;
      this.runBtn.classList.toggle("primary", Boolean(t.run.enabled && t.run.primary));
    }
    show(this.stepBtn, Boolean(t.step));
    if (t.step) {
      this.stepBtn.disabled = !t.step.enabled;
      this.stepBtn.title = `${t.step.title || "Run one line, then wait"} (Space)`;
    }
    show(this.finishBtn, Boolean(t.finish));
    if (t.finish) {
      const key = t.finish.primary ? "Enter" : "f";
      this.finishBtn.disabled = !t.finish.enabled;
      this.finishBtn.classList.toggle("primary", Boolean(t.finish.enabled && t.finish.primary));
      this.finishBtn.classList.toggle("lead", Boolean(t.finish.primary)); // first in the row
      setText(this.finishBtn.querySelector("kbd"), key);
      this.finishBtn.setAttribute("aria-keyshortcuts", key);
      this.finishBtn.title = `Finish: the robot lets go, so you can carry it back to the launch spot (${key})`;
    }
    show(this.stopBtn, Boolean(t.stop));
    if (t.stop) {
      this.stopBtn.disabled = !t.stop.enabled;
      this.stopBtn.classList.toggle("armed", Boolean(t.stop.enabled));
    }
    this.copyBtn.disabled = !view.canCopy;
    this.clearBtn.disabled = !view.canClear;
    this._fitHead();
    // the status line is one line, there whenever there is code (so the code doesn't jump
    // up and down between states); with no code the panel's own words say it all
    setText(this.status, view.status || "");
    show(this.statusRow, Boolean(view.status));

    // With no program on the hub the code is drawn as at the start: cursor on line 1.
    const debug = view.debug;
    const cursor = debug ? debug.cursor : 0;
    const showEnd = cursor >= n;
    const f = this.field;
    const key = JSON.stringify([view.lines, view.kind, view.editable, f && [f.i, f.n], showEnd, this.flash, view.rules]);
    if (key !== this._key) {
      this._key = key;
      this._build(view, showEnd);
    }

    // classes that change without a rebuild
    const breaks = new Set(view.breaks || []);
    const flash = view.flash && Date.now() < view.flash.until && !reducedMotion() ? view.flash : null;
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
      const flashing = Boolean(flash) && !isEnd && flash.lines.has(i);
      li.classList.toggle("jog-flash", flashing);
      const nums = flashing && flash.nums.get(i);
      for (const tok of li.querySelectorAll(".num-tok")) tok.classList.toggle("num-flash", Boolean(nums) && nums.has(Number(tok.dataset.n)));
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
    const rule = view.rules ? view.rules[i] : null;
    const tokClass = rule && !rule.ok ? "num-tok locked" : rule && rule.moves ? "num-tok live" : "num-tok";
    const tokTitle = rule && !rule.ok ? rule.error : rule && rule.moves ? "Change it and the robot moves by the difference" : "Click to change this number";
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
              class: tokClass,
              role: "button",
              "data-n": String(n),
              title: tokTitle,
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
