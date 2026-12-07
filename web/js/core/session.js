// The app without a screen: the connection, the jog (pose, queue, undo), the attempts,
// their code and the debugger that runs it a line at a time. The screen calls its methods and redraws on "change". A port of
// the state machine in src/runforge/app.py (handle, jog_line, jog_send, jog_undo,
// jog_finish, start, start_jog, drive, set_running, dropped, the motor keys...), minus
// speeds, music, tap-to-spin and the text box, which the web app doesn't have.
//
// Everything the hub does arrives through the Hub interface in web/DESIGN.md, so the
// pretend hub and a real one are the same to this file.

import { INTERNAL_NAMES, arcCode, gearsOk, mergeMotors, namesFromConfig, ratio, simulate, stepsCode, trains } from "./codegen.js";
import { defaults, loadAttempts, saveAttempts } from "./config.js";
import { displayLine, isCodeLine, mergeLines, parseLine, renderLine, wireCommand } from "./lines.js";
import { pyRound } from "./path_math.js";
import { JOG_SPEED, RUN_SPEED, debugProgram, jogProgram } from "./programs.js";

export { JOG_SPEED };

// Jog step sizes: (mm, degrees) for one press of an arrow.
export const STEPS = Object.freeze([[5, 1], [10, 5], [25, 5], [50, 15], [100, 30]].map((s) => Object.freeze(s)));
// The motor keys' step, in degrees (at the ARM when the motor has an attachment's gears).
export const MOTOR_STEPS = Object.freeze([1, 5, 15, 45, 90]);
// Attachment motor nudges always run at this speed, in degrees per second.
export const MOTOR_SPEED = 200;

const SIDE = { C: "right", D: "left" }; // the right attachment motor is C, the left one D
const MAX_ERRORS = 15;

// The hub's battery as a rough percent. The SPIKE hub pack is two Li-ion cells: ~8.3 V
// full, and Pybricks shuts the hub down somewhere under 7 V, so that end is 0. Under
// load the voltage sags, so the number dips while driving and comes back a little
// after: that's real, not noise.
export function batteryPercent(mv) {
  return Math.max(0, Math.min(100, pyRound(((mv - 6800) / (8300 - 6800)) * 100)));
}

function battery(mv) {
  const percent = batteryPercent(mv);
  return { mv, percent, level: percent >= 50 ? "good" : percent >= 25 ? "low" : "critical" };
}

const clone = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const sameCmd = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const isCode = isCodeLine;
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const round1 = (x) => {
  const r = Math.round(x * 10) / 10;
  return r === 0 ? 0 : r;
};
const radians = (deg) => deg * (Math.PI / 180);

export class Session {
  constructor({ config, storage = null } = {}) {
    this.config = config || defaults();
    this.storage = storage;
    this._listeners = { change: new Set(), config: new Set() };
    this._hub = null;
    this._unsubscribe = [];
    // mode = what the hub program is (Python's state["mode"]): "idle", "jog" (the jog
    // program, until done), "jogged" (the jog program ending after done), "debug" (the
    // debug program: an attempt's code, a line at a time).
    this._mode = "idle";
    this._running = false; // the hub says a program is running
    this._userLeft = false; // disconnect() was asked for: the drop that follows isn't a loss
    this._changeQueued = false;
    this._runIndex = null; // the attempt the debugger is running
    this._dbg = null; // the debugger's own notes while state.debug is set (see _debugStart)
    this._dbgEnding = null; // why the debug program is being ended: "restart", "quiet" or null
    const attempts = storage ? loadAttempts(storage) : [];
    this.state = {
      phase: "disconnected",
      callout: "CONNECT",
      message: "Turn the hub on (blinking blue), then press Connect.",
      hubName: "",
      isFake: false,
      battery: null,
      uploadProgress: 0,
      keys: "drive",
      stepIndex: 1,
      motorStepIndex: 2,
      motor: "C",
      // Which attachment is on which motor is only for this session: a choice left over
      // from last time could be the wrong arm, and every number would quietly be wrong.
      attach: { C: null, D: null },
      jog: { moves: [], pose: [0, 0, 0], trail: [[0, 0]], busy: false, waiting: 0 },
      attempts,
      selected: attempts.length ? attempts.length - 1 : null,
      debug: null, // see "The debugger" in web/DESIGN.md
      lastKind: "steps",
      errors: [],
    };
    this._jog = { d: 0, busy: null, sent: null, queue: [], noMotor: false };
  }

  // ---------------------------------------------------------------- events

  on(type, fn) {
    if (!this._listeners[type]) this._listeners[type] = new Set();
    this._listeners[type].add(fn);
    return () => this._listeners[type].delete(fn);
  }

  _emit(type, arg) {
    for (const fn of [...(this._listeners[type] || [])]) {
      try {
        fn(arg);
      } catch (e) {
        console.error(`session "${type}" listener failed:`, e);
      }
    }
  }

  // Many changes in a row make one "change": the screen redraws once.
  _changed() {
    if (this._changeQueued) return;
    this._changeQueued = true;
    queueMicrotask(() => {
      this._changeQueued = false;
      this._emit("change", this.state);
    });
  }

  _say(callout, message) {
    // callout = the big word kids read from across the table; message = the details.
    if (callout) this.state.callout = callout;
    this.state.message = message;
    this._changed();
  }

  _error(text) {
    this.state.errors.push(String(text));
    this.state.errors.splice(0, Math.max(0, this.state.errors.length - MAX_ERRORS));
    this._changed();
  }

  setConfig(cfg) {
    this.config = cfg;
    // A side that has no motor any more can't have gears on it.
    for (const port of ["C", "D"]) if (!cfg.attachments?.[SIDE[port]]) this.state.attach[port] = null;
    this._changed();
  }

  // ---------------------------------------------------------------- attempts

  get _attempts() {
    return this.state.attempts;
  }

  nextLetter() {
    const n = this._attempts.length;
    return n < 26 ? String.fromCharCode(65 + n) : `#${n + 1}`;
  }

  _saveAttempts() {
    if (!this.storage) return;
    try {
      saveAttempts(this.storage, this._attempts);
    } catch (e) {
      this._error(`Couldn't save the attempts in this browser: ${e.message}`);
    }
  }

  // Keep the jog so far as a new attempt and select it.
  _finish(stoppedEarly) {
    const jog = this.state.jog;
    const attempt = {
      letter: this.nextLetter(),
      moves: clone(jog.moves),
      pose: jog.pose.slice(),
      trail: clone(jog.trail),
      runs: { steps: 0, arc: 0 },
      stoppedEarly,
    };
    this._attempts.push(attempt);
    this.state.selected = this._attempts.length - 1;
    jog.moves = []; // kept now: never kept twice
    this._saveAttempts();
    this._changed();
    return attempt;
  }

