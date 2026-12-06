// What the real hub (ble.js) and the pretend hub (fake.js) have in common: events,
// cutting printed text into lines, halt(), and giving up on a hub that went silent.

import { CompileError, compileProgram } from "./compiler.js";
import { HubError } from "./errors.js";

const NEWLINE = 10; // "\n"
const RETURN = 13; // "\r"

// Source -> the bytes a hub runs. Both hubs compile, so a program with a mistake in
// it fails the same way on the pretend hub as on a real one.
export async function compileForHub(source) {
  try {
    return await compileProgram(source);
  } catch (e) {
    if (e instanceof CompileError) throw new HubError("compile", undefined, { lines: e.lines, cause: e });
    throw e;
  }
}

// Waits `ms`, then rejects with HubError("timeout"). No side effects: the caller
// decides what a timeout means.
export function timeoutRace(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new HubError("timeout", message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export class HubBase {
  constructor() {
    this.isFake = false;
    this.name = "";
    this.connected = false;
    this.running = false;
    this._listeners = new Map(); // event type -> Set of functions
    this._partial = new Uint8Array(0); // the start of a line whose end hasn't arrived yet
    // "fatal: false" = a broken byte becomes "�" instead of an error, so one bad
    // byte can't stop every line after it from showing.
    this._decoder = new TextDecoder("utf-8", { fatal: false });
  }

  // Subscribe to an event. Returns a function that unsubscribes.
  on(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
    return () => this._listeners.get(type)?.delete(fn);
  }

  _emit(type, arg) {
    for (const fn of [...(this._listeners.get(type) || [])]) {
      try {
        fn(arg);
      } catch (e) {
        // A bug in whoever is listening must not break the hub: this often runs
        // inside a Bluetooth notification, where an error would vanish silently or
        // stop the next listeners from hearing about it.
        console.error(`hub "${type}" listener failed:`, e);
      }
    }
  }

  // The program printed some bytes. They arrive in pieces of any size (a line can be
  // split over two notifications, even in the middle of a letter like "°"), so keep
  // the unfinished end until its "\n" comes. Bytes are cut into lines first and only
  // then turned into text, so a letter split across two pieces still comes out right.
  _stdout(bytes) {
    let data = bytes;
    if (this._partial.length) {
      data = new Uint8Array(this._partial.length + bytes.length);
      data.set(this._partial);
      data.set(bytes, this._partial.length);
    }
    let start = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== NEWLINE) continue;
      let end = i;
      if (end > start && data[end - 1] === RETURN) end--; // MicroPython ends lines with "\r\n"
      this._emit("line", this._decoder.decode(data.subarray(start, end)));
      start = i + 1;
    }
    this._partial = data.slice(start);
  }

  _setRunning(running) {
    if (running === this.running) return;
    this.running = running;
    this._emit("running", running);
  }

  // The link is gone without anyone asking. Says so once: a second timeout (say, the
  // next queued write) finds the hub already lost and stays quiet. `running` goes
  // false without a `running` event: `disconnect` already tells the whole story, and
  // a "program stopped" on top of it would make the screen say the wrong thing.
  _lost() {
    if (!this.connected) return;
    this.connected = false;
    this.running = false;
    this._partial = new Uint8Array(0);
    this._emit("disconnect");
  }

  _requireConnected() {
    if (!this.connected) throw new HubError("not-connected");
  }

  // Like timeoutRace, but a timeout means the hub is gone: mark it lost first, so by
  // the time the caller sees the error the `disconnect` event has already fired.
  _withTimeout(promise, ms, message) {
    return timeoutRace(promise, ms, message).catch((e) => {
      if (e instanceof HubError && e.code === "timeout") this._lost();
      throw e;
    });
  }

  // Resolves true once the hub says no program is running, false after `ms` or if the
  // link drops first.
  _waitUntilStopped(ms) {
    return new Promise((resolve) => {
      if (!this.running) return resolve(true);
      const done = (value) => {
        clearTimeout(timer);
        offRunning();
        offLost();
        resolve(value);
      };
      const timer = setTimeout(() => done(false), ms);
      const offRunning = this.on("running", (r) => r || done(true));
      const offLost = this.on("disconnect", () => done(false));
    });
  }

  // Stop the running program, if any, and wait (up to 2 s) until the hub says it has
  // stopped. Why wait: the old program's "stopped" report must arrive before the app
  // starts treating what it hears as the new program's, or a late report from the
  // old one looks like the new one ending.
  async halt() {
    this._requireConnected();
    if (this.running) {
      await this.stop();
      await this._waitUntilStopped(2000);
    }
    this._partial = new Uint8Array(0); // half a line from the old program is not the new one's
  }

  // Each hub provides these.
  async stop() {
    throw new Error("not implemented");
  }
}
