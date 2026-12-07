// WebBluetoothHub against a pretend navigator.bluetooth that behaves like a Pybricks
// hub: it answers reads, takes writes, and sends status reports and printed text as
// notifications. There is no real Bluetooth here; these tests pin down every byte
// and every step so a real hub only has to confirm them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { WebBluetoothHub } from "../../web/js/hub/ble.js";
import { compileProgram } from "../../web/js/hub/compiler.js";
import { HubError } from "../../web/js/hub/errors.js";
import * as P from "../../web/js/hub/protocol.js";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const FAST = { write: 150, connect: 400, reconnect: 150, upload: 3000 };

function caps({ maxWriteSize = 158, flags = 6, maxProgramSize = 258048, slots = null } = {}) {
  const out = new Uint8Array(slots === null ? 10 : 11);
  const view = new DataView(out.buffer);
  view.setUint16(0, maxWriteSize, true);
  view.setUint32(2, flags, true);
  view.setUint32(6, maxProgramSize, true);
  if (slots !== null) out[10] = slots;
  return out;
}

// A pretend Bluetooth with one pretend hub in range.
function mockBluetooth({ profile = "1.5.0", capabilities = caps({ slots: 5 }), name = "Capybara", hasPybricks = true } = {}) {
  const m = {
    log: [], // every GATT operation, in order
    writes: [], // every command written, as arrays
    inFlight: 0,
    maxInFlight: 0,
    requests: [], // what requestDevice() was asked for
    available: true,
    cancel: null, // an error for requestDevice() to throw
    running: false,
    selectedSlot: 2,
    notifying: false,
    hangWrites: false, // writes never finish (a hub that went silent)
    hangConnect: false,
    failConnect: false,
    connects: 0,
    stdin: [],
  };

  // Every GATT operation goes through here, so overlap is counted.
  const op = async (what, fn) => {
    m.inFlight++;
    m.maxInFlight = Math.max(m.maxInFlight, m.inFlight);
    m.log.push(what);
    try {
      await tick(1);
      return await fn();
    } finally {
      m.inFlight--;
    }
  };
  const hang = () => new Promise(() => {});
  const view = (bytes) => new DataView(Uint8Array.from(bytes).buffer);

  class Char extends EventTarget {
    constructor(uuid, value) {
      super();
      this.uuid = uuid;
      this._value = value;
      this.value = null;
    }
    readValue() {
      return op(`read ${this.uuid}`, () => view(this._value));
    }
    writeValueWithResponse(data) {
      const bytes = Array.from(new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength));
      if (m.hangWrites) {
        m.log.push("write (hangs)");
        m.inFlight++;
        m.maxInFlight = Math.max(m.maxInFlight, m.inFlight);
        return hang();
      }
      return op("write", () => {
        if (!device.gatt.connected) throw new DOMException("GATT Server is disconnected.", "NetworkError");
        m.writes.push(bytes);
        m.hubTakes(bytes);
      });
    }
    startNotifications() {
      return op("startNotifications", () => {
        m.notifying = true;
        setTimeout(() => m.sendStatus(), 2); // a hub reports its status when notifications start
        return this;
      });
    }
    stopNotifications() {
      return op("stopNotifications", () => {
        m.notifying = false;
        return this;
      });
    }
  }

  const command = new Char(P.COMMAND_EVENT_CHAR, []);
  const chars = {
    [P.SOFTWARE_REVISION_CHAR]: new Char(P.SOFTWARE_REVISION_CHAR, new TextEncoder().encode(profile)),
    [P.HUB_CAPABILITIES_CHAR]: new Char(P.HUB_CAPABILITIES_CHAR, capabilities),
    [P.COMMAND_EVENT_CHAR]: command,
  };
  const service = (uuid) => ({
    uuid,
    getCharacteristic: (c) =>
      op(`getCharacteristic ${c}`, () => {
        if (!chars[c]) throw new DOMException("No characteristic", "NotFoundError");
        return chars[c];
      }),
  });
  const server = {
    getPrimaryService: (uuid) =>
      op(`getPrimaryService ${uuid}`, () => {
        if (uuid === P.PYBRICKS_SERVICE && !hasPybricks) throw new DOMException("No service", "NotFoundError");
        return service(uuid);
      }),
  };

  const device = new EventTarget();
  device.name = name;
  device.gatt = {
    connected: false,
    connect: () =>
      op("connect", async () => {
        m.connects++;
        if (m.hangConnect) await hang();
        if (m.failConnect) throw new DOMException("Connection failed", "NetworkError");
        device.gatt.connected = true;
        return server;
      }),
    disconnect: () => {
      m.log.push("disconnect");
      if (!device.gatt.connected) return;
      device.gatt.connected = false;
      m.notifying = false;
      // Chrome fires this even when the page asked for the disconnect.
      setTimeout(() => device.dispatchEvent(new Event("gattserverdisconnected")), 1);
    },
  };
  m.device = device;

  m.notify = (bytes) => {
    if (!m.notifying) return;
    command.value = view(bytes);
    command.dispatchEvent(new Event("characteristicvaluechanged"));
  };
  m.sendStatus = () => {
    const flags = m.running ? P.STATUS_PROGRAM_RUNNING : 0;
    const base = [0, flags & 0xff, 0, 0, 0];
    m.notify(profile.startsWith("1.5") ? [...base, m.running ? m.selectedSlot : 0, m.selectedSlot] : base);
  };
  m.print = (text) => m.notify([1, ...new TextEncoder().encode(text)]);
  // What the pretend hub does with each command.
  m.hubTakes = (bytes) => {
    if (bytes[0] === 0 && m.running) {
      setTimeout(() => {
        m.running = false;
        m.sendStatus();
      }, 5);
    } else if (bytes[0] === 1) {
      setTimeout(() => {
        m.running = true;
        m.sendStatus();
      }, 5);
    } else if (bytes[0] === 6) {
      m.stdin.push(...bytes.slice(1));
    }
  };
  // The link drops by itself (hub switched off).
  m.drop = () => {
    device.gatt.connected = false;
    m.notifying = false;
    device.dispatchEvent(new Event("gattserverdisconnected"));
  };

  m.bluetooth = {
    getAvailability: async () => m.available,
    requestDevice: async (options) => {
      m.requests.push(options);
      await tick(1);
      if (m.cancel) throw m.cancel;
      return device;
    },
  };
  return m;
}