  select(index) {
    if (index === null || (Number.isInteger(index) && index >= 0 && index < this._attempts.length)) {
      if (this.state.debug && this.state.debug.index !== index) this._quitDebug("quiet"); // its code isn't on screen any more
      this.state.selected = index;
      if (index !== null) this._say(null, `Picked attempt ${this._attempts[index].letter}.`);
      this._changed();
    }
  }

  // Next (+1) or previous (-1) attempt, going round.
  pick(step) {
    const n = this._attempts.length;
    if (n) this.select((((this.state.selected ?? 0) + step) % n + n) % n);
  }

  clearAll() {
    if (this.state.debug) this._quitDebug("quiet");
    this._attempts.length = 0;
    this.state.selected = null;
    this._saveAttempts();
    this._say(this.state.phase === "jog" ? null : "READY", "Cleared every attempt. The next one starts at A.");
  }

  // The code for the selected attempt.
  code(kind, names = namesFromConfig(this.config)) {
    return this.state.selected === null ? [] : this.codeFor(this.state.selected, kind, names);
  }

  // An attempt's code starts as what its moves make. The first edit (typed, or jogged
  // in at a pause) makes it the attempt's own list of lines: attempt.code[kind], kept
  // in RunForge's own names and shown in the team's.
  codeFor(index, kind, names = namesFromConfig(this.config)) {
    const attempt = this._attempts[index];
    if (!attempt) return [];
    if (kind === "arc" && !this.config.arcs) return [];
    const own = attempt.code && attempt.code[kind];
    if (own) return own.map((line) => displayLine(line, names));
    if (kind === "arc") return arcCode(mergeMotors(attempt.moves), attempt.pose, names);
    return stepsCode(attempt.moves, names);
  }

  _kind(kind) {
    if (this.state.debug) return this.state.debug.kind;
    return (kind || this.state.lastKind) === "arc" && this.config.arcs ? "arc" : "steps";
  }

  isEdited(kind) {
    const attempt = this._attempts[this.state.selected];
    return Boolean(attempt && attempt.code && attempt.code[this._kind(kind)]);
  }

  // The selected attempt's own lines for this kind of code, made from its moves the
  // first time they are needed. null if there is no attempt.
  _ownLines(kind) {
    const index = this.state.selected;
    const attempt = this._attempts[index];
    if (!attempt) return null;
    if (!attempt.code) attempt.code = {};
    if (!attempt.code[kind]) attempt.code[kind] = this.codeFor(index, kind, INTERNAL_NAMES);
    return attempt.code[kind];
  }

  breaks(kind) {
    const attempt = this._attempts[this.state.selected];
    return ((attempt && attempt.breaks && attempt.breaks[this._kind(kind)]) || []).slice();
  }

  _setBreaks(kind, list) {
    const attempt = this._attempts[this.state.selected];
    if (!attempt) return;
    attempt.breaks = { ...(attempt.breaks || {}), [kind]: [...new Set(list)].sort((a, b) => a - b) };
  }

  // A breakpoint pauses the run before its line. On a note or an empty line it lands
  // on the next line that does something.
  toggleBreak(i, kind) {
    const k = this._kind(kind);
    const lines = this.codeFor(this.state.selected, k, INTERNAL_NAMES);
    let at = Math.trunc(i);
    while (at >= 0 && at < lines.length && !isCode(lines[at])) at++;
    if (!(at >= 0 && at < lines.length)) return false;
    this._settleJogged(); // the line numbers are fixed from here: u can't move them any more
    const now = this.breaks(k);
    this._setBreaks(k, now.includes(at) ? now.filter((b) => b !== at) : [...now, at]);
    this._saveAttempts();
    this._changed();
    return true;
  }

  // Is this line something the debugger can run? For checking while it is typed.
  checkLine(text) {
    const parsed = parseLine(text, namesFromConfig(this.config));
    return parsed.ok ? { ok: true } : { ok: false, error: parsed.error };
  }

  // Why the code can't be changed right now, or null if it can.
  _codeLocked() {
    if (this.state.selected === null) return "Drive an attempt first: then its code can be changed.";
    if (this._mode === "jog" && this._running) return "Finish this drive first (Enter), then change the code.";
    const dbg = this.state.debug;
    // A speed change or letting go of the wheels moves nothing: only real moves lock the code.
    const moving = (word) => word && word !== "S" && word !== "X";
    if ((dbg && dbg.status !== "paused" && dbg.status !== "finished") || moving(this._jog.busy) || this._jog.queue.some((q) => moving(q[0]))) {
      return "Wait until the robot stops, then change the code.";
    }
    return null;
  }

  // One typed line, checked: { ok: true, line } in RunForge's own names, or { ok: false, error }.
  _typed(text) {
    const locked = this._codeLocked();
    if (locked) return { ok: false, error: locked };
    const parsed = parseLine(text, namesFromConfig(this.config));
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return { ok: true, line: renderLine(parsed.stmt, INTERNAL_NAMES) };
  }

  _codeChanged() {
    this._saveAttempts();
    this._changed();
  }

  editLine(i, text, kind) {
    const typed = this._typed(text);
    if (!typed.ok) return typed;
    const k = this._kind(kind);
    this._settleJogged();
    const lines = this._ownLines(k);
    if (!(Number.isInteger(i) && i >= 0 && i < lines.length)) return { ok: false, error: "That line isn't there any more." };
    lines[i] = typed.line;
    if (!isCode(typed.line)) this._setBreaks(k, this.breaks(k).filter((b) => b !== i));
    this._codeChanged();
    return { ok: true };
  }

  // Insert before line i (i = how many lines there are adds one at the end).
  insertLine(i, text, kind) {
    const typed = this._typed(text);
    if (!typed.ok) return typed;
    const k = this._kind(kind);
    this._settleJogged();
    const lines = this._ownLines(k);
    if (!(Number.isInteger(i) && i >= 0 && i <= lines.length)) return { ok: false, error: "That line isn't there any more." };
    lines.splice(i, 0, typed.line);
    this._setBreaks(k, this.breaks(k).map((b) => (b >= i ? b + 1 : b)));
    const dbg = this.state.debug;
    if (dbg && i < dbg.cursor) dbg.cursor += 1; // a line added above where the robot is has not been run
    this._codeChanged();
    return { ok: true };
  }

