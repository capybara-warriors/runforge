// The app without a screen: the connection, the one program, and the debugger that runs
// it a line at a time and lets the arrow keys drive in between. The screen calls its
// methods and redraws on "change".
//
// There is one hub program (see "runforge:debug" in programs.js). It does one command at
// a time and never holds the code, so a code line and an arrow key are the same thing to
// the hub. Whenever it is running and nothing is moving, the arrow keys drive, and what
// they drive is written into the code where the robot is.
//
// Everything the hub does arrives through the Hub interface in web/DESIGN.md, so the
// pretend hub and a real one are the same to this file.

import { INTERNAL_NAMES, arcCode, gearsOk, mergeMotors, namesFromConfig, ratio, simulate, stepsCode, trains } from "./codegen.js";
import { defaults, loadProgram, saveProgram } from "./config.js";
import { displayLine, isCodeLine, lineNumbers, mergeLines, movesFromLines, parseLine, setLineNumber, wireCommand } from "./lines.js";
import { pyRound } from "./path_math.js";
import { DONE_TOLERANCE, JOG_SPEED, LANDING_MARGIN, RUN_SPEED, debugProgram } from "./programs.js";
import { loadSong, pickSong, saveSong } from "./songs.js";

export { DONE_TOLERANCE, JOG_SPEED, LANDING_MARGIN, RUN_SPEED };

// Arrow-key move sizes: (mm, degrees) for one press; 25 mm · 10° to begin with. Nothing
// smaller than 10 mm · 5°: on a real robot a 1° turn is about 1 mm at the wheel, inside
// the gear lash, and a move that small may land inside the drive base's tolerance
// without moving at all.
export const STEPS = Object.freeze([[10, 5], [25, 10], [50, 15], [100, 30]].map((s) => Object.freeze(s)));

// What the drive screen is doing, for the buttons and the keys (session.stage()):
//   offline    no hub
//   sending    the hub program is being sent, or the gyro is getting ready (hands off)
//   running    a code line is moving the robot
//   ending     Finish or Stop was pressed: the hub program is ending
//   released   no program on the hub: the wheels are loose, the robot goes back on the
//              launch spot by hand, and nothing moves until Run or Step
//   start      live on the launch spot, nothing driven yet
//   paused     live part-way through the code (Step or a breakpoint)
//   plotting   live at the end of the code: the arrow keys write it
// One rule for Enter: live and away from the launch spot (paused or plotting) Enter
// never starts a run from the top; released (or live on the launch spot) it runs.
// The motor keys' move sizes, in degrees (at the ARM when the motor has an attachment's
// gears); 15° to begin with. Nothing smaller than 5°: like a 1° turn of the robot, a 1°
// turn of a motor is inside the gear lash.
export const MOTOR_STEPS = Object.freeze([5, 15, 45, 90]);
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

const NO_GEARS = () => ({ C: null, D: null });
const gearsOf = (attach) => [attach.D ? attach.D.gears : null, attach.C ? attach.C.gears : null]; // left, right
const gearsWire = (gears) => (gears ? trains(gears).map((t) => t.join(",")).join("/") : "-");
// A speed change, new gears or letting go of the wheels moves nothing: only real moves count.
const moves = (word) => Boolean(word) && !["S", "X", "G", "GG", "N"].includes(word);

