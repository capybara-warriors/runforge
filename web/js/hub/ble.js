// A real Pybricks hub, over the browser's Web Bluetooth (Chrome and Edge have it).
//
// It does what pybricksdev does for the terminal app, and connects the way Pybricks
// Code (the official web editor) does, because that is what is known to work with
// real hubs in real browsers. Where the two differ, the comment says which we follow.

import { HubBase, compileForHub, timeoutRace } from "./base.js";
import { HubError } from "./errors.js";
import * as P from "./protocol.js";

// How long to wait before deciding the hub has gone away (milliseconds). A hub that
// was switched off or walked out of range never answers, and without a limit the page
// would wait forever.
const TIMEOUTS = {
  connect: 15000, // from the moment the chooser hands us a hub until it is ready
  reconnect: 3000, // reconnecting to the hub we had, without the chooser (see connect())
  write: 3000, // one command
  upload: 20000, // a whole program
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const EMPTY = new Uint8Array(0);

export class WebBluetoothHub extends HubBase {
  // `bluetooth` and `timeouts` are there so the tests can hand in a pretend Bluetooth
  // and short waits; the page uses the defaults.
  constructor({ bluetooth = globalThis.navigator?.bluetooth, settleMs = 1000, timeouts = {} } = {}) {
    super();
    this._bluetooth = bluetooth;
    this._settleMs = settleMs;
    this._timeouts = { ...TIMEOUTS, ...timeouts };
    this._device = null; // the hub picked in the chooser, kept for reconnecting
    this._char = null; // the command/event characteristic
    this._caps = null; // what the hub told us it can take (protocol.parseCapabilities)
    this._selectedSlot = null; // the program slot picked on the hub, from its status reports
    this._tail = Promise.resolve(); // the end of the queue of Bluetooth operations
    this._connecting = null;
    this._closing = false; // we asked for the disconnect, so it is not "lost"
    this._onNotify = (event) => this._notified(event.target.value);
    this._onGattDisconnected = () => this._gattDisconnected();
  }

  // --- connecting ---------------------------------------------------------------

  // Opens the browser's Bluetooth chooser, so it must be called from a click.
  connect() {
    if (this.connected) return Promise.resolve();
    // Two clicks in a row share one attempt instead of opening two choosers.
    this._connecting ??= this._connect().finally(() => (this._connecting = null));
    return this._connecting;
  }

  async _connect() {
    if (!this._bluetooth) throw new HubError("unsupported");

    // After a drop, try the hub we already had first. The browser remembers it, so no
    // chooser is needed: one click and it's back. It gets a short time limit, because
    // the browser only lets a page open the chooser for a few seconds after a click,
    // and if this fails we still want to open the chooser.
    if (this._device) {
      try {
        return await this._open(this._device, true);
      } catch (e) {
        if (e.code === "firmware") throw e;
        // fall through to the chooser
      }
    }

    // Pybricks Code checks this first: with Bluetooth switched off the chooser would
    // just say "no devices found", which sends people looking for the wrong problem.
    if (typeof this._bluetooth.getAvailability === "function" && !(await this._bluetooth.getAvailability())) {
      throw new HubError("unsupported", "Bluetooth is switched off, or this computer has none. Switch it on and try again.");
    }

    let device;
    try {
      device = await this._bluetooth.requestDevice(P.REQUEST_OPTIONS);
    } catch (e) {
      // NotFoundError is what the browser says when the chooser is closed without
      // picking anything.
      if (e?.name === "NotFoundError") throw new HubError("cancelled", undefined, { cause: e });
      // SecurityError: the chooser was opened too long after the click.
      if (e?.name === "SecurityError") {
        throw new HubError("cancelled", "The Bluetooth chooser didn't open. Press Connect again.", { cause: e });
      }
      throw new HubError("unsupported", undefined, { cause: e });
    }
    // The 15 s limit starts now: however long someone took to pick a hub doesn't count.
    return this._open(device, false);
  }

  async _open(device, quick) {
    this._closing = false;
    this._detach();
    this._caps = null;
    this._selectedSlot = null;
    this.running = false;
    this._partial = EMPTY;
    this._tail = Promise.resolve();
    if (this._device !== device) {
      this._device?.removeEventListener("gattserverdisconnected", this._onGattDisconnected);
      device.addEventListener("gattserverdisconnected", this._onGattDisconnected);
      this._device = device;
    }

    // After a timeout the steps below may still be half way through: `step` makes them
    // give up at the next await instead of carrying on with a hub we've given up on.
    let gaveUp = false;
    const step = async (promise) => {
      const value = await promise;
      if (gaveUp) throw new HubError("timeout");
      return value;
    };

    const steps = async () => {
      const gatt = device.gatt;
      const server = await step(quick ? timeoutRace(gatt.connect(), this._timeouts.reconnect) : gatt.connect());

      // Pybricks Code waits 1 s here "to give the OS Bluetooth stack some time to
      // settle": asking for services straight away sometimes fails on a fresh link.
      if (this._settleMs > 0) await step(sleep(this._settleMs));

      // The profile version says what this firmware can do. We need 1.3.0 (Pybricks
      // 3.3) or newer: older firmware sends printed text a different way.
      const info = await step(server.getPrimaryService(P.DEVICE_INFO_SERVICE));
      const revision = await step(info.getCharacteristic(P.SOFTWARE_REVISION_CHAR));
      const profile = new TextDecoder().decode(P.toBytes(await step(revision.readValue()))).replace(/\0+$/, "");
      if (!P.profileSupported(profile)) {
        throw new HubError(
          "firmware",
          `This hub's Pybricks firmware is too old or too new for this app (Pybricks profile ${profile || "unknown"}). Install Pybricks 3.3 or newer from code.pybricks.com.`,
        );
      }

      const service = await step(server.getPrimaryService(P.PYBRICKS_SERVICE));
      const capsChar = await step(service.getCharacteristic(P.HUB_CAPABILITIES_CHAR));
      const caps = P.parseCapabilities(await step(capsChar.readValue()));

      const char = await step(service.getCharacteristic(P.COMMAND_EVENT_CHAR));
      char.addEventListener("characteristicvaluechanged", this._onNotify);
      this._char = char;
      // Stop, then start, notifications, exactly as Pybricks Code does. Without the
      // stop, after a disconnect and reconnect (seen on Linux) the browser never tells
      // the page about notifications even though the hub is sending them. The stop
      // may complain when notifications were already off; that's fine.
      await step(char.stopNotifications().catch(() => {}));
      await step(char.startNotifications());
      return caps;
    };

    try {
      const caps = await timeoutRace(
        steps(),
        this._timeouts.connect,
        "Found the hub, but it didn't answer. Turn it off and on, then try again.",
      );
      this._caps = caps;
      this.name = device.name || "Pybricks hub";
      this.connected = true;
    } catch (e) {
      gaveUp = true;
      this._detach();
      this._closing = true; // this disconnect is ours, not a lost hub
      try {
        device.gatt.disconnect();
      } catch {
        // already gone
      }
      device.removeEventListener("gattserverdisconnected", this._onGattDisconnected);
      if (this._device === device) this._device = null; // next time, the chooser
      throw toHubError(e);
    }
  }

  _detach() {
    this._char?.removeEventListener("characteristicvaluechanged", this._onNotify);
    this._char = null;
  }

  _gattDisconnected() {
    if (this._closing) return;
    this._lost();
  }

  // The link is gone (or we stopped believing in it). Also close our end, so a hub
  // that is merely stuck starts advertising again and the next connect() is fresh.
  _lost() {
    if (!this.connected) return;
    super._lost();
    this._detach();
    try {
      this._device?.gatt?.disconnect();
    } catch {
      // already gone
    }
  }

  async disconnect() {
    this._closing = true;
    const device = this._device;
    this._device = null; // asked to disconnect: the next connect() opens the chooser
    this._detach();
    this.connected = false;
    this.running = false;
    this._partial = EMPTY;
    if (!device) return;
    device.removeEventListener("gattserverdisconnected", this._onGattDisconnected);
    try {
      device.gatt.disconnect();
    } catch {
      // already gone
    }
  }

  // --- what the hub says --------------------------------------------------------

  _notified(value) {
    try {
      const event = P.parseEvent(value);
      if (event.type === "status") {
        if (event.selectedSlot !== null) this._selectedSlot = event.selectedSlot;
        this._setRunning(event.running);
      } else if (event.type === "stdout") {
        this._stdout(event.data);
      }
      // anything else is from a newer profile and not for us
    } catch (e) {
      console.error("could not read a message from the hub:", e);
    }
  }

  // --- talking to the hub -------------------------------------------------------

  // Web Bluetooth refuses a second operation while one is still going, so every
  // operation waits its turn in this one queue. `fn` may make several writes (all of
  // one line of text, or a whole upload): nothing else gets in between them.
  _serial(fn) {
    const result = this._tail.then(() => {
      this._requireConnected();
      return fn();
    });
    this._tail = result.catch(() => {});
    return result;
  }

  // One write, "with response": the hub confirms each one, so we know it arrived
  // before sending the next. Only call this from inside _serial().
  async _gattWrite(bytes) {
    this._requireConnected();
    try {
      await this._withTimeout(this._char.writeValueWithResponse(bytes), this._timeouts.write);
    } catch (e) {
      if (e instanceof HubError) throw e;
      // The browser refused the write. Mostly that means the link just dropped; if it
      // hasn't, the hub said no to something it should have taken, and we can't
      // trust where it is up to either. Treat both as a lost hub: reconnecting is a
      // clean start.
      const linkUp = Boolean(this._device?.gatt?.connected);
      this._lost();
      throw linkUp
        ? new HubError("timeout", "The hub didn't take the command.", { cause: e })
        : new HubError("not-connected", "Lost the hub.", { cause: e });
    }
  }

  async stop() {
    this._requireConnected();
    await this._serial(() => this._gattWrite(P.stopCommand()));
  }

  async writeLine(text) {
    this._requireConnected();
    const bytes = new TextEncoder().encode(String(text) + "\n");
    // One byte of every write is the command, so a piece of text is one shorter than
    // the biggest write the hub takes.
    await this._serial(async () => {
      for (const piece of P.chunks(bytes, this._caps.maxWriteSize - 1)) {
        await this._gattWrite(P.stdinCommand(piece));
      }
    });
  }

  async run(source) {
    this._requireConnected();
    await this.halt();
    const program = await compileForHub(source);
    if (program.length > this._caps.maxProgramSize) {
      throw new HubError(
        "too-big",
        `The program is ${program.length} bytes and this hub has room for ${this._caps.maxProgramSize}.`,
      );
    }
    this._requireConnected(); // compiling takes a moment: the hub may have gone meanwhile
    await this._withTimeout(
      this._serial(() => this._upload(program)),
      this._timeouts.upload,
      "The hub stopped answering while the program was being sent.",
    );
  }

  // The same steps, in the same order, as pybricksdev's download_user_program() and
  // start_user_program().
  async _upload(program) {
    // Size 0 first: if the link drops half way, the hub knows there is no program
    // rather than running half of one.
    this._emit("progress", 0);
    await this._gattWrite(P.metaCommand(0));
    // Each piece leaves room for the command byte and the 4-byte offset.
    const pieceSize = this._caps.maxWriteSize - 5;
    let offset = 0;
    for (const piece of P.chunks(program, pieceSize)) {
      await this._gattWrite(P.writeRamCommand(offset, piece));
      offset += piece.length;
      this._emit("progress", offset / program.length);
    }
    // The real size: "the program is all there".
    await this._gattWrite(P.metaCommand(program.length));
    this._partial = EMPTY;
    // Hubs with slots (profile 1.5+) start the slot picked on the hub, as pybricksdev
    // does; other hubs get the one-byte start command.
    const slot = this._caps.slots > 0 ? (this._selectedSlot ?? 0) : null;
    await this._gattWrite(P.startCommand(slot));
  }
}

// Anything the browser threw while connecting, as one of our error codes.
function toHubError(e) {
  if (e instanceof HubError) return e;
  // A hub without the Pybricks or Device Information service isn't running Pybricks.
  if (e?.name === "NotFoundError") {
    return new HubError("firmware", "That hub isn't running Pybricks firmware. Install it from code.pybricks.com.", {
      cause: e,
    });
  }
  return new HubError("timeout", "Couldn't connect to the hub. Turn it off and on, then try again.", { cause: e });
}