  deleteLine(i, kind) {
    if (this._codeLocked()) {
      this._say(null, this._codeLocked());
      return false;
    }
    const k = this._kind(kind);
    this._settleJogged();
    const lines = this._ownLines(k);
    if (!(Number.isInteger(i) && i >= 0 && i < lines.length)) return false;
    lines.splice(i, 1);
    this._setBreaks(k, this.breaks(k).filter((b) => b !== i).map((b) => (b > i ? b - 1 : b)));
    const dbg = this.state.debug;
    if (dbg && i < dbg.cursor) dbg.cursor -= 1;
    this._codeChanged();
    return true;
  }

  // Throw the edits away: the code is what the attempt's moves make again.
  revertCode(kind) {
    const k = this._kind(kind);
    const attempt = this._attempts[this.state.selected];
    if (!attempt || !attempt.code || !attempt.code[k]) return false;
    if (this.state.debug) this._quitDebug("restart"); // the line numbers on the hub's side are about to change
    delete attempt.code[k];
    if (attempt.breaks) delete attempt.breaks[k];
    this._codeChanged();
    this._say(null, `Attempt ${attempt.letter}'s code is back to what was driven.`);
    return true;
  }

  // ---------------------------------------------------------------- the connection

  _connected() {
    return Boolean(this._hub && this._hub.connected);
  }

  _listen(hub) {
    for (const off of this._unsubscribe) off();
    this._unsubscribe = [
      hub.on("line", (line) => {
        try {
          this._handle(line);
        } catch (e) {
          // A mistake in here must not stop the next lines from being heard.
          this._error(`Couldn't understand "${line}": ${e.message}`);
        }
      }),
      hub.on("running", (running) => this._setRunning(running)),
      hub.on("progress", (p) => {
        this.state.uploadProgress = p;
        this._changed();
      }),
      hub.on("disconnect", () => this._dropped()),
    ];
  }

  // Takes a hub that isn't connected yet. On success it goes straight into a new
  // attempt: jogging is the only way in, like the Python app.
  async connect(hub) {
    if (!hub) return false;
    if (hub !== this._hub) {
      this._hub = hub;
      this._listen(hub);
    }
    this._userLeft = false;
    this.state.phase = "connecting";
    this._say("SEARCHING", "Looking for the hub... is it on and blinking blue?");
    try {
      await hub.connect();
    } catch (e) {
      this._connectFailed(e);
      return false;
    }
    this.state.hubName = hub.name || "";
    this.state.isFake = Boolean(hub.isFake);
    this._mode = "idle";
    this._running = false;
    this.state.phase = "ready";
    this._say("READY", `Connected to ${this.state.hubName || "the hub"}.`);
    await this.newAttempt();
    return true;
  }

  _connectFailed(e) {
    const code = e && e.code;
    const lost = (message) => {
      this.state.phase = "lost";
      this._say("LOST", message);
    };
    const off = (message) => {
      this.state.phase = "disconnected";
      this._say("CONNECT", message);
    };
    if (code === "cancelled") off("No hub was picked. Press Connect and choose your hub from the list.");
    else if (code === "unsupported") off("This browser can't use Bluetooth. Open RunForge in Chrome or Edge.");
    else if (code === "firmware") off("That hub needs Pybricks firmware 3.3 or newer. Install it at code.pybricks.com, then connect again.");
    else {
      if (!code) this._error(`Connecting: ${e && e.message}`);
      lost("Found the hub but couldn't connect. Turn it off and on, then press Reconnect.");
    }
  }

  async reconnect() {
    if (!this._hub) {
      this._say("CONNECT", "Press Connect and pick your hub.");
      return false;
    }
    return this.connect(this._hub);
  }

  async disconnect() {
    if (!this._hub) return;
    this._userLeft = true;
    if (this._mode === "jog") this._keepEarly();
    try {
      if (this._hub.connected && this._hub.running) await this._hub.stop();
      await this._hub.disconnect();
    } catch {
      // gone already: that's what we wanted
    }
    this._reset();
    this.state.phase = "disconnected";
    this._say("CONNECT", "Disconnected. Press Connect to drive again.");
  }

  // The link dropped and nobody asked it to.
  _dropped() {
    if (this._userLeft) return;
    if (this._mode === "jog") this._keepEarly();
    this._reset();
    this.state.phase = "lost";
    this._say("LOST", "Lost the hub! Turn it on (blinking blue), then press Reconnect. Your attempts are kept.");
  }

  _reset() {
    this._mode = "idle";
    this._running = false;
    this.state.debug = null;
    this._dbg = null;
    this._dbgEnding = null;
    this._jog.busy = null;
    this._jog.queue = [];
    this._syncJog();
    this.state.battery = null;
  }

  // A hub call failed. Nothing here throws: the screen says what happened instead.
  _hubFailed(e) {
    const code = e && e.code;
    if (code === "timeout" || code === "not-connected") {
      if (this.state.phase !== "lost") this._dropped();
      return;
    }
    if (code === "compile") {
      for (const line of e.lines && e.lines.length ? e.lines : [e.message]) this._error(line);
      this._say("STOPPED", "That program has a mistake in it, so it wasn't sent. The details are in the errors.");
    } else if (code === "too-big") {
      this._error(e.message);
      this._say("STOPPED", "That program is too big for the hub, so it wasn't sent.");
    } else {
      this._error(e && e.message ? e.message : String(e));
      this._say("STOPPED", "Something went wrong talking to the hub: see the errors.");
    }
    this._mode = "idle";
    this.state.debug = null;
    this._dbg = null;
    this.state.phase = this._connected() ? "ready" : "lost";
    this._changed();
  }

  async _write(text) {
    try {
      await this._hub.writeLine(text);
      return true;
    } catch (e) {
      this._hubFailed(e);
      return false;
    }
  }

  // Stop whatever is running first, so a new program can replace it. prepare() runs
  // once the old program has stopped and returns what to say while uploading.
  async _start(source, mode, prepare) {
    const hub = this._hub;
    if (!this._connected()) {
      this._say(null, "Connect to the hub first.");
      return false;
    }
    try {
      await hub.halt();
    } catch (e) {
      this._hubFailed(e);
      return false;
    }
    // Only now switch modes. Switching first let the OLD program's "stopped" report land
    // in the new mode (the jog then thought it had ended, and ignored "JOG READY").
    // If halt() came back without that report, it's handled here, in the old mode.
    if (this._running) this._setRunning(false);
    this._running = false;
    this._mode = mode;
    const message = prepare();
    this.state.phase = "uploading";
    this.state.uploadProgress = 0;
    this._say("UPLOADING", message);
    try {
      await hub.run(source);
    } catch (e) {
      this._hubFailed(e);
      return false;
    }
    return true;
  }