// "# spot 1", "# spot 2: bridge": numbered down the whole program, whatever order they were marked in.
function numberSpots(lines) {
  let n = 0;
  return lines.map((line) => line.replace(/^# spot \d+/, () => `# spot ${++n}`));
}

// What to do once the robot has let go (after Finish, Stop or switching Run as).
const CARRY_BACK = "Carry the robot back to the launch spot. Then press Enter to run it, or Space to go one line at a time.";

export class Session {
  constructor({ config, storage = null } = {}) {
    this.config = config || defaults();
    this.storage = storage;
    this._listeners = { change: new Set(), config: new Set() };
    this._hub = null;
    this._unsubscribe = [];
    this._mode = "idle"; // "debug" while the hub program is ours (sent, or being sent)
    this._running = false; // the hub says a program is running
    this._userLeft = false; // disconnect() was asked for: the drop that follows isn't a loss
    this._changeQueued = false;
    this._program = loadProgram(storage); // { lines, breaks: { steps, arc } }
    this._loading = false; // the hub program is being sent
    this._cancel = null; // Stop / Finish / Start over pressed while it was being sent
    this._runWaiting = null; // a Run pressed while the program was ending: it starts once it has
    this._dbg = null; // the debugger's own notes while state.debug is set (see "the debugger")
    this._dbgEnding = null; // why the hub program is being ended: "finish", "stop", "startover", "quiet" or null
    this.state = {
      phase: "disconnected",
      callout: "CONNECT",
      message: "Turn the hub on (blinking blue), then press Connect.",
      hubName: "",
      isFake: false,
      battery: null,
      uploadProgress: 0,
      keys: "drive",
      stepIndex: 1, // 25 mm · 10°
      motorStepIndex: 1, // 15°
      motor: "C",
      attach: NO_GEARS(), // the gears on the attachment motors right now
      jog: { moves: [], pose: [0, 0, 0], trail: [[0, 0]], busy: false, waiting: 0 },
      kind: this._program.kind === "arc" ? "arc" : "steps", // (arcs off in the setup = steps, whatever this says)
      // The song a run starts with: choice = "random" | "off" | a name, inCode = put it
      // in the copied code, name = the one built into the hub program right now.
      song: { ...loadSong(storage), name: null },
      debug: null, // see "The session" in web/DESIGN.md
      errors: [],
    };
    this._jog = { d: 0, busy: null, sent: null, queue: [], noMotor: false, stalled: false, holding: false };
    this._tol = { ...DONE_TOLERANCE }; // the drive base's own "done" tolerance, from the hub's TOL line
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

  // ---------------------------------------------------------------- the program

  _save() {
    if (!this.storage) return;
    try {
      saveProgram(this.storage, this._program);
    } catch (e) {
      this._error(`Couldn't save the code in this browser: ${e.message}`);
    }
  }

  // Which way to run is kept with the program, so a reload comes back to the same view.
  _saveKind() {
    this._program.kind = this.state.kind;
    this._save();
  }

  // The kind of code on screen: the one that runs.
  _kind() {
    return this.state.kind === "arc" && this.config.arcs ? "arc" : "steps";
  }

  // The lines as shown. The step code is the program; the arcs are made from it.
  code(kind = this._kind(), names = namesFromConfig(this.config)) {
    const lines = this._program.lines;
    if (kind !== "arc") return lines.map((line) => displayLine(line, names));
    if (!this.config.arcs || !lines.length) return [];
    const { moves: path, end } = movesFromLines(lines);
    return arcCode(mergeMotors(path), end, names);
  }

  // Switch between the step code and the arcs ("Run as"). The two don't share line
  // numbers, and the choice is "how do I run this now?", so it is made only with the
  // robot let go (released), on the launch spot before anything ran (start), or with no
  // hub. Live and away from the launch spot it is refused: Finish first. Driving always
  // writes the Steps (an arrow key in the arcs view goes back to them: _backToSteps()).
  setKind(kind) {
    const k = kind === "arc" && this.config.arcs ? "arc" : "steps";
    if (k === this._kind()) return true;
    const dbg = this.state.debug;
    const stage = this.stage();
    if (stage === "sending" || stage === "running" || moves(this._jog.busy) || this._jog.queue.some((q) => moves(q[0]))) {
      this._say(null, "Wait until the robot stops, then switch.");
      return false;
    }
    if (!Session.CAN_SWITCH.includes(stage)) {
      this._say(null, stage === "ending" ? "Wait a moment: the robot is letting go." : "Press Finish first: Run as is picked with the robot let go.");
      return false;
    }
    this._settleJogged();
    this.state.kind = k;
    this._saveKind();
    if (dbg) dbg.kind = k;
    this._sayWhere();
    this._changed();
    return true;
  }

  breaks(kind = this._kind()) {
    return (this._program.breaks[kind] || []).slice();
  }

  _setBreaks(kind, list) {
    this._program.breaks[kind] = [...new Set(list)].sort((a, b) => a - b);
  }

  // A breakpoint pauses the run before its line. On a note or an empty line it lands
  // on the next line that does something.
  toggleBreak(i, kind = this._kind()) {
    const lines = this.code(kind, INTERNAL_NAMES);
    let at = Math.trunc(i);
    while (at >= 0 && at < lines.length && !isCode(lines[at])) at++;
    if (!(at >= 0 && at < lines.length)) return false;
    this._settleJogged(); // the line numbers are fixed from here: u can't move them any more
    const now = this.breaks(kind);
    this._setBreaks(kind, now.includes(at) ? now.filter((b) => b !== at) : [...now, at]);
    this._save();
    this._changed();
    return true;
  }

  // Why the code can't be changed right now, or null if it can.
  _codeLocked() {
    if (this._kind() === "arc") return "The arcs are made from the step code: to change them, change the Steps (Run as Steps, with the robot let go).";
    const dbg = this.state.debug;
    if (this._loading || (dbg && dbg.status !== "paused" && dbg.status !== "finished") || moves(this._jog.busy) || this._jog.queue.some((q) => moves(q[0]))) {
      return "Wait until the robot stops, then change the code.";
    }
    if (this._dbgEnding && this._dbgEnding !== "quiet") return "Wait a moment: the robot is letting go.";
    return null;
  }

  // The step code changed: the arcs made from it have new line numbers.
  _codeChanged() {
    this._program.lines = numberSpots(this._program.lines);
    this._program.breaks.arc = [];
    this._save();
    this._changed();
  }

  // The numbers in line i that can be changed: [{ start, end, value, unit }], with
  // start and end as positions in the line as shown.
  numbers(i) {
    if (this._kind() === "arc") return [];
    const names = namesFromConfig(this.config);
    const line = this._program.lines[i];
    return line === undefined ? [] : lineNumbers(displayLine(line, names), names);
  }

  // The line the robot has just done: the last code line before the cursor (null if none).
  _lastDone() {
    const dbg = this.state.debug;
    if (!dbg) return null;
    const lines = this._program.lines;
    for (let i = Math.min(dbg.cursor, lines.length) - 1; i >= 0; i--) if (isCode(lines[i])) return i;
    return null;
  }

  // May line i be changed now ("number") or deleted ("delete"), and does the robot move
  // when it is? { ok: true, moves } or { ok: false, error }. The code and the robot
  // never disagree:
  //   released (no program on the hub)   any line; nothing moves, the next run uses it
  //   live, a line that hasn't run yet   nothing moves (the robot gets there later)
  //   live, the line it has just done    a number: the robot moves by the difference;
  //                                      it can't be deleted (u takes back arrow keys)
  //   live, a line before that           no: Finish first
  canChange(i, what = "number") {
    const locked = this._codeLocked();
    if (locked) return { ok: false, error: locked };
    const lines = this._program.lines;
    if (!(Number.isInteger(i) && i >= 0 && i < lines.length)) return { ok: false, error: "That line isn't there any more." };
    const dbg = this.state.debug;
    if (!dbg || i >= dbg.cursor) return { ok: true, moves: false };
    if (!isCode(lines[i])) return { ok: true, moves: false }; // a note moves nothing
    if (what === "number" && i === this._lastDone()) return { ok: true, moves: true };
    return {
      ok: false,
      error: what === "number" ? "The robot has already driven past this line. Press Finish, then change it." : "The robot has already driven this line. Press Finish, then delete it.",
    };
  }

  // What the robot does when the line it has just done changes from one statement to
  // another: { cmd } (null = nothing moves) or { error }. The same moves an arrow key
  // makes: straight(99) -> straight(199) drives 100 mm on.
  _difference(was, now) {
    switch (now.op) {
      case "straight":
        return { cmd: now.mm !== was.mm ? ["F", now.mm - was.mm] : null };
      case "turn":
        if (now.absolute) return { cmd: now.deg !== was.deg ? ["H", now.deg] : null };
        return { cmd: now.deg !== was.deg ? ["T", now.deg - was.deg] : null };
      case "arc":
        if (now.radius !== was.radius) return { error: "The robot can't redo a curve from where it is. Press Finish, then change the radius." };
        return { cmd: now.angle !== was.angle ? ["R", now.radius, now.angle - was.angle] : null };
      case "motor":
        if (!this.config.attachments?.[SIDE[now.port]]) return { cmd: null };
        return { cmd: now.deg !== was.deg ? ["A", now.port, now.speed, now.deg - was.deg] : null };
      default:
        return { cmd: null }; // a wait, or a speed: nothing to move
    }
  }

  // Change number n of line i: { ok: true } or { ok: false, error }. On the line the
  // robot has just done, the robot moves by the difference (see canChange()).
  setNumber(i, n, value) {
    const rule = this.canChange(i, "number");
    if (!rule.ok) return rule;
    const lines = this._program.lines;
    const set = setLineNumber(lines[i], n, value);
    if (!set.ok) return set;
    let cmd = null;
    if (rule.moves) {
      const was = parseLine(lines[i], INTERNAL_NAMES);
      const now = parseLine(set.line, INTERNAL_NAMES);
      const diff = was.ok && now.ok ? this._difference(was.stmt, now.stmt) : { cmd: null };
      if (diff.error) return { ok: false, error: diff.error };
      cmd = diff.cmd;
    }
    this._settleJogged();
    lines[i] = set.line;
    this._codeChanged();
    if (cmd) {
      this._jogSpeed(); // the arrow keys' speed (sent already at a pause)
      this._send(cmd, "E");
      this._say(null, `Changed: the robot ${cmd[0] === "A" ? "turns the motor" : "moves"} by the difference, so it is where the code says.`);
    } else {
      this._sayWhere();
    }
    return { ok: true };
  }

  deleteLine(i) {
    const rule = this.canChange(i, "delete");
    if (!rule.ok) {
      this._say(null, rule.error);
      return false;
    }
    this._settleJogged();
    const lines = this._program.lines;
    lines.splice(i, 1);
    this._setBreaks("steps", this.breaks("steps").filter((b) => b !== i).map((b) => (b > i ? b - 1 : b)));
    const dbg = this.state.debug;
    if (dbg && i < dbg.cursor) dbg.cursor -= 1;
    this._codeChanged();
    this._sayWhere();
    return true;
  }

  // A note for the code: before line i, or (no i) where the robot is now.
  note(text, i = null) {
    const clean = String(text ?? "").replace(/[\r\n]+/g, " ").trim();
    const locked = clean ? this._codeLocked() : "No note added.";
    if (locked) {
      this._say(null, locked);
      return false;
    }
    this._settleJogged();
    const lines = this._program.lines;
    const dbg = this.state.debug;
    const at = i === null ? (dbg ? dbg.cursor : 0) : i;
    if (!(Number.isInteger(at) && at >= 0 && at <= lines.length)) return false;
    lines.splice(at, 0, "# " + clean);
    this._setBreaks("steps", this.breaks("steps").map((b) => (b >= at ? b + 1 : b)));
    if (dbg && (at < dbg.cursor || i === null)) dbg.cursor += 1; // a note where the robot is counts as done
    this._codeChanged();
    this._sayWhere();
    return true;
  }

  // Empty the program and go back to the start (Clear run). It works in every state: a
  // robot that is moving or live is stopped (the hub program ends), a program still being
  // sent is called off as soon as it starts, and a move the arrow keys are making is not
  // written back into the emptied code (_settleJogged) nor followed by the ones waiting.
  startOver() {
    this._runWaiting = null;
    this._settleJogged();
    if (this._jog.queue.length) {
      this._jog.queue = [];
      this._syncJog();
    }
    this._program = { lines: [], breaks: { steps: [], arc: [] }, kind: this.state.kind };
    this._save();
    if (!this._end("startover") && this._connected()) this._say("READY", this._startMessage("startover"));
    this._changed();
  }

  // ---------------------------------------------------------------- the song

  // change = { choice } and / or { inCode }. A new choice is heard from the next time
  // the robot is got ready (the song is built into the hub program).
  setSong(change) {
    const song = this.state.song;
    if (change.choice !== undefined) song.choice = loadSong({ getItem: () => JSON.stringify({ choice: change.choice }) }).choice;
    if (change.inCode !== undefined) song.inCode = Boolean(change.inCode);
    if (this.storage) saveSong(this.storage, song);
    this._changed();
  }

  // The song for the copied code: { name, notes, tempo }, or null when it stays out.
  // "Random" means the one the robot played last (or one picked now).
  songForCode() {
    const song = this.state.song;
    if (!song.inCode || song.choice === "off") return null;
    return pickSong(song.choice === "random" && song.name ? song.name : song.choice);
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

  // Takes a hub that isn't connected yet. On success the hub program is sent straight
  // away, so the arrow keys drive as soon as the light is green.
  async connect(hub) {
    if (!hub) return false;
    if (hub !== this._hub) {
      this._hub = hub;
      this._listen(hub);
    }
    this._userLeft = false;
    this.state.phase = "connecting";
    this._say("SEARCHING", "Looking for the hub: is it on and blinking blue?");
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
    await this._load("pause");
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
    if (code === "canceled") off("No hub was picked. Press Connect and choose your hub from the list.");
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
    this._reset();
    this.state.phase = "lost";
    this._say("LOST", "Lost the hub! Turn it on (blinking blue), then press Reconnect. Your code is kept.");
  }

  _reset() {
    this._mode = "idle";
    this._running = false;
    this._loading = false;
    this._cancel = null;
    this.state.debug = null;
    this._dbg = null;
    this._dbgEnding = null;
    this._jog.busy = null;
    this._jog.queue = [];
    this.state.jog.moves = [];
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
    this._loading = false;
    this._dbgEnding = null;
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

  // The hub's "user program running" flag changed. Going off means the hub program
  // ended: Stop, Finish, Start over, the hub's own button, or a crash.
  _setRunning(running) {
    const was = this._running;
    this._running = running;
    if (!(was && !running)) return;
    this._jog.busy = null;
    this._jog.queue = [];
    this._syncJog();
    if (this._mode !== "debug") return;
    const why = this._dbgEnding;
    this._dbgEnding = null;
    if (why === "quiet") return; // it is being sent again: _load() says the rest
    this._atStart(why);
  }

  // No program on the hub any more: nothing has run, the robot belongs on the launch spot.
  _atStart(why) {
    this._mode = "idle";
    this.state.debug = null;
    this._dbg = null;
    this.state.jog.moves = [];
    this.state.phase = this._connected() ? "ready" : this.state.phase;
    this._say(why === "startover" ? "READY" : why === "finish" ? "CARRY BACK" : "STOPPED", this._startMessage(why));
  }

  _startMessage(why) {
    if (why === "startover") return "Cleared: the code is empty. Put the robot on the launch spot, then drive with the arrow keys.";
    if (why === "finish") return CARRY_BACK;
    return `Stopped. ${CARRY_BACK}`;
  }

  // ---------------------------------------------------------------- what the hub says

  _handle(line) {
    const word = line.trim();
    const ours = this._mode === "debug";
    if (ours && word === "DEBUG READY") {
      this._debugReady();
    } else if (ours && word.startsWith("AT ")) {
      this._moved(word);
    } else if (ours && word.startsWith("ERR")) {
      if (this._dbg) this._dbg.err = word.slice(3).trim() || "something went wrong";
    } else if (word.startsWith("BAT ")) {
      const mv = parseInt(word.split(/\s+/)[1], 10);
      if (Number.isFinite(mv)) this.state.battery = battery(mv);
      this._changed();
    } else if (word.startsWith("PROGRAM")) {
      // a pretend hub saying what it was sent
    } else if (ours && word === "STALLED") {
      this._jog.stalled = true; // the next AT is for a move that got stuck: it is where it really is
    } else if (ours && word.startsWith("TOL ")) {
      const [mm, deg] = word.split(/\s+/).slice(1).map(Number);
      if (mm >= 0 && deg >= 0) this._tol = { mm, deg };
    } else if (ours && word.startsWith("No motor plugged into port")) {
      this._jog.noMotor = true; // the next AT is for a motor that isn't there
    } else if (ours && word === "CALIBRATING") {
      this.state.phase = "calibrating";
      this._say("HANDS OFF", "The gyro is getting ready. Hands off until the light is green.");
    } else if (word === "DONE" || word.startsWith("AT ") || word === "DEBUG READY") {
      // the program ending (running = false says the rest), or a late line from one that has ended
    } else if (line.includes("program was stopped")) {
      // _setRunning() says what stopped
    } else if (word) {
      this._error(line); // tracebacks and anything unexpected, shown as they are
    }
  }

  // ---------------------------------------------------------------- the arrow keys

  _syncJog() {
    this.state.jog.busy = Boolean(this._jog.busy);
    this.state.jog.waiting = this._jog.queue.length;
    this._changed();
  }

  // The hub program is waiting for the next command: the arrow keys drive.
  _paused() {
    return this._mode === "debug" && this._connected() && this.state.phase === "paused" && Boolean(this.state.debug) && !this._dbgEnding && !this._loading;
  }

  // May the arrow keys move the robot now? If not, say why (or get the robot ready).
  _canDrive() {
    if (!this._connected()) {
      this._say(null, "Connect to the hub first.");
      return false;
    }
    if (this._kind() === "arc" && !this._backToSteps()) return false;
    if (this._paused()) {
      this._startJogging();
      return true;
    }
    const dbg = this.state.debug;
    if (!dbg && !this._loading) this._load("pause"); // after a Stop: the first key gets the robot ready
    else if (this._loading || dbg.status === "starting") this._say(null, "Wait for the green light, then drive.");
    else if (this._dbgEnding) this._say(null, "Stopping");
    else this._say(null, "The arrow keys work when the robot has stopped: Space pauses it after this line.");
    return false;
  }

  // An arrow key while the smooth arcs are on screen. The arcs are another way to run
  // the same path, and the path is driven in steps: at the start or the end (where both
  // leave the robot in the same place) switch back to the steps and drive. In the
  // middle of an arcs run the robot is somewhere the steps never go, so say what to do.
  _backToSteps() {
    const dbg = this.state.debug;
    const middle = dbg && dbg.status !== "finished" && dbg.cursor > 0 && dbg.cursor < this._lines().length;
    if (this._loading || this._dbgEnding || (dbg && (dbg.status === "starting" || dbg.status === "running"))) {
      this._say(null, "Wait until the robot stops, then drive.");
      return false;
    }
    if (middle) {
      this._say(null, "The arrow keys change the Steps, and this is the middle of a Smooth arcs run. Press Finish, carry the robot back, then drive.");
      return false;
    }
    const atEnd = Boolean(dbg) && dbg.cursor > 0;
    this._settleJogged();
    this.state.kind = "steps";
    this._saveKind();
    if (dbg) Object.assign(dbg, { kind: "steps", status: "paused", cursor: atEnd ? this._program.lines.length : 0 });
    this.switchedToSteps = Date.now(); // for the screen: say so for a moment
    this._changed();
    return true;
  }

  // Where a drive move landed, by the rule in "Arrow-key moves land where they were
  // asked" (web/DESIGN.md). The drive base keeps the target it was asked for (then=HOLD)
  // and starts the next move from that target, so when the robot got there as far as the
  // drive base can tell (done, not stalled, within its own tolerance plus a margin) the
  // target IS where it is, for the code and for the next move. A move that got stuck, or
  // ended far off, is where the robot really is. Returns { heading, moved, landed }:
  // pose[2] and this._jog.d are the targets so far (heading, distance).
  _landing(cmd, d, h, stalled) {
    const pose = this.state.jog.pose;
    const tol = { mm: this._tol.mm + LANDING_MARGIN.mm, deg: this._tol.deg + LANDING_MARGIN.deg };
    const near = (a, b, t) => !stalled && Math.abs(a - b) <= t;
    const asked = Number(cmd[1]);
    if (cmd[0] === "F") {
      const measured = d - this._jog.d;
      const landed = near(measured, asked, tol.mm) && near(h, pose[2], tol.deg); // a straight keeps the heading
      return { landed, moved: landed ? asked : measured, heading: landed ? pose[2] : h };
    }
    let target = null;
    if (cmd[0] === "T") target = pose[2] + asked;
    else if (cmd[0] === "H") {
      // turn(n, absolute=True) goes to the n nearest the heading it had (pbio_drivebase_drive_turn)
      target = asked;
      while (target - pose[2] > 180) target -= 360;
      while (target - pose[2] < -180) target += 360;
    }
    if (target === null) return { landed: false, moved: 0, heading: h };
    const landed = near(h, target, tol.deg) && near(d, this._jog.d, tol.mm); // a turn on the spot keeps the distance
    return { landed, moved: 0, heading: landed ? target : h };
  }

  // The hub finished a command: note where the robot is, then send the next waiting one.
  _moved(word) {
    const jog = this.state.jog;
    const at = word.split(/\s+/);
    const d = parseFloat(at[1]);
    const h = parseFloat(at[2]);
    const kind = this._jog.busy;
    const sent = this._jog.sent;
    this._jog.busy = null;
    const pose = jog.pose;
    const noMotor = this._jog.noMotor;
    this._jog.noMotor = false;
    const stalled = this._jog.stalled;
    this._jog.stalled = false;
    let say = null;
    let heading = pose[2];
    // U = an undo, E = a changed number: the robot really moved, but the code has it already.
    const drove = ["F", "T", "U", "E"].includes(kind) && sent && ["F", "T", "H", "R"].includes(sent[0]);
    if (drove && sent[0] !== "R") {
      // (a move the hub said it couldn't do, ERR, is where the robot really is too)
      const land = this._landing(sent, d, h, stalled || Boolean(this._dbg && this._dbg.err));
      heading = land.heading;
      pose[0] += land.moved * Math.cos(radians(heading));
      pose[1] += land.moved * Math.sin(radians(heading));
      this._jog.d = land.landed ? this._jog.d + land.moved : d;
      this._jog.holding = true;
      if (kind === "F") {
        jog.moves.push(["F", land.moved, pose.slice()]);
        jog.trail.push([pose[0], pose[1]]);
      } else if (kind === "T") {
        jog.moves.push(["T", heading, pose[2]]);
      }
      if (stalled) say = `The robot got stuck${kind === "F" || kind === "T" ? ", so the code says how far it really went" : ""}. Is something in the way?`;
    } else if (drove || kind === "L" || kind === "X") {
      // a curve changed, a code line, or the wheels let go: where the robot really is
      // (_startJogging() puts it back on the code's own path for the arrow keys)
      heading = h;
      this._jog.d = d;
      this._jog.holding = kind !== "X";
    } else if (kind === "A") {
      const port = sent[1];
      const gears = this.state.attach;
      if (noMotor) {
        say = `Nothing turned: there's no motor plugged into the ${SIDE[port]} attachment port.`;
      } else {
        // the degrees asked for, so the code gets clean numbers
        jog.moves.push(["M", port, sent[3], pose.slice(), sent[2], clone(gears)]);
        say = `Motor ${this._portName(port)} turned ${sent[3]}°${gears[port] ? " at the arm" : ""}: that's in the code now (u takes it back).`;
      }
    }
    // (a speed, gears, a wait, the song: the drive base holds its targets, nothing moved)
    pose[2] = heading;
    if (kind === "L") this._lineDone(noMotor);
    else if (kind === "S" && this._dbg && this._dbg.lineWaiting && !this._dbgEnding) this._sendLine(); // (ending: the line never goes)
    else if (["F", "T", "A", "U"].includes(kind)) this._writeJogged();
    if (kind !== "L" && this._dbg && this._dbg.err) {
      // an arrow-key move the hub couldn't do: say so now, not on the next code line
      say = `The hub couldn't do that: ${this._dbg.err}.`;
      this._dbg.err = null;
    }
    if (say) this._say(null, say);
    this._jogNext();
    this._syncJog();
  }

  // Send the next waiting move (or undo) once the robot is free.
  _jogNext() {
    if (this._jog.queue.length && !this._jog.busy) {
      const cmd = this._jog.queue.shift();
      this._syncJog();
      if (cmd[0] === "UNDO") this.undo();
      else this._send(cmd, cmd.kind || null);
    }
  }

  async _send(cmd, kind = null) {
    if (this._jog.busy) {
      // Holding a key repeats it: keep at most one of each move waiting, so the robot
      // stops soon after you let go instead of working through a backlog. Gear changes
      // always wait their turn, and so does a code line (kind "L").
      if (kind) this._jog.queue.push(Object.assign([...cmd], { kind }));
      else if (!["F", "T", "A"].includes(cmd[0]) || !this._jog.queue.some((q) => sameCmd(q, cmd))) this._jog.queue.push(cmd);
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
    this._say(
      this._paused() ? this._idleCallout() : null,
      keys === "motor"
        ? "Motor keys: left and right pick a motor, up and down turn it by the move size."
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

  // Turn the picked attachment motor by the move size: +1 = "up", -1 = "down".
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

  // Say which attachment (or null = none) is on a motor. The hub puts its gears on at
  // once (G C 12,28/12,20), so it only works while the hub program is waiting. The code
  // gets a set_gears line when that motor is next turned with the keys.
  putOn(port, attachment) {
    if (port !== "C" && port !== "D") return false;
    if (!this.config.attachments?.[SIDE[port]]) {
      this._say(null, `This robot has no ${SIDE[port]} attachment motor: add one in the setup first.`);
      return false;
    }
    if (!this._paused()) {
      this._say(null, this.state.debug || this._loading ? "Wait until the robot stops, then change the gears." : "Press an arrow key to get the robot ready, then change the gears.");
      return false;
    }
    if (moves(this._jog.busy) || this._jog.queue.some((q) => moves(q[0]))) {
      // that move would be saved with the new gears
      this._say(null, "Wait for the robot to finish that move, then change the gears.");
      return false;
    }
    this.state.attach = { ...this.state.attach, [port]: attachment ? clone(attachment) : null };
    this._send(["G", port, gearsWire(attachment && attachment.gears)]); // a key pressed straight after waits behind it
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
    if (!this.putOn(port, attachment)) this.state.message += ` (${label} is saved.)`;
    this._changed();
    return true;
  }


  // A must-hit spot where the robot is now: a "# spot" note the arcs are made through.
  mark(name = "") {
    if (!this.config.arcs) {
      this._say(null, "Must-hit spots are for arc code: turn arcs on in the setup to mark them.");
      return false;
    }
    if (!this._paused() || this._codeLocked()) {
      this._say(null, this._codeLocked() || "Mark a spot once the robot is ready and standing on it.");
      return false;
    }
    this._startJogging(false);
    const label = String(name ?? "").replace(/[\r\n]+/g, " ").trim();
    this.state.jog.moves.push(["P", this.state.jog.pose.slice(), label]);
    this._writeJogged();
    this._say(null, `Marked a must-hit spot${label ? ": " + label : ""}.`);
    return true;
  }

  // Take back the newest move the arrow keys made at this pause: the robot drives it
  // backwards (turns back to the heading it had, or runs the motor back), and it comes
  // out of the code. Like the arrows, only one press waits while the robot is moving.
  async undo() {
    if (!this._paused()) return;
    const jog = this.state.jog;
    if (this._jog.busy) {
      if (!this._jog.queue.some((q) => q[0] === "UNDO")) this._jog.queue.push(["UNDO"]);
      this._syncJog();
      return;
    }
    if (!(this._dbg.jogging && jog.moves.length)) {
      this._say(null, "Nothing to undo: u takes back the moves the arrow keys made since the robot last stopped here.");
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
      const back = (-entry[2] * ratio(entry[5][port])) / ratio(this.state.attach[port]);
      this._say(null, `Undo: turning motor ${this._portName(port)} back ${-pyRound(back)}°.`);
      return this._send(["A", port, entry[4], pyRound(back)], "U");
    }
    this._writeJogged(); // a must-hit spot: nothing to drive back
    this._say(null, "Undid the must-hit spot.");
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

  // ---------------------------------------------------------------- the debugger

  // this._dbg, while state.debug is set:
  //   until      "end" | "step" | "pause": run on to a breakpoint or the end, pause after
  //              one line, or (a fresh program) pause before the first
  //   speed      "run" | "jog": the speeds the hub has now (code lines and arrow keys differ)
  //   stmt       the line that is moving
  //   lineWaiting  the line goes out as soon as the speed change before it has landed
  //   err        what the hub said went wrong with this command
  //   jogging    null, or the arrow-key moves being written into the code at this pause:
  //              { at, base, breaks, gears } = the code as it was when they started

  _lines() {
    return this.code(this._kind(), INTERNAL_NAMES);
  }

  // Run: to the next breakpoint or the end. From the top if no program is on the hub
  // or the robot is at the end of the code, else on from where it is.
  go() {
    return this._runCode("end");
  }

  // One line, then pause. While a line is moving it means "pause after this line".
  step() {
    return this._runCode("step");
  }

  async _runCode(until) {
    if (!this._connected()) {
      this._say(null, "Connect to the hub first.");
      return false;
    }
    let dbg = this.state.debug;
    if (this._loading || (dbg && (dbg.status === "running" || dbg.status === "starting"))) {
      if (this._dbg) this._dbg.until = until;
      this._loadUntil = until;
      if (until === "step" && dbg && dbg.status === "running") this._say(null, "It will pause after this line.");
      return true;
    }
    if (dbg && this._dbgEnding) {
      // Finish or Stop was just pressed: once the program has ended, this is a run from the top.
      const mine = (this._runWaiting = {});
      await this._whenEnded(3000);
      dbg = this.state.debug;
      if (this._runWaiting !== mine || dbg || this._loading || !this._connected()) return false; // stopped again meanwhile
      this._runWaiting = null;
    }
    if (dbg && (this._jog.busy || this._jog.queue.length)) {
      await this._whenIdle(5000); // let the last arrow-key move land first, so it's in the code
      dbg = this.state.debug;
      if (!dbg || this._mode !== "debug" || this._loading || this._dbgEnding || (dbg.status !== "paused" && dbg.status !== "finished")) return false; // it moved on meanwhile
    }
    if (dbg) {
      if (dbg.status === "paused" && dbg.cursor < this._lines().length) return this._resume(until);
      if (this._lines().slice(0, dbg.cursor).some(isCode)) {
        // At the end, away from the launch spot: a run from the top would start right
        // here, before anyone could carry the robot back. Finish first.
        this._say(null, "The robot is at the end of the code. Press Enter to Finish, carry it back to the launch spot, then run it.");
        return false;
      }
    }
    return this._load(until);
  }

  // Resolves once the hub program that is being ended has ended (or after ms).
  _whenEnded(ms) {
    return new Promise((resolve) => {
      const started = Date.now();
      const check = () => {
        if (!this.state.debug || Date.now() - started > ms) resolve();
        else setTimeout(check, 10);
      };
      check();
    });
  }

  // Send the hub program (ending the one that is there). The robot must be on the
  // launch spot: heading 0 is the way it faces at the green light.
  async _load(until) {
    if (this._loading) return false;
    const kind = this._kind();
    if (until !== "pause" && !this._lines().some(isCode)) {
      this._say(null, "There is no code to run yet. Drive with the arrow keys first.");
      return false;
    }
    this._loading = true;
    this._loadUntil = until;
    this._cancel = null;
    if (this.state.debug) {
      this._dbgEnding = "quiet"; // the old program ending isn't news
      Object.assign(this.state.debug, { status: "starting", cursor: 0, current: null, jogged: 0 }); // the old run is over already
    }
    this.state.phase = "uploading";
    this._say("UPLOADING", "Getting the robot ready: hands off until the light is green.");
    const song = pickSong(this.state.song.choice);
    const ok = await this._start(debugProgram(this.config, song), "debug", () => {
      this.state.song.name = song ? song.name : null;
      this._dbgEnding = null;
      this.state.debug = { kind, status: "starting", cursor: 0, current: null, jogged: 0 };
      this._dbg = { until: this._loadUntil, speed: "run", stmt: null, lineWaiting: false, err: null, jogging: null };
      this._jog = { d: 0, busy: null, sent: null, queue: [], noMotor: false, stalled: false, holding: false };
      this._tol = { ...DONE_TOLERANCE };
      this.state.attach = NO_GEARS(); // a fresh program has none on: the code puts its own on
      const jog = this.state.jog;
      jog.moves = [];
      jog.pose = [0, 0, 0];
      jog.trail = [[0, 0]];
      this._syncJog();
      return "Getting the robot ready: hands off until the light is green.";
    });
    this._loading = false;
    if (ok && this._cancel) this._end(this._cancel); // Stop was pressed while it was being sent
    this._cancel = null;
    this._changed();
    return ok;
  }

  // The green light is on and the hub listens.
  _debugReady() {
    if (!this.state.debug || this._dbgEnding) return; // (being stopped: nothing more goes out)
    const until = this._dbg.until;
    if (until === "pause") {
      this._dbg.until = "end";
      return this._pause();
    }
    if (until === "end") this._sing();
    this._debugNext(until === "step");
  }

  // A Run from the launch spot starts with the song (if there is one in the program).
  _sing() {
    if (this.state.song.name) this._send(["N"]);
  }

  // Send the next line, or pause, or finish. skipBreak = this line was asked for (a Step,
  // or Run from the line it is paused at), so it runs even with a breakpoint on it.
  _debugNext(skipBreak) {
    const dbg = this.state.debug;
    const lines = this._lines();
    while (dbg.cursor < lines.length && !isCode(lines[dbg.cursor])) dbg.cursor += 1; // notes don't run
    if (dbg.cursor >= lines.length) return this._finished(lines.length);
    if (!skipBreak && (this._dbg.until === "step" || this.breaks(dbg.kind).includes(dbg.cursor))) return this._pause();
    const parsed = parseLine(lines[dbg.cursor], INTERNAL_NAMES);
    if (!parsed.ok) return this._pause(`RunForge can't read line ${dbg.cursor + 1}: delete it, then press Enter.`);
    dbg.status = "running";
    dbg.current = dbg.cursor;
    dbg.jogged = 0;
    this.state.phase = "driving";
    this._dbg.stmt = parsed.stmt;
    this._say("DRIVING", `Running line ${dbg.cursor + 1} of ${lines.length}.`);
    if (this._dbg.speed !== "run") {
      // The arrow keys drove at their own speed: back to run speed first.
      this._dbg.speed = "run";
      this._dbg.lineWaiting = true;
      this._send(["S", RUN_SPEED.mm, RUN_SPEED.deg]);
    } else {
      this._sendLine();
    }
  }

  _sendLine() {
    this._dbg.lineWaiting = false;
    this.movingSince = Date.now(); // when the line started moving: the map drives the robot along it
    this._send(wireCommand(this._dbg.stmt), "L");
  }

  // An attachment for gears the code put on: the saved one with those gears, if any.
  _attachment(gears) {
    if (!gears) return null;
    const saved = (this.config.savedAttachments || []).find((a) => sameList(a.gears, gears));
    return { name: saved ? saved.name : "gears", gears: clone(gears) };
  }

  // The gears the code has put on by the time the robot is where it is now.
  _codeGears() {
    const done = this._lines().slice(0, this.state.debug.cursor);
    for (let i = done.length - 1; i >= 0; i--) {
      const parsed = parseLine(done[i], INTERNAL_NAMES);
      if (parsed.ok && parsed.stmt.op === "gears") return { C: this._attachment(parsed.stmt.right), D: this._attachment(parsed.stmt.left) };
    }
    return NO_GEARS();
  }

  // The hub finished the line it was sent.
  _lineDone(noMotor) {
    const dbg = this.state.debug;
    if (!dbg || !this._dbg) return;
    if (this._dbgEnding) {
      dbg.current = null; // the program is ending (Stop, Finish, Clear run): nothing more goes out
      return;
    }
    const stmt = this._dbg.stmt;
    const number = dbg.cursor + 1;
    if (stmt && stmt.op === "gears") this.state.attach = { C: this._attachment(stmt.right), D: this._attachment(stmt.left) };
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
          : `The hub couldn't do line ${number}: ${err}. Change its number or delete it, then press Enter to carry on.`,
      );
    }
    if (noMotor && stmt && stmt.op === "motor") {
      return this._pause(`Line ${number} turned nothing: there's no motor plugged into the ${SIDE[stmt.port]} attachment port. Plug it in, or delete the line, then press Enter.`);
    }
    this._debugNext(false);
  }

  // The big word while the hub program waits.
  _idleCallout() {
    const dbg = this.state.debug;
    if (this.state.keys === "motor") return "MOTOR";
    const stage = this.stage();
    if (dbg.status === "finished") return "DONE";
    if (stage === "plotting" || (stage === "start" && dbg.cursor >= this._lines().length)) return "DRIVE";
    return stage === "start" ? "READY" : "PAUSED";
  }

  // What to do next while it waits. The line number is read from the cursor every
  // time, so it is always the one the code panel shows.
  _pauseMessage() {
    const dbg = this.state.debug;
    const count = this._lines().length;
    const stage = this.stage();
    if (dbg.kind === "arc") {
      if (stage === "plotting") return "The run is done. Press Enter to Finish: the robot lets go, so you can carry it back.";
      return stage === "start" ? "Robot on the launch spot? Enter runs the arcs, Space does one line." : `Paused before line ${dbg.cursor + 1}. Enter carries on, Space does one line, Finish gives up this run.`;
    }
    if (count === 0) return "Drive with the arrow keys. Every move is written as code.";
    if (stage === "plotting") {
      return dbg.status === "finished"
        ? "The run is done. The arrow keys add more moves. Press Enter to Finish: the robot lets go, so you can carry it back."
        : "The arrow keys write the code. Press Enter to Finish: the robot lets go, so you can carry it back.";
    }
    if (stage === "start") return "Robot on the launch spot? Enter runs the code, Space does one line.";
    return `Paused before line ${dbg.cursor + 1}. The arrow keys drive the robot and write it into the code. Enter carries on, Space does one line.`;
  }

  // The code or the cursor changed while it waits: say where the robot is now.
  _sayWhere() {
    if (this._paused()) this._say(this._idleCallout(), this._pauseMessage());
  }

  _pause(message) {
    const dbg = this.state.debug;
    dbg.status = "paused";
    dbg.current = null;
    dbg.jogged = 0;
    this._dbg.jogging = null;
    this.state.jog.moves = [];
    this.state.phase = "paused";
    this._say(message ? "PAUSED" : this._idleCallout(), message || this._pauseMessage());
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
    this._say(this._idleCallout(), this._pauseMessage());
    this._send(["X"]);
    this._jogSpeed();
  }

  // Run or Step from a pause in the middle of the code.
  _resume(until) {
    this._settleJogged();
    // The code decides the gears: if some were put on by hand at this pause and no move
    // wrote them into the code, the next lines still get the gears the code put on.
    const want = this._codeGears();
    if (!sameList(gearsOf(want), gearsOf(this.state.attach))) {
      this.state.attach = want;
      this._send(["GG", ...gearsOf(want).map(gearsWire)]);
    }
    this._dbg.until = until;
    if (until === "end" && this.state.debug.cursor === 0) this._sing();
    this._debugNext(true);
    return true;
  }

  // The arrow keys while it waits: from here on, what they drive is written into the code
  // at the cursor. The robot is where the code so far put it, facing where the gyro says.
  _startJogging(withSpeed = true) {
    const dbg = this.state.debug;
    if (!this._dbg.jogging) {
      const lines = this._program.lines;
      const ends = simulate(lines.slice(0, dbg.cursor), INTERNAL_NAMES).lineEnds;
      const end = ends.length ? ends[ends.length - 1] : [0, 0, 0];
      const jog = this.state.jog;
      jog.moves = [];
      // The heading the code says, while the drive base still holds it as its target
      // (it does after a code line that landed; not after the wheels were let go, nor
      // when the robot ended far off it): the next arrow-key move starts from there.
      const tol = this._tol.deg + LANDING_MARGIN.deg;
      const held = this._jog.holding && Math.abs(end[2] - jog.pose[2]) <= tol;
      jog.pose = [end[0], end[1], held ? end[2] : jog.pose[2]];
      jog.trail = [[end[0], end[1]]];
      this._dbg.jogging = { at: dbg.cursor, base: lines.slice(), breaks: this.breaks("steps"), gears: this._codeGears() };
      dbg.status = "paused"; // driving on after a run: it isn't "done" any more
    }
    if (withSpeed) this._jogSpeed();
  }

  // The arrow keys drive at their own calmer speed. It is set as soon as a run pauses,
  // so the first press isn't kept waiting behind it.
  _jogSpeed() {
    if (this._dbg.speed === "jog") return;
    this._dbg.speed = "jog";
    this._send(["S", JOG_SPEED.mm, JOG_SPEED.deg, 1]); // 1 = a move that gets stuck gives up and says STALLED
  }

  // Write the arrow-key moves made at this pause into the code, at the cursor, as
  // step code. A first line that is the same kind of move as the line before it adds
  // onto that line: straight(200) and two 10 mm presses make straight(220).
  _writeJogged() {
    const dbg = this.state.debug;
    const jogging = this._dbg && this._dbg.jogging;
    if (!dbg || !jogging) return;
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
    this._program.lines = lines;
    this._setBreaks("steps", [...breaks, ...jogging.breaks.filter((b) => b >= jogging.at).map((b) => b + cursor - jogging.at)]);
    dbg.cursor = cursor;
    dbg.jogged = added.length + changed;
    this._codeChanged();
    this._sayWhere(); // the cursor moved: the line number in the message moves with it
  }

  // The moves driven in at this pause are plain code from now on (u can't reach them).
  _settleJogged() {
    if (!this._dbg) return;
    this._dbg.jogging = null;
    this.state.jog.moves = [];
    if (this.state.debug) this.state.debug.jogged = 0;
  }

  // End the hub program: why = "stop", "finish", "startover".
  // False if there was none.
  _end(why) {
    this._runWaiting = null; // a Run waiting for the program to end is called off too
    if (!this.state.debug && !this._loading) return false;
    if (this._loading) {
      this._cancel = why; // still being sent: end it the moment it has started
      this._say(null, "Stopping");
    } else if (this._connected() && (this._hub.running || this._running) && this._mode === "debug") {
      this._dbgEnding = why;
      this._say(null, "Stopping");
      this._hub.stop().catch((e) => this._hubFailed(e));
    } else {
      this._atStart(why); // it had ended already
    }
    return true;
  }

  // Finish: the program on the hub ends, so the motors let go (Pybricks coasts every
  // motor when a program ends) and the robot can be carried back to the launch spot
  // without the wheels fighting. The code stays as it is; the cursor goes to line 1, and
  // nothing moves until Run or Step. A move the arrow keys are making lands first, so
  // it is in the code.
  async finish() {
    const stage = this.stage();
    if (stage === "running" || stage === "sending") {
      this._say(null, "The robot is moving: x stops it now.");
      return false;
    }
    if (stage === "ending") return true;
    if (stage === "released" || stage === "offline") {
      this._say(null, stage === "released" ? CARRY_BACK : "Connect to the hub first.");
      return false;
    }
    if (this._jog.busy || this._jog.queue.length) {
      const dbg = this.state.debug;
      await this._whenIdle(5000);
      // It ended meanwhile (or ended and a new run began): nothing left to finish.
      if (this.state.debug !== dbg || this._dbgEnding || this._loading || this._mode !== "debug") return true;
    }
    this._settleJogged();
    return this._end("finish");
  }

  // The old name for Finish (Back to start).
  restart() {
    return this.finish();
  }

  // Where "Run as" can be picked (setKind): the robot let go, or on the launch spot.
  static CAN_SWITCH = Object.freeze(["offline", "released", "start"]);

  // What the drive screen is doing: see the list at the top of this file.
  stage() {
    if (!this._connected()) return "offline";
    const dbg = this.state.debug;
    if ((this._dbgEnding && this._dbgEnding !== "quiet") || this._runWaiting) return "ending";
    if (this._loading || (dbg && dbg.status === "starting")) return "sending";
    if (!dbg) return "released";
    if (dbg.status === "running") return "running";
    const lines = this._lines();
    if (!lines.slice(0, dbg.cursor).some(isCode)) return "start";
    return dbg.cursor >= lines.length ? "plotting" : "paused";
  }

  // What Enter does now: "run" (from the launch spot), "continue", "finish", or null.
  primary() {
    const stage = this.stage();
    const code = this._lines().some(isCode);
    if (stage === "released" || stage === "start") return code ? "run" : null;
    if (stage === "paused") return "continue";
    if (stage === "plotting") return "finish";
    return null;
  }

  // Is anything moving, or about to? Stop is for a robot that is moving.
  canStop() {
    const dbg = this.state.debug;
    const ending = Boolean(this._dbgEnding && this._dbgEnding !== "quiet") || Boolean(this._runWaiting);
    return this._connected() && (this._loading || ending || Boolean(dbg && (dbg.status === "starting" || dbg.status === "running")) || moves(this._jog.busy) || this._jog.queue.some((q) => moves(q[0])));
  }

  // Stop the robot now. The only way to interrupt a move is to end the hub program,
  // so afterwards the robot goes back on the launch spot and the code runs from the top.
  async stop() {
    if (!this._connected()) return;
    if (!this.canStop()) {
      this._say(null, this.state.debug ? "Nothing is moving. To run from the top again, press Finish and carry the robot back." : "Nothing is moving.");
      return;
    }
    this._end("stop");
  }
}
