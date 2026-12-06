// The bytes a Pybricks hub understands over Bluetooth (the "Pybricks profile"), and
// nothing else: no Bluetooth calls, no timers. Every builder here matches, byte for
// byte, what pybricksdev (the Python tool the terminal app uses) and Pybricks Code
// (the official web editor) send. The tests check them against pybricksdev's own
// struct.pack() output.
//
// Profile reference: https://github.com/pybricks/technical-info/blob/master/pybricks-ble-profile.md

// --- where things live on the hub -------------------------------------------------

// Every Pybricks hub advertises this service, so the browser's chooser can list only
// Pybricks hubs and nothing else nearby.
export const PYBRICKS_SERVICE = "c5f50001-8280-46da-89f4-6d8051e4aeef";
// Commands are written here; events (status, printed text) come back as notifications.
export const COMMAND_EVENT_CHAR = "c5f50002-8280-46da-89f4-6d8051e4aeef";
// Read once after connecting: how big a write may be, how big a program may be, slots.
export const HUB_CAPABILITIES_CHAR = "c5f50003-8280-46da-89f4-6d8051e4aeef";

// The standard Bluetooth "Device Information" service. Its Software Revision string
// is the Pybricks profile version, which tells us what the firmware can do.
export const DEVICE_INFO_SERVICE = "0000180a-0000-1000-8000-00805f9b34fb";
export const FIRMWARE_REVISION_CHAR = "00002a26-0000-1000-8000-00805f9b34fb";
export const SOFTWARE_REVISION_CHAR = "00002a28-0000-1000-8000-00805f9b34fb";

// Older firmware printed through the Nordic UART service. We never use it (we need
// profile 1.3+, which prints through the Pybricks service), but Pybricks Code asks
// for it in the chooser, so we ask for the same set of services.
export const NORDIC_UART_SERVICE = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";

// What navigator.bluetooth.requestDevice() is called with, the same as Pybricks Code.
export const REQUEST_OPTIONS = Object.freeze({
  filters: [{ services: [PYBRICKS_SERVICE] }],
  optionalServices: [PYBRICKS_SERVICE, DEVICE_INFO_SERVICE, NORDIC_UART_SERVICE],
});

// --- commands (computer -> hub) ---------------------------------------------------

export const Command = Object.freeze({
  STOP_USER_PROGRAM: 0,
  START_USER_PROGRAM: 1,
  WRITE_USER_PROGRAM_META: 3,
  WRITE_USER_RAM: 4,
  WRITE_STDIN: 6,
});

// The command byte, then a 32-bit number in "little endian" order (lowest byte first),
// which is how the hub's processor stores numbers.
function withUint32(command, value) {
  const msg = new Uint8Array(5);
  msg[0] = command;
  new DataView(msg.buffer).setUint32(1, value, true);
  return msg;
}

export function stopCommand() {
  return Uint8Array.of(Command.STOP_USER_PROGRAM);
}

// Hubs with program slots (profile 1.5+) want to be told which slot to start. Older
// ones take the command byte alone.
export function startCommand(slot = null) {
  return slot === null || slot === undefined
    ? Uint8Array.of(Command.START_USER_PROGRAM)
    : Uint8Array.of(Command.START_USER_PROGRAM, slot);
}

// The program's size. Size 0 first means "there is no program", so a hub that loses
// the link halfway through an upload never tries to run half a program.
export function metaCommand(size) {
  return withUint32(Command.WRITE_USER_PROGRAM_META, size);
}

// One piece of the program, and where in the hub's memory it goes.
export function writeRamCommand(offset, data) {
  const msg = new Uint8Array(5 + data.length);
  msg[0] = Command.WRITE_USER_RAM;
  new DataView(msg.buffer).setUint32(1, offset, true);
  msg.set(data, 5);
  return msg;
}

// Text typed into the running program, as if on a keyboard (its input()).
export function stdinCommand(data) {
  const msg = new Uint8Array(1 + data.length);
  msg[0] = Command.WRITE_STDIN;
  msg.set(data, 1);
  return msg;
}

// --- events (hub -> computer) -----------------------------------------------------

export const Event = Object.freeze({ STATUS_REPORT: 0, WRITE_STDOUT: 1 });

// Bit 6 of the status flags is on while a user program runs.
export const STATUS_PROGRAM_RUNNING = 1 << 6;

// A Web Bluetooth notification is a DataView, which may be a window into a bigger
// buffer: copy out just its own bytes.
export function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  return new Uint8Array(value);
}

// One notification -> what it says:
//   { type: "status", flags, running, runningProgramId, selectedSlot }
//     (the last two are null on firmware too old to send them)
//   { type: "stdout", data }          bytes the program printed (any length, any split)
//   { type: "unknown", code }         something newer than this file knows about
export function parseEvent(value) {
  const bytes = toBytes(value);
  if (bytes.length === 0) return { type: "unknown", code: null };
  if (bytes[0] === Event.STATUS_REPORT && bytes.length >= 5) {
    const flags = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, true);
    return {
      type: "status",
      flags,
      running: (flags & STATUS_PROGRAM_RUNNING) !== 0,
      runningProgramId: bytes.length >= 6 ? bytes[5] : null, // profile 1.4+
      selectedSlot: bytes.length >= 7 ? bytes[6] : null, // profile 1.5+
    };
  }
  if (bytes[0] === Event.WRITE_STDOUT) return { type: "stdout", data: bytes.slice(1) };
  return { type: "unknown", code: bytes[0] };
}

// --- hub capabilities -------------------------------------------------------------

// Read once after connecting. 10 bytes on profile 1.2-1.4, 11 on 1.5+ (one more byte:
// how many program slots the hub has). pybricksdev decides by the length, as here.
export function parseCapabilities(value) {
  const bytes = toBytes(value);
  if (bytes.length < 10) throw new Error(`hub capabilities too short (${bytes.length} bytes)`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    maxWriteSize: view.getUint16(0, true), // the most bytes one Bluetooth write may carry
    flags: view.getUint32(2, true), // what kinds of program the hub can run
    maxProgramSize: view.getUint32(6, true), // the biggest program it has room for
    slots: bytes.length >= 11 ? bytes[10] : 0, // 0 = this hub has no program slots
  };
}

// --- the profile version ----------------------------------------------------------

// "1.5.0" -> [1, 5, 0]. Anything after the three numbers ("-beta.1") is ignored, which
// counts a beta of 1.3.0 as 1.3.0: close enough to decide what the hub can do.
export function parseVersion(text) {
  const m = /^\s*(\d+)\.(\d+)\.(\d+)/.exec(String(text));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// < 0, 0 or > 0, like a sort comparator.
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

export const MIN_PROFILE = [1, 3, 0]; // Pybricks firmware 3.3: stdin and stdout over this service

// Profile 1.3.0 up to (not including) 2.0.0. A 2.x profile could change the bytes
// above, so it is turned away rather than guessed at.
export function profileSupported(text) {
  const v = parseVersion(text);
  return v !== null && v[0] === 1 && compareVersions(v, MIN_PROFILE) >= 0;
}

// --- helpers ----------------------------------------------------------------------

// [1,2,3,4,5] in pieces of 2 -> [1,2] [3,4] [5]. Bluetooth writes have a size limit,
// so anything longer is sent piece by piece.
export function chunks(bytes, size) {
  if (!(size > 0)) throw new RangeError("chunk size must be at least 1");
  const out = [];
  for (let i = 0; i < bytes.length; i += size) out.push(bytes.subarray(i, i + size));
  return out;
}