  // The hub's "user program running" flag changed.
  _setRunning(running) {
    const was = this._running;
    this._running = running;
    if (!(was && !running)) return;
    this._jog.busy = null;
    this._jog.queue = [];
    this._syncJog();
    if (this._mode === "jog") {
      // Stopped (the Stop button, the hub's button, a crash) before Done.
      this._mode = "jogged";
      const kept = this._keepEarly();
      this.state.phase = "ready";
      this._say(
        "STOPPED",
        kept
          ? `Stopped before Done: what it drove so far is kept as attempt ${kept.letter}.`
          : "Stopped. Press n to drive again.",
      );
    } else if (this._mode === "jogged") {
      this.state.phase = "ready"; // done() already said "saved"
      this._changed();
    } else if (this._mode === "debug") {
      // The debug program ended: Stop, Back to start, the hub's button, or a crash.
      const dbg = this.state.debug;
      const why = this._dbgEnding;
      this._mode = "idle";
      this.state.debug = null;
      this._dbg = null;
      this._dbgEnding = null;
      this.state.jog.moves = [];
      this.state.phase = "ready";
      if (why === "restart") {
        this._say("READY", "Back at the start. Put the robot on the launch spot, then press Enter to run or Space to step.");
      } else if (why !== "quiet") {
        const where = dbg && dbg.status !== "starting" && dbg.status !== "finished" ? ` at line ${Math.min(dbg.current ?? dbg.cursor, this._lineCount(dbg) - 1) + 1}` : "";
        this._say("STOPPED", `Stopped${where}. Put the robot back on the launch spot: Enter runs from the top.`);
      }
      this._changed();
    }
  }

  _lineCount(dbg) {
    return this.codeFor(dbg.index, dbg.kind, INTERNAL_NAMES).length;
  }

  // The jog program stopped before Done. The Python app threw those moves away; here
  // whatever was driven is kept, marked as stopped early.
  _keepEarly() {
    return this.state.jog.moves.length ? this._finish(true) : null;
  }

  // ---------------------------------------------------------------- what the hub says

  _handle(line) {
    const word = line.trim();
    const mode = this._mode;
    if (mode === "jog" && (word === "JOG READY" || word.startsWith("AT "))) {
      this._jogLine(word);
    } else if (mode === "debug" && word === "DEBUG READY") {
      this._debugReady();
    } else if (mode === "debug" && word.startsWith("AT ")) {
      this._jogLine(word);
    } else if (mode === "debug" && word.startsWith("ERR")) {
      if (this._dbg) this._dbg.err = word.slice(3).trim() || "something went wrong";
    } else if (word.startsWith("BAT ")) {
      const mv = parseInt(word.split(/\s+/)[1], 10);
      if (Number.isFinite(mv)) this.state.battery = battery(mv);
      this._changed();
    } else if (word.startsWith("PROGRAM")) {
      // a pretend hub saying what it was sent
    } else if ((mode === "jog" || mode === "debug") && word.startsWith("No motor plugged into port")) {
      this._jog.noMotor = true; // the next AT is for a motor that isn't there
    } else if ((mode === "jog" || mode === "debug") && word === "CALIBRATING") {
      this.state.phase = "calibrating";
      this._say("HANDS OFF", "The gyro is getting ready. Hands off until the light is green.");
    } else if (mode === "jog" && word === "DONE") {
      // the jog program ending: running = false says the rest
    } else if (mode === "jogged" && word === "DONE") {
      this.state.phase = "ready";
      this._changed();
    } else if (mode === "debug" && word === "DONE") {
      // the debug program ending: running = false says the rest
    } else if (word.startsWith("AT ") || word === "JOG READY") {
      // a late reply from a jog that has already ended: nothing to do
    } else if (line.includes("program was stopped")) {
      // _setRunning() says what stopped
    } else if (word) {
      this._error(line); // tracebacks and anything unexpected, shown as they are
    }
  }

  _runLetter() {
    const a = this._attempts[this._runIndex ?? this.state.selected];
    return a ? a.letter : "";
  }

  // The gears on the attachment motors right now: what the jog picked, or in a debug
  // run what the code has put on so far.
  _gearsNow() {
    return this._mode === "debug" && this._dbg ? this._dbg.gears : this.state.attach;
  }

  // ---------------------------------------------------------------- the jog

  _syncJog() {
    this.state.jog.busy = Boolean(this._jog.busy);
    this.state.jog.waiting = this._jog.queue.length;
    this._changed();
  }

  _jogging() {
    return this._mode === "jog" && this._connected();
  }

  // The arrow keys also work at a pause in a debug run (and after its last line).
  _pausedRun() {
    return this._mode === "debug" && this._connected() && this.state.phase === "paused" && Boolean(this.state.debug);
  }

  // Moves only go once the green light is on and the hub program listens.
  _canDrive() {
    if (this._jogging() && this.state.phase === "jog") return true;
    if (this._pausedRun()) {
      this._startJogging();
      return true;
    }
    if (this._jogging()) this._say(null, "Wait for the green light, then drive.");
    else if (this._mode === "debug" && this.state.debug) this._say(null, "The arrow keys work when the run is paused: press Space to pause after this line.");
    else this._say(null, "Press n to start a new attempt, then drive.");
    return false;
  }

  _jogCallout() {
    return this.state.keys === "motor" ? "MOTOR" : "JOG";
  }

  _jogStatus() {
    return `Attempt ${this.nextLetter()}: drive with the arrows${this.config.arcs ? ", mark the spots it must hit" : ""}, then press Enter when it's there.`;
  }