function newHub(m, extra = {}) {
  const hub = new WebBluetoothHub({ bluetooth: m?.bluetooth ?? null, settleMs: 0, timeouts: FAST, ...extra });
  const events = { line: [], running: [], progress: [], disconnect: 0 };
  hub.on("line", (l) => events.line.push(l));
  hub.on("running", (r) => events.running.push(r));
  hub.on("progress", (p) => events.progress.push(p));
  hub.on("disconnect", () => events.disconnect++);
  return { hub, events };
}

const isCode = (code) => (e) => e instanceof HubError && e.code === code;
const SOURCE = "from pybricks.tools import wait\nfor i in range(20):\n    print('line', i)\n    wait(10)\n";

// --- connecting ---------------------------------------------------------------------

test("connect: chooser filters, version, capabilities, notifications the Pybricks Code way", async () => {
  const m = mockBluetooth();
  const { hub } = newHub(m);
  assert.equal(hub.isFake, false);
  assert.equal(hub.name, "");
  await hub.connect();
  assert.equal(hub.connected, true);
  assert.equal(hub.name, "Capybara");
  assert.deepEqual(m.requests, [P.REQUEST_OPTIONS]);
  assert.deepEqual(hub._caps, { maxWriteSize: 158, flags: 6, maxProgramSize: 258048, slots: 5 });
  const order = m.log.filter((x) => /connect|read|Notifications/.test(x));
  assert.deepEqual(order, [
    "connect",
    `read ${P.SOFTWARE_REVISION_CHAR}`,
    `read ${P.HUB_CAPABILITIES_CHAR}`,
    "stopNotifications",
    "startNotifications",
  ]);
  assert.equal(m.maxInFlight, 1);
  await hub.connect(); // already connected: nothing happens
  assert.equal(m.requests.length, 1);
});

test("connect waits for the settle delay after gatt.connect()", async () => {
  const m = mockBluetooth();
  const { hub } = newHub(m, { settleMs: 80 });
  const started = Date.now();
  await hub.connect();
  assert.ok(Date.now() - started >= 75);
});

