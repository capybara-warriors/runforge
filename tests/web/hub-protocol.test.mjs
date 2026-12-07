// The bytes sent to and read from a hub. Every expected array below is what
// pybricksdev's struct.pack() calls produce for the same values (worked out with
// pybricksdev itself), so the web app sends exactly what the terminal app sends.

import assert from "node:assert/strict";
import { test } from "node:test";
import { HubBase } from "../../web/js/hub/base.js";
import { HubError } from "../../web/js/hub/errors.js";
import * as P from "../../web/js/hub/protocol.js";

const arr = (u8) => Array.from(u8);

test("service and characteristic UUIDs", () => {
  assert.equal(P.PYBRICKS_SERVICE, "c5f50001-8280-46da-89f4-6d8051e4aeef");
  assert.equal(P.COMMAND_EVENT_CHAR, "c5f50002-8280-46da-89f4-6d8051e4aeef");
  assert.equal(P.HUB_CAPABILITIES_CHAR, "c5f50003-8280-46da-89f4-6d8051e4aeef");
  assert.equal(P.DEVICE_INFO_SERVICE, "0000180a-0000-1000-8000-00805f9b34fb");
  assert.equal(P.SOFTWARE_REVISION_CHAR, "00002a28-0000-1000-8000-00805f9b34fb");
  assert.deepEqual(P.REQUEST_OPTIONS.filters, [{ services: [P.PYBRICKS_SERVICE] }]);
  assert.deepEqual(P.REQUEST_OPTIONS.optionalServices, [
    P.PYBRICKS_SERVICE,
    P.DEVICE_INFO_SERVICE,
    "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
  ]);
});

test("commands match pybricksdev's struct.pack", () => {
  assert.deepEqual(arr(P.stopCommand()), [0]); // pack("<B", STOP_USER_PROGRAM)
  assert.deepEqual(arr(P.startCommand()), [1]); // pack("<B", START_USER_PROGRAM)
  assert.deepEqual(arr(P.startCommand(null)), [1]);
  assert.deepEqual(arr(P.startCommand(0)), [1, 0]); // pack("<BB", START_USER_PROGRAM, 0)
  assert.deepEqual(arr(P.startCommand(2)), [1, 2]);
  assert.deepEqual(arr(P.metaCommand(0)), [3, 0, 0, 0, 0]); // pack("<BI", 3, 0)
  assert.deepEqual(arr(P.metaCommand(1234)), [3, 210, 4, 0, 0]);
  assert.deepEqual(arr(P.metaCommand(70000)), [3, 112, 17, 1, 0]);
  // pack("<BI3s", 4, offset, b"\x09\x08\x07")
  assert.deepEqual(arr(P.writeRamCommand(0x01020304, Uint8Array.of(9, 8, 7))), [4, 4, 3, 2, 1, 9, 8, 7]);
  assert.deepEqual(arr(P.writeRamCommand(507, Uint8Array.of(9, 8, 7))), [4, 251, 1, 0, 0, 9, 8, 7]);
  // bytes([WRITE_STDIN]) + b"F 10\n"
  assert.deepEqual(arr(P.stdinCommand(new TextEncoder().encode("F 10\n"))), [6, 70, 32, 49, 48, 10]);
});

test("status reports: old, 1.4 and 1.5 forms", () => {
  const old = P.parseEvent(Uint8Array.of(0, 0x40, 0, 0, 0));
  assert.deepEqual(old, { type: "status", flags: 0x40, running: true, runningProgramId: null, selectedSlot: null });
  const stopped = P.parseEvent(Uint8Array.of(0, 0x08, 0x02, 0, 0, 0x00));
  assert.equal(stopped.running, false);
  assert.equal(stopped.flags, 0x208);
  assert.equal(stopped.runningProgramId, 0);
  assert.equal(stopped.selectedSlot, null);
  const v15 = P.parseEvent(Uint8Array.of(0, 0x48, 0, 0, 0, 5, 2));
  assert.deepEqual(v15, { type: "status", flags: 0x48, running: true, runningProgramId: 5, selectedSlot: 2 });
});

test("a DataView window into a bigger buffer is read from its own offset", () => {
  const big = Uint8Array.of(99, 99, 1, 104, 105, 99);
  const view = new DataView(big.buffer, 2, 3);
  assert.deepEqual(P.parseEvent(view), { type: "stdout", data: Uint8Array.of(104, 105) });
  assert.equal(P.parseEvent(Uint8Array.of(7, 1)).type, "unknown");
  assert.equal(P.parseEvent(new Uint8Array(0)).type, "unknown");
});