  // The hub finished a move: note where it is, then send the next waiting one.
  _jogLine(word) {
    const jog = this.state.jog;
    if (word === "JOG READY") {
      this.state.phase = "jog";
      this._say(this._jogCallout(), this._jogStatus());
      return;
    }
    const at = word.split(/\s+/);
    const d = parseFloat(at[1]);
    const h = parseFloat(at[2]);
    const kind = this._jog.busy;
    const sent = this._jog.sent;
    this._jog.busy = null;
    const pose = jog.pose;
    let moved = 0;
    if (kind === "F" || kind === "U") {
      // U = an undo: the robot really moved, but it isn't part of the path
      moved = d - this._jog.d;
      pose[0] += moved * Math.cos(radians(h));
      pose[1] += moved * Math.sin(radians(h));
    }
    if (kind === "F") {
      jog.moves.push(["F", moved, pose.slice()]);
      jog.trail.push([pose[0], pose[1]]);
    } else if (kind === "T") {
      jog.moves.push(["T", h, pose[2]]);
    } else if (kind === "A") {
      const port = sent[1];
      const gears = this._gearsNow();
      if (this._jog.noMotor) {
        this._say(null, `Nothing turned: there's no motor plugged into the ${SIDE[port]} attachment port.`);
      } else {
        // the degrees asked for, so the code gets clean numbers
        jog.moves.push(["M", port, sent[3], pose.slice(), sent[2], clone(gears)]);
        this._say(null, `Motor ${this._portName(port)} turned ${sent[3]}°${gears[port] ? " at the arm" : ""}: that's in the code now (u takes it back).`);
      }
    }
    const noMotor = this._jog.noMotor;
    this._jog.noMotor = false;
    this._jog.d = d;
    pose[2] = h;
    if (this._mode === "debug") {
      if (kind === "L") this._lineDone(noMotor);
      else if (kind === "S" && this._dbg && this._dbg.lineWaiting) this._sendLine();
      else if (["F", "T", "A", "U"].includes(kind)) this._writeJogged();
      if (kind !== "L" && this._dbg && this._dbg.err) {
        // an arrow-key move the hub couldn't do: say so now, not on the next code line
        this._say(null, `The hub couldn't do that: ${this._dbg.err}.`);
        this._dbg.err = null;
      }
    }
    this._jogNext();
    this._syncJog();
  }

  // Send the next waiting move (or undo) once the robot is free.
  _jogNext() {
    if (this._jog.queue.length && !this._jog.busy) {
      const cmd = this._jog.queue.shift();
      this._syncJog();
      if (cmd[0] === "UNDO") this.undo();
      else this._send(cmd);
    }
  }

  async _send(cmd, kind = null) {
    if (this._jog.busy) {
      // Holding a key repeats it: keep at most one of each move waiting, so the robot
      // stops soon after you let go instead of working through a backlog. Gear changes
      // always wait their turn.
      if (!["F", "T", "A"].includes(cmd[0]) || !this._jog.queue.some((q) => sameCmd(q, cmd))) this._jog.queue.push(cmd);
      this._syncJog();
      return;
    }
    this._jog.busy = kind || cmd[0];
    this._jog.sent = cmd;
    this._syncJog();
    await this._write(cmd.join(" "));
  }

  _portName(port) {
    const m = this.config.attachments?.[SIDE[port]];
    return m ? m.port : port;
  }

  // Start a new attempt: send the jog program. If a jog is running, what it drove is
  // kept as a stopped-early attempt.
  async newAttempt() {
    if (!this._connected()) {
      this._say(null, "Connect to the hub first.");
      return false;
    }
    if (this.state.debug) this._dbgEnding = "quiet";
    return this._start(jogProgram(this.config, this.state.attach), "jog", () => {
      const jog = this.state.jog;
      jog.moves = [];
      jog.pose = [0, 0, 0];
      jog.trail = [[0, 0]];
      this._jog = { d: 0, busy: null, sent: null, queue: [], noMotor: false };
      this._syncJog();
      return `Sending the jog program for attempt ${this.nextLetter()}... then hands off until the light is green.`;
    });
  }

  // An arrow: drive keys drive, motor keys turn (up/down) or pick (left/right) a motor.
  async move(direction) {
    if (!this._canDrive()) return;
    if (this.state.keys === "motor") {
      if (direction === "forward" || direction === "back") return this.nudge(direction === "forward" ? 1 : -1);
      if (direction === "left" || direction === "right") return this.pickMotor(direction === "left" ? "D" : "C");
      return;
    }
    const [mm, deg] = STEPS[this.state.stepIndex];
    const cmd = { forward: ["F", mm], back: ["F", -mm], left: ["T", -deg], right: ["T", deg] }[direction];
    if (cmd) await this._send(cmd);
  }

  setStep(index) {
    const options = this.state.keys === "motor" ? MOTOR_STEPS : STEPS;
    const i = Math.max(0, Math.min(options.length - 1, Math.trunc(index)));
    if (this.state.keys === "motor") this.state.motorStepIndex = i;
    else this.state.stepIndex = i;
    this._changed();
  }

  stepBy(delta) {
    this.setStep((this.state.keys === "motor" ? this.state.motorStepIndex : this.state.stepIndex) + Math.sign(delta));
  }

  setKeys(keys) {
    if (keys !== "drive" && keys !== "motor") return;
    this.state.keys = keys;
    const callout = this.state.phase === "jog" ? this._jogCallout() : null;
    this._say(
      callout,
      keys === "motor"
        ? "Motor keys: left and right pick a motor, up and down turn it one step."
        : "Drive keys: the arrows drive the robot again.",
    );
  }

  toggleKeys() {
    this.setKeys(this.state.keys === "drive" ? "motor" : "drive");
  }

  pickMotor(port) {
    if (port !== "C" && port !== "D") return;
    this.state.motor = port;
    const side = SIDE[port];
    this._say(
      null,
      this.config.attachments?.[side]
        ? `Motor ${this._portName(port)} (${side} attachment) picked: up and down turn it.`
        : `This robot has no ${side} attachment motor: add one in the setup to use it.`,
    );
  }

  // Turn the picked attachment motor one step: +1 = "up", -1 = "down".
  async nudge(sign) {
    if (!this._canDrive()) return;
    const port = this.state.motor;
    if (!this.config.attachments?.[SIDE[port]]) {
      this._say(null, `This robot has no ${SIDE[port]} attachment motor: add one in the setup to use it.`);
      return;
    }
    const step = MOTOR_STEPS[this.state.motorStepIndex];
    await this._send(["A", port, MOTOR_SPEED, sign < 0 ? -step : step]);
  }

  // Changing gears makes the motor again on the hub: never while the robot is still
  // doing something (that move would be saved with the new gears).
  _gearsBlocked() {
    if (this._jog.busy || this._jog.queue.length) {
      this._say(null, "Wait for the robot to finish that move, then change the gears.");
      return true;
    }
    return false;
  }