for (const profile of ["1.2.0", "1.0.0", "2.0.0", "garbage"]) {
  test(`firmware gate: profile ${profile} is turned away and the link closed`, async () => {
    const m = mockBluetooth({ profile, capabilities: caps() });
    const { hub, events } = newHub(m);
    await assert.rejects(hub.connect(), isCode("firmware"));
    assert.equal(hub.connected, false);
    assert.equal(m.device.gatt.connected, false);
    await tick(5);
    assert.equal(events.disconnect, 0); // it never was connected
  });
}

test("firmware: a hub without the Pybricks service", async () => {
  const m = mockBluetooth({ hasPybricks: false });
  const { hub } = newHub(m);
  await assert.rejects(hub.connect(), isCode("firmware"));
});

test("profile 1.3.0 is the oldest accepted", async () => {
  const m = mockBluetooth({ profile: "1.3.0", capabilities: caps() });
  const { hub } = newHub(m);
  await hub.connect();
  assert.equal(hub.connected, true);
});

test("chooser closed -> cancelled", async () => {
  const m = mockBluetooth();
  m.cancel = new DOMException("User cancelled the requestDevice() chooser.", "NotFoundError");
  const { hub } = newHub(m);
  await assert.rejects(hub.connect(), isCode("cancelled"));
  assert.equal(hub.connected, false);
});

test("no Web Bluetooth -> unsupported; Bluetooth off -> unsupported", async () => {
  await assert.rejects(new WebBluetoothHub({ bluetooth: null }).connect(), isCode("unsupported"));
  await assert.rejects(new WebBluetoothHub({ bluetooth: undefined }).connect(), isCode("unsupported"));
  const m = mockBluetooth();
  m.available = false;
  await assert.rejects(newHub(m).hub.connect(), isCode("unsupported"));
  assert.equal(m.requests.length, 0);
});

test("a hub that never finishes connecting -> timeout, no disconnect event", async () => {
  const m = mockBluetooth();
  m.hangConnect = true;
  const { hub, events } = newHub(m);
  await assert.rejects(hub.connect(), isCode("timeout"));
  assert.equal(hub.connected, false);
  assert.equal(events.disconnect, 0);
});

test("calls before connect() -> not-connected", async () => {
  const { hub } = newHub(mockBluetooth());
  await assert.rejects(hub.run(SOURCE), isCode("not-connected"));
  await assert.rejects(hub.stop(), isCode("not-connected"));
  await assert.rejects(hub.halt(), isCode("not-connected"));
  await assert.rejects(hub.writeLine("F 10"), isCode("not-connected"));
});

// --- the link dropping ---------------------------------------------------------------

test("a dropped link emits disconnect once; our own disconnect() emits nothing", async () => {
  const m = mockBluetooth();
  const { hub, events } = newHub(m);
  await hub.connect();
  await tick(10);
  m.drop();
  assert.equal(events.disconnect, 1);
  assert.equal(hub.connected, false);
  await assert.rejects(hub.writeLine("x"), isCode("not-connected"));

  const second = mockBluetooth();
  const b = newHub(second);
  await b.hub.connect();
  await b.hub.disconnect();
  await tick(10);
  assert.equal(b.events.disconnect, 0);
  assert.equal(second.device.gatt.connected, false);
});

test("after a drop, connect() reconnects to the same hub without the chooser", async () => {
  const m = mockBluetooth();
  const { hub } = newHub(m);
  await hub.connect();
  m.drop();
  await hub.connect();
  assert.equal(hub.connected, true);
  assert.equal(m.requests.length, 1); // the chooser opened only the first time
  assert.equal(m.connects, 2);
});

test("if reconnecting directly fails, the chooser opens", async () => {
  const m = mockBluetooth();
  const { hub } = newHub(m);
  await hub.connect();
  m.drop();
  m.failConnect = true;
  // The chooser hands back the same hub, which now connects fine.
  const request = m.bluetooth.requestDevice;
  m.bluetooth.requestDevice = async (o) => {
    m.failConnect = false;
    return request(o);
  };
  await hub.connect();
  assert.equal(hub.connected, true);
  assert.equal(m.requests.length, 2);
});

