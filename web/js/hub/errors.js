// The one kind of error a hub hands back. `code` says what went wrong in a word the
// screen can switch on; the message says it in plain words for a person to read.
//
//   unsupported    this browser has no Web Bluetooth (or Bluetooth is switched off)
//   cancelled      the person closed the Bluetooth chooser
//   firmware       not Pybricks firmware, or older than Pybricks 3.3 (profile 1.3.0)
//   timeout        the hub stopped answering; the hub has already sent `disconnect`
//   compile        the program did not compile; `lines` has the compiler's messages
//   too-big        the program is larger than the hub can hold
//   not-connected  called before connect(), or after the link dropped

const MESSAGES = {
  unsupported: "This browser can't use Bluetooth. Try Chrome or Edge on a laptop.",
  cancelled: "No hub was picked.",
  firmware: "That hub needs Pybricks firmware 3.3 or newer.",
  timeout: "The hub stopped answering.",
  compile: "The program has a mistake in it.",
  "too-big": "The program is too big for the hub.",
  "not-connected": "Not connected to a hub.",
};

export class HubError extends Error {
  constructor(code, message = MESSAGES[code] || code, { lines = [], cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "HubError";
    this.code = code;
    this.lines = lines; // only filled for `compile`: what the compiler said, line by line
  }
}