  // Say which attachment (or null = none) is on a motor. During a jog the hub puts its
  // gears on at once (G C 12,28/12,20); otherwise they go on with the next jog.
  putOn(port, attachment) {
    if (port !== "C" && port !== "D") return false;
    if (!this.config.attachments?.[SIDE[port]]) {
      this._say(null, `This robot has no ${SIDE[port]} attachment motor: add one in the setup first.`);
      return false;
    }
    // During a jog the program already has its gears: change them on the hub, once it listens.
    const jogging = this._jogging();
    if (jogging && (this.state.phase !== "jog" || !this._running)) {
      this._say(null, "Wait for the green light, then change the gears.");
      return false;
    }
    if (jogging && this._gearsBlocked()) return false;
    this.state.attach = { ...this.state.attach, [port]: attachment ? clone(attachment) : null };
    if (jogging) {
      // Busy right now, so a key pressed straight after waits for the new gears instead
      // of slipping in ahead of them with the old ones.
      const wire = attachment ? trains(attachment.gears).map((t) => t.join(",")).join("/") : "-";
      this._jog.busy = "G";
      this._jog.sent = ["G", port, wire];
      this._syncJog();
      this._write(`G ${port} ${wire}`);
    }
    const name = this._portName(port);
    this._say(
      null,
      attachment
        ? `Motor ${name} has ${attachment.name} on: ${String(Math.round(ratio(attachment) * 10) / 10)} motor turns per arm turn, so steps are at the arm now.`
        : `Motor ${name} has no gears: steps are motor degrees.`,
    );
    return true;
  }

  // Save a new attachment (a name and its gears) and put it on the picked motor.
  // gears: [12, 36], [[12, 28], [12, 20]], or that typed as text.
  addAttachment(name, gears) {
    const label = String(name ?? "").trim();
    if (!label) {
      this._say(null, 'Give the attachment a name, like "lift arm". Nothing saved.');
      return false;
    }
    let value = gears;
    if (typeof gears === "string") {
      try {
        value = JSON.parse(gears);
      } catch {
        value = null;
      }
    }
    if (!gearsOk(value)) {
      const typed = typeof gears === "string" ? gears : JSON.stringify(gears);
      this._say(null, `"${typed}" isn't gears: type a list like [12, 36] or [[12, 28], [12, 20]]. Nothing saved.`);
      return false;
    }
    const attachment = { name: label, gears: clone(value) };
    // same name = fixing it
    const saved = (this.config.savedAttachments || []).filter((a) => a.name !== label);
    this.config = { ...this.config, savedAttachments: [...saved, attachment] };
    this._emit("config", this.config);
    const port = this.state.motor;
    if (this._jogging() && this._running && (this._jog.busy || this._jog.queue.length)) {
      this._say(null, `${label} is saved: put it on once the robot has stopped moving.`);
      return true;
    }
    if (!this.putOn(port, attachment)) this.state.message += ` (${label} is saved.)`;
    this._changed();
    return true;
  }

  // A must-hit spot where the robot is now (arc code only).
  mark(name = "") {
    if (!this.config.arcs) {
      this._say(null, "Must-hit spots are for arc code: turn arcs on in the setup to mark them.");
      return false;
    }
    if (!this._jogging()) {
      this._say(null, "Start an attempt, then mark spots as you drive.");
      return false;
    }
    const jog = this.state.jog;
    const label = String(name ?? "").replace(/[\r\n]+/g, " ").trim();
    jog.moves.push(["P", jog.pose.slice(), label]);
    const number = jog.moves.filter((m) => m[0] === "P").length;
    this._say(null, `Marked must-hit spot ${number}${label ? ": " + label : ""}.`);
    return true;
  }

  // A note for the code about where the robot is now.
  note(text) {
    const paused = this._pausedRun();
    if (!this._jogging() && !paused) {
      this._say(null, "Start an attempt, then add notes as you drive.");
      return false;
    }
    const clean = String(text ?? "").replace(/[\r\n]+/g, " ").trim();
    if (!clean) {
      this._say(null, "No note added.");
      return false;
    }
    if (paused) this._startJogging(false);
    this.state.jog.moves.push(["#", clean]);
    if (paused) this._writeJogged();
    this._say(null, `Note added: # ${clean}`);
    return true;
  }

  // Take back the newest move, motor move, mark or note: the robot drives it backwards
  // (turns back to the heading it had, or runs the motor back), and it comes out of the
  // code. Like the arrows, only one press waits while the robot is moving.
  async undo() {
    const paused = this._pausedRun();
    if (!(this._jogging() && this.state.phase === "jog") && !paused) return;
    const jog = this.state.jog;
    if (paused && !this._jog.busy && !(this._dbg.jogging && jog.moves.length)) {
      this._say(null, "Nothing to undo here: u takes back the moves the arrow keys made at this pause.");
      this._jogNext();
      return;
    }
    if (this._jog.busy) {
      if (!this._jog.queue.some((q) => q[0] === "UNDO")) this._jog.queue.push(["UNDO"]);
      this._syncJog();
      return;
    }
    if (!jog.moves.length) {
      this._say(null, `Nothing left to undo: this is where attempt ${this.nextLetter()} started.`);
      this._jogNext();
      return;
    }
    const entry = jog.moves.pop();
    if (entry[0] === "F") {
      jog.trail.pop();
      this._say(null, `Undo: ${entry[1] > 0 ? "backing up" : "driving forward"} ${Math.abs(pyRound(entry[1]))} mm.`);
      return this._send(["F", round1(-entry[1])], "U");
    }
    if (entry[0] === "T") {
      this._say(null, `Undo: turning back to ${entry[2].toFixed(1)}°.`);
      return this._send(["T", round1(entry[2] - jog.pose[2])], "U");
    }
    if (entry[0] === "M") {
      // If the gears on that motor changed since, the same turn is a different number now.
      const port = entry[1];
      const back = (-entry[2] * ratio(entry[5][port])) / ratio(this._gearsNow()[port]);
      this._say(null, `Undo: turning motor ${this._portName(port)} back ${-pyRound(back)}°.`);
      return this._send(["A", port, entry[4], pyRound(back)], "U");
    }
    if (entry[0] === "P") {
      this._say(null, `Undid must-hit spot ${jog.moves.filter((m) => m[0] === "P").length + 1}.`);
    } else {
      this._say(null, `Undid the note "${entry[1]}".`);
    }
    if (paused) this._writeJogged();
    this._jogNext(); // nothing was sent, so nothing will answer: hand on to whatever is waiting
  }

  // Resolves once the robot has done every move it was sent (or after ms).
  _whenIdle(ms) {
    const mode = this._mode;
    return new Promise((resolve) => {
      const started = Date.now();
      const check = () => {
        if (!(this._jog.busy || this._jog.queue.length) || Date.now() - started > ms || this._mode !== mode) resolve();
        else setTimeout(check, 20);
      };
      check();
    });
  }