test("after disconnect(), connect() opens the chooser again", async () => {
  const m = mockBluetooth();
  const { hub } = newHub(m);
  await hub.connect();
  await hub.disconnect();
  await hub.connect();
  assert.equal(m.requests.length, 2);
});

test("a hung write -> timeout, exactly one disconnect, later calls not-connected", async () => {
  const m = mockBluetooth();
  const { hub, events } = newHub(m);
  await hub.connect();
  m.hangWrites = true;
  const first = hub.writeLine("F 10");
  const second = hub.writeLine("F 20"); // queued behind the hung one
  await assert.rejects(first, isCode("timeout"));
  await assert.rejects(second, isCode("not-connected"));
  assert.equal(events.disconnect, 1);
  assert.equal(hub.connected, false);
  assert.equal(hub.running, false);
  await assert.rejects(hub.stop(), isCode("not-connected"));
  await tick(10);
  assert.equal(events.disconnect, 1);
});

// --- what the hub says -------------------------------------------------------------------

test("running follows status bit 6 and is only emitted on change; stdout becomes lines", async () => {
  const m = mockBluetooth();
  const { hub, events } = newHub(m);
  await hub.connect();
  await tick(10);
  assert.deepEqual(events.running, []); // the first report said "not running": no change
  m.running = true;
  m.sendStatus();
  m.sendStatus();
  m.print("DEBUG RE");
  m.print("ADY\r\nAT 1 ");
  m.print("2 3 4\n");
  m.running = false;
  m.sendStatus();
  assert.deepEqual(events.running, [true, false]);
  assert.deepEqual(events.line, ["DEBUG READY", "AT 1 2 3 4"]);
});

// --- running programs --------------------------------------------------------------------

function uploaded(writes) {
  // Put the program back together from the WRITE_USER_RAM commands.
  const parts = writes.filter((w) => w[0] === 4);
  const offsets = parts.map((w) => new DataView(Uint8Array.from(w).buffer).getUint32(1, true));
  const data = parts.flatMap((w) => w.slice(5));
  return { parts, offsets, data };
}

test("upload: meta 0, pieces of maxWriteSize-5 at the right offsets, meta size, start slot", async () => {
  const m = mockBluetooth({ capabilities: caps({ maxWriteSize: 23, slots: 5 }) });
  const { hub, events } = newHub(m);
  await hub.connect();
  await tick(10);
  const program = await compileProgram(SOURCE);
  await hub.run(SOURCE);

  const w = m.writes;
  assert.deepEqual(w[0], [3, 0, 0, 0, 0]);
  const { parts, offsets, data } = uploaded(w);
  assert.equal(parts.length, Math.ceil(program.length / 18));
  assert.ok(parts.slice(0, -1).every((p) => p.length === 23)); // 5 header bytes + 18
  assert.deepEqual(
    offsets,
    parts.map((_, i) => i * 18),
  );
  assert.deepEqual(data, Array.from(program));
  assert.deepEqual(w.at(-2), Array.from(P.metaCommand(program.length)));
  assert.deepEqual(w.at(-1), [1, 2]); // the slot from the status report
  assert.equal(w.length, parts.length + 3);

  assert.equal(events.progress[0], 0);
  assert.equal(events.progress.at(-1), 1);
  assert.ok(events.progress.every((p, i) => i === 0 || p >= events.progress[i - 1]));
  await tick(20);
  assert.equal(hub.running, true);
  assert.equal(m.maxInFlight, 1);
});

test("start without slots: the one-byte form", async () => {
  const m = mockBluetooth({ profile: "1.4.0", capabilities: caps({ maxWriteSize: 158 }) });
  const { hub } = newHub(m);
  await hub.connect();
  await hub.run(SOURCE);
  assert.deepEqual(m.writes.at(-1), [1]);
  assert.equal(m.writes.length, 4); // meta 0, one piece, meta size, start
});