test("hub capabilities: the 10-byte (profile 1.2-1.4) and 11-byte (1.5) forms", () => {
  // pack("<HII", 158, 6, 258048)
  const c10 = Uint8Array.of(158, 0, 6, 0, 0, 0, 0, 240, 3, 0);
  assert.deepEqual(P.parseCapabilities(c10), { maxWriteSize: 158, flags: 6, maxProgramSize: 258048, slots: 0 });
  // pack("<HIIB", 512, 38, 261632, 5)
  const c11 = Uint8Array.of(0, 2, 38, 0, 0, 0, 0, 254, 3, 0, 5);
  assert.deepEqual(P.parseCapabilities(c11), { maxWriteSize: 512, flags: 38, maxProgramSize: 261632, slots: 5 });
  assert.throws(() => P.parseCapabilities(Uint8Array.of(1, 2, 3)));
});

test("profile versions: 1.3.0 up to, not including, 2.0.0", () => {
  assert.deepEqual(P.parseVersion("1.5.0"), [1, 5, 0]);
  assert.deepEqual(P.parseVersion("1.4.0-beta.1"), [1, 4, 0]);
  assert.equal(P.parseVersion("pybricks"), null);
  assert.ok(P.compareVersions([1, 10, 0], [1, 9, 9]) > 0); // numbers, not text
  assert.equal(P.compareVersions([1, 3, 0], [1, 3, 0]), 0);
  for (const ok of ["1.3.0", "1.3.1", "1.4.0", "1.5.0", "1.10.0"]) assert.ok(P.profileSupported(ok), ok);
  for (const no of ["1.2.0", "1.2.9", "1.0.0", "0.9.0", "2.0.0", "", "junk"]) assert.ok(!P.profileSupported(no), no);
});

test("chunks", () => {
  const data = Uint8Array.of(1, 2, 3, 4, 5);
  assert.deepEqual(P.chunks(data, 2).map(arr), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(P.chunks(data, 5).map(arr), [[1, 2, 3, 4, 5]]);
  assert.deepEqual(P.chunks(new Uint8Array(0), 3), []);
  assert.throws(() => P.chunks(data, 0));
});

// --- the line splitter (shared by both hubs) ---------------------------------------

function lineHub() {
  const hub = new HubBase();
  const lines = [];
  hub.on("line", (l) => lines.push(l));
  return { hub, lines, feed: (...parts) => parts.forEach((p) => hub._stdout(typeof p === "string" ? new TextEncoder().encode(p) : p)) };
}

test("lines split across chunk boundaries, \\r\\n and \\n both work", () => {
  const { lines, feed } = lineHub();
  feed("CALI", "BRATING\r\nBAT 79", "00\nDEBUG", " READY\n", "\n", "AT 1 2.5 0 0\r", "\n");
  assert.deepEqual(lines, ["CALIBRATING", "BAT 7900", "DEBUG READY", "", "AT 1 2.5 0 0"]);
});

test("a letter split between two chunks comes out whole; bad bytes don't stop the next line", () => {
  const { lines, feed } = lineHub();
  const degree = new TextEncoder().encode("90°\n"); // ° is two bytes: 0xC2 0xB0
  feed(degree.slice(0, 3), degree.slice(3));
  feed(Uint8Array.of(0xff, 0x41, 10), "next\n");
  assert.deepEqual(lines, ["90°", "�A", "next"]);
});

test("a listener that throws doesn't break the hub or the other listeners", (t) => {
  t.mock.method(console, "error", () => {});
  const { hub, lines, feed } = lineHub();
  hub.on("line", () => {
    throw new Error("listener bug");
  });
  const after = [];
  hub.on("line", (l) => after.push(l));
  feed("one\ntwo\n");
  assert.deepEqual(lines, ["one", "two"]);
  assert.deepEqual(after, ["one", "two"]);
});

test("on() returns an unsubscribe function", () => {
  const { hub, lines, feed } = lineHub();
  const got = [];
  const off = hub.on("line", (l) => got.push(l));
  feed("a\n");
  off();
  feed("b\n");
  assert.deepEqual(got, ["a"]);
  assert.deepEqual(lines, ["a", "b"]);
});

test("withTimeout marks the hub lost, emits disconnect once, rejects with timeout", async () => {
  const hub = new HubBase();
  hub.connected = true;
  hub.running = true;
  let drops = 0;
  hub.on("disconnect", () => drops++);
  const never = new Promise(() => {});
  await assert.rejects(hub._withTimeout(never, 10), (e) => e instanceof HubError && e.code === "timeout");
  await assert.rejects(hub._withTimeout(never, 10), (e) => e.code === "timeout");
  assert.equal(drops, 1);
  assert.equal(hub.connected, false);
  assert.equal(hub.running, false);
  assert.equal(await hub._withTimeout(Promise.resolve(5), 10), 5);
});