  // Done: keep this drive as an attempt and end the jog program.
  async done() {
    if (!this._jogging() || !this._running) {
      this._say(null, "Nothing to finish: press n to start a new attempt.");
      return;
    }
    await this._whenIdle(5000); // let the last move land first, so it's in the code
    if (this._mode !== "jog") return; // it stopped meanwhile, and that kept the moves
    this._mode = "jogged";
    const jog = this.state.jog;
    if (!jog.moves.length) {
      this._say("READY", "Nothing was driven, so no attempt was saved. Press n to try again.");
    } else {
      const attempt = this._finish(false);
      const spots = attempt.moves.filter((m) => m[0] === "P").length;
      this._say(
        "READY",
        `Attempt ${attempt.letter} saved${this.config.arcs ? ` with ${spots} must-hit spot${spots === 1 ? "" : "s"}` : ""}. Put the robot on the launch spot, then press Enter to run it or Space to step through it.`,
      );
    }
    await this._write("Q");
  }

  // ---------------------------------------------------------------- the debugger

  // The debug program on the hub does one command at a time and never holds the code
  // (see programs.js), so everything here is about which line to send next.
  //
  // this._dbg, while state.debug is set:
  //   until      "end" | "step": run on to a breakpoint or the end, or pause after one line
  //   speed      "run" | "jog": the speeds the hub has now (code lines and arrow keys differ)
  //   gears      { C, D }: the gears the code has put on so far
  //   stmt       the line that is moving
  //   lineWaiting  the line goes out as soon as the speed change before it has landed
  //   err        what the hub said went wrong with this line
  //   jogging    null, or the arrow-key moves being written into the code at this pause:
  //              { at, base, breaks, gears } = the code as it was when they started

  // Run: from the top if no code is loaded on the hub, else on from the pause, to the
  // next breakpoint or the end.
  go(kind) {
    return this._runCode("end", kind);
  }

  // One line, then pause. While a run is going it means "pause after this line".
  step(kind) {
    return this._runCode("step", kind);
  }

  async _runCode(until, kind) {
    if (!this._connected()) {
      this._say(null, "Connect to the hub first.");
      return false;
    }
    if (this._mode === "jog" && this._running) {
      this._say(null, "Finish this drive first (Enter), then run its code.");
      return false;
    }
    const dbg = this.state.debug;
    if (dbg && dbg.status === "paused") return this._resume(until);
    if (dbg && (dbg.status === "running" || dbg.status === "starting")) {
      this._dbg.until = until;
      if (until === "step") this._say(null, "It will pause after this line.");
      return true;
    }
    return this._debugStart(until, this._kind(kind)); // nothing loaded, or it finished: from the top
  }