test("run() stops the running program first and waits for the hub to say so", async () => {
  const m = mockBluetooth();
  const { hub, events } = newHub(m);
  await hub.connect();
  m.running = true;
  m.sendStatus();
  assert.equal(hub.running, true);
  hub._partial = new TextEncoder().encode("half a li"); // the old program's unfinished line
  await hub.run(SOURCE);
  assert.deepEqual(m.writes[0], [0]); // stop
  assert.deepEqual(m.writes[1], [3, 0, 0, 0, 0]); // only after the hub said it stopped
  assert.deepEqual(events.running.slice(0, 2), [true, false]);
  m.print("ne\nhello\n");
  assert.deepEqual(events.line, ["ne", "hello"]); // the old half line was thrown away
});

test("halt() does nothing when no program runs", async () => {
  const m = mockBluetooth();
  const { hub } = newHub(m);
  await hub.connect();
  await tick(10);
  await hub.halt();
  assert.deepEqual(m.writes, []);
});

test("halt() gives up waiting after ~2 s if the hub never reports stopped", async () => {
  const m = mockBluetooth();
  const { hub } = newHub(m);
  await hub.connect();
  m.running = true;
  m.sendStatus();
  m.hubTakes = () => {}; // this hub ignores stop
  const started = Date.now();
  await hub.halt();
  const took = Date.now() - started;
  assert.ok(took >= 1900 && took < 3000, `took ${took} ms`);
  assert.deepEqual(m.writes, [[0]]);
});

test("stdin is chunked to maxWriteSize - 1", async () => {
  const m = mockBluetooth({ capabilities: caps({ maxWriteSize: 8, slots: 5 }) });
  const { hub } = newHub(m);
  await hub.connect();
  await hub.writeLine("F 123456789");
  assert.deepEqual(
    m.writes,
    [
      [6, ..."F 12345"].map((c) => (typeof c === "string" ? c.charCodeAt(0) : c)),
      [6, ..."6789\n"].map((c) => (typeof c === "string" ? c.charCodeAt(0) : c)),
    ],
  );
  assert.equal(new TextDecoder().decode(Uint8Array.from(m.stdin)), "F 123456789\n");
});

test("two lines written at once arrive whole, one after the other", async () => {
  const m = mockBluetooth({ capabilities: caps({ maxWriteSize: 4, slots: 5 }) });
  const { hub } = newHub(m);
  await hub.connect();
  await Promise.all([hub.writeLine("AAAAAAAA"), hub.writeLine("BBBBBBBB")]);
  assert.equal(new TextDecoder().decode(Uint8Array.from(m.stdin)), "AAAAAAAA\nBBBBBBBB\n");
});

test("operations never overlap, whatever the page asks for at once", async () => {
  const m = mockBluetooth({ capabilities: caps({ maxWriteSize: 20, slots: 5 }) });
  const { hub } = newHub(m);
  await hub.connect();
  await Promise.all([hub.run(SOURCE), hub.writeLine("F 10"), hub.stop(), hub.writeLine("T 90")]);
  assert.equal(m.maxInFlight, 1);
  assert.ok(m.writes.length > 6);
});

test("too big for the hub -> too-big, nothing sent", async () => {
  const m = mockBluetooth({ capabilities: caps({ maxProgramSize: 10, slots: 5 }) });
  const { hub } = newHub(m);
  await hub.connect();
  await assert.rejects(hub.run(SOURCE), isCode("too-big"));
  assert.deepEqual(m.writes, []);
});

test("a program that doesn't compile -> compile, with the compiler's lines", async () => {
  const m = mockBluetooth();
  const { hub } = newHub(m);
  await hub.connect();
  await assert.rejects(hub.run("x = (\n"), (e) => isCode("compile")(e) && e.lines.length > 0 && /line/.test(e.lines.join("\n")));
  assert.deepEqual(m.writes, []);
});

test("the link dropping in the middle of an upload -> rejects, one disconnect", async () => {
  const m = mockBluetooth({ capabilities: caps({ maxWriteSize: 12, slots: 5 }) });
  const { hub, events } = newHub(m);
  await hub.connect();
  const running = hub.run(SOURCE);
  hub.on("progress", (p) => p > 0.3 && m.device.gatt.connected && m.drop());
  await assert.rejects(running, (e) => e instanceof HubError && ["not-connected", "timeout"].includes(e.code));
  assert.equal(events.disconnect, 1);
  assert.ok(!m.writes.some((w) => w[0] === 1)); // never started
});