  async _debugStart(until, kind) {
    const index = this.state.selected;
    const attempt = this._attempts[index];
    if (!attempt) {
      this._say(null, "Drive an attempt first, then run its code.");
      return false;
    }
    const lines = this.codeFor(index, kind, INTERNAL_NAMES);
    if (!lines.some(isCode)) {
      this._say(null, `Attempt ${attempt.letter} has no code to run.`);
      return false;
    }
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseLine(lines[i], INTERNAL_NAMES);
      if (!parsed.ok) {
        this._say(null, `Line ${i + 1} needs fixing before this can run: ${parsed.error}`);
        return false;
      }
    }
    this.state.lastKind = kind;
    if (this.state.debug) this._dbgEnding = "quiet"; // the old run ending isn't news
    const ok = await this._start(debugProgram(this.config), "debug", () => {
      this._runIndex = index;
      this.state.debug = { index, kind, status: "starting", cursor: 0, current: null, jogged: 0 };
      this._dbg = { until, speed: "run", gears: { C: null, D: null }, stmt: null, lineWaiting: false, err: null, jogging: null, count: attempt.runs[kind] + 1 };
      this._jog = { d: 0, busy: null, sent: null, queue: [], noMotor: false };
      const jog = this.state.jog;
      jog.moves = [];
      jog.pose = [0, 0, 0];
      jog.trail = [[0, 0]];
      this._syncJog();
      return `Sending attempt ${attempt.letter}'s code... then hands off until the light is green.`;
    });
    if (ok) {
      attempt.runs[kind] += 1;
      this._saveAttempts();
    } else {
      this.state.debug = null;
      this._dbg = null;
    }
    this._changed();
    return ok;
  }

  // The green light is on and the hub listens.
  _debugReady() {
    if (this.state.debug) this._debugNext(this._dbg.until === "step");
  }

  // Send the next line, or pause, or finish. skipBreak = this line was asked for (a Step,
  // or Run from the line it is paused at), so it runs even with a breakpoint on it.
  _debugNext(skipBreak) {
    const dbg = this.state.debug;
    const lines = this.codeFor(dbg.index, dbg.kind, INTERNAL_NAMES);
    while (dbg.cursor < lines.length && !isCode(lines[dbg.cursor])) dbg.cursor += 1; // notes don't run
    if (dbg.cursor >= lines.length) return this._finished(lines.length);
    if (!skipBreak && (this._dbg.until === "step" || this.breaks(dbg.kind).includes(dbg.cursor))) return this._pause();
    const parsed = parseLine(lines[dbg.cursor], INTERNAL_NAMES);
    if (!parsed.ok) return this._pause(`Line ${dbg.cursor + 1} needs fixing: ${parsed.error}`);
    dbg.status = "running";
    dbg.current = dbg.cursor;
    dbg.jogged = 0;
    this.state.phase = "driving";
    this._dbg.stmt = parsed.stmt;
    this._say("DRIVING", `Attempt ${this._runLetter()}, run ${this._dbg.count}: line ${dbg.cursor + 1} of ${lines.length}.`);
    if (this._dbg.speed !== "run") {
      // The arrow keys drove at jog speed: back to test-run speed first.
      this._dbg.speed = "run";
      this._dbg.lineWaiting = true;
      this._send(["S", RUN_SPEED.mm, RUN_SPEED.deg]);
    } else {
      this._sendLine();
    }
  }

  _sendLine() {
    this._dbg.lineWaiting = false;
    this._send(wireCommand(this._dbg.stmt), "L");
  }

  // An attachment for gears the code put on: the saved one with those gears, if any.
  _attachment(gears) {
    if (!gears) return null;
    const saved = (this.config.savedAttachments || []).find((a) => sameList(a.gears, gears));
    return { name: saved ? saved.name : "gears", gears: clone(gears) };
  }

  // The hub finished the line it was sent.
  _lineDone(noMotor) {
    const dbg = this.state.debug;
    if (!dbg || !this._dbg) return;
    const stmt = this._dbg.stmt;
    const number = dbg.cursor + 1;
    if (stmt && stmt.op === "gears") this._dbg.gears = { C: this._attachment(stmt.right), D: this._attachment(stmt.left) };
    dbg.current = null;
    const err = this._dbg.err;
    this._dbg.err = null;
    // A line that failed stays the next line, so fixing it and pressing Enter tries it again.
    if (!err && !(noMotor && stmt && stmt.op === "motor")) dbg.cursor += 1;
    if (err) {
      const old = stmt && stmt.op === "turn" && stmt.absolute && /keyword|argument|absolute/i.test(err);
      return this._pause(
        old
          ? `Line ${number} didn't run: this hub's Pybricks is too old for turn(..., absolute=True). Update it to 4.0 or newer at code.pybricks.com.`
          : `The hub couldn't do line ${number}: ${err}. Change the line or delete it, then press Enter to carry on.`,
      );
    }
    if (noMotor && stmt && stmt.op === "motor") {
      return this._pause(`Line ${number} turned nothing: there's no motor plugged into the ${SIDE[stmt.port]} attachment port. Plug it in, or delete the line, then press Enter.`);
    }
    this._debugNext(false);
  }

  _pause(message) {
    const dbg = this.state.debug;
    dbg.status = "paused";
    dbg.current = null;
    dbg.jogged = 0;
    this._dbg.jogging = null;
    this.state.jog.moves = [];
    this.state.phase = "paused";
    this._say(
      "PAUSED",
      message || `Paused before line ${dbg.cursor + 1}. The arrow keys nudge the robot and write it into the code. Enter runs on, Space does one line.`,
    );
    this._jogSpeed();
  }

  // Past the last line. The program stays on the hub, so the arrow keys can add more
  // moves to the end; the wheels are let go so the robot can be picked up.
  _finished(length) {
    const dbg = this.state.debug;
    dbg.status = "finished";
    dbg.current = null;
    dbg.cursor = length;
    dbg.jogged = 0;
    this._dbg.jogging = null;
    this.state.jog.moves = [];
    this.state.phase = "paused";
    this._say(
      "DONE",
      `Attempt ${this._runLetter()} run ${this._dbg.count} done. The arrow keys add more moves at the end. To run it again, put the robot on the launch spot and press Enter.`,
    );
    this._send(["X"]);
    this._jogSpeed();
  }

  // Run or Step from a pause.
  async _resume(until) {
    await this._whenIdle(5000); // let the last arrow-key move land first, so it's in the code
    const dbg = this.state.debug;
    if (!dbg || dbg.status !== "paused" || this._mode !== "debug") return false;
    this._settleJogged();
    this._dbg.until = until;
    this._debugNext(true);
    return true;
  }

  // The arrow keys at a pause: from here on, what they drive is written into the code
  // at the cursor. The robot is where the code so far put it, facing where the gyro says.
  _startJogging(withSpeed = true) {
    const dbg = this.state.debug;
    if (!this._dbg.jogging) {
      const lines = this._ownLines(dbg.kind);
      const ends = simulate(lines.slice(0, dbg.cursor), INTERNAL_NAMES).lineEnds;
      const end = ends.length ? ends[ends.length - 1] : [0, 0, 0];
      const jog = this.state.jog;
      jog.moves = [];
      jog.pose = [end[0], end[1], jog.pose[2]];
      jog.trail = [[end[0], end[1]]];
      this._dbg.jogging = { at: dbg.cursor, base: lines.slice(), breaks: this.breaks(dbg.kind), gears: clone(this._dbg.gears) };
    }
    if (withSpeed) this._jogSpeed();
  }

  // The arrow keys drive at jog speed. It is set as soon as a run pauses, so the
  // first press isn't kept waiting behind it.
  _jogSpeed() {
    if (this._dbg.speed === "jog") return;
    this._dbg.speed = "jog";
    this._send(["S", JOG_SPEED.mm, JOG_SPEED.deg]);
  }

  // Write the arrow-key moves made at this pause into the code, at the cursor, as
  // step code. A first line that is the same kind of move as the line before it adds
  // onto that line: straight(200) and two 10 mm presses make straight(220).
  _writeJogged() {
    const dbg = this.state.debug;
    const jogging = this._dbg && this._dbg.jogging;
    if (!dbg || !jogging) return;
    const attempt = this._attempts[dbg.index];
    const head = jogging.base.slice(0, jogging.at);
    const tail = jogging.base.slice(jogging.at);
    const added = stepsCode(this.state.jog.moves, INTERNAL_NAMES, jogging.gears);
    let breaks = jogging.breaks.filter((b) => b < jogging.at);
    let changed = 0;
    if (head.length && added.length) {
      const merged = mergeLines(head[head.length - 1], added[0]);
      if (merged !== undefined) {
        added.shift();
        if (merged === "") {
          head.pop(); // it drove that line back again: the line is gone
          breaks = breaks.filter((b) => b !== head.length);
        } else {
          head[head.length - 1] = merged;
          changed = 1;
        }
      }
    }
    const lines = [...head, ...added, ...tail];
    const cursor = lines.length - tail.length;
    attempt.code[dbg.kind] = lines;
    this._setBreaks(dbg.kind, [...breaks, ...jogging.breaks.filter((b) => b >= jogging.at).map((b) => b + cursor - jogging.at)]);
    dbg.cursor = cursor;
    dbg.jogged = added.length + changed;
    this._codeChanged();
  }

  // The moves jogged in at this pause are plain code from now on (u can't reach them).
  _settleJogged() {
    if (this._mode !== "debug" || !this._dbg) return;
    this._dbg.jogging = null;
    this.state.jog.moves = [];
    if (this.state.debug) this.state.debug.jogged = 0;
  }

  // End the debug program. why = "restart" (Back to start) or "quiet" (something else
  // is taking over and will say so).
  _quitDebug(why) {
    if (!this.state.debug) return;
    if (this._connected() && (this._hub.running || this._running) && this._mode === "debug") {
      this._dbgEnding = why;
      this._hub.stop().catch((e) => this._hubFailed(e));
      return;
    }
    this.state.debug = null;
    this._dbg = null;
    if (this._mode === "debug") this._mode = "idle";
    if (this._connected()) this.state.phase = "ready";
    if (why === "restart") this._say("READY", "Back at the start. Put the robot on the launch spot, then press Enter to run or Space to step.");
    this._changed();
  }

  // Back to the start: the program on the hub ends (the wheels go loose, so the robot
  // is easy to carry back), and the next Run or Step begins at the top.
  async restart() {
    if (!this.state.debug) {
      this._say(null, "Already at the start: Enter runs the code, Space does one line.");
      return;
    }
    this._quitDebug("restart");
  }

  async stop() {
    if (!this._connected()) return;
    if (!this._hub.running && !this._running) {
      this._say(null, "Nothing is running.");
      return;
    }
    this._say(null, "Stopping...");
    try {
      await this._hub.stop();
    } catch (e) {
      this._hubFailed(e);
    }
  }
}
