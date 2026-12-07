// The hub as the Session sees it: the same hub, with a gate in front of its events.
//
// Why: the setup (onboarding, or "find motors again" from the settings) runs its own
// program on the same Bluetooth link, through SetupProbe. The Session listens to every
// line the hub prints and would take the setup program's "PORTS ABCD", "OK" and
// "AT 500 0" as errors, or as a jog. While the gate is closed, the Session hears
// nothing (except a dropped link, which it must know about); the setup has the hub to
// itself. Opening the gate hands the hub back.

const ALWAYS = new Set(["disconnect"]);

export class HubGate {
  constructor(hub) {
    this.hub = hub;
    this.closed = false;
    this.lastConnectError = null; // the last connect() failure, with the hub's own message
    // Called with the hub's name once it is connected, before the Session sends its
    // program: main.js asks there whether a hub with a new name is the same robot. It
    // may throw a HubError to stop the connect.
    this.check = null;
  }

  get isFake() {
    return this.hub.isFake;
  }
  get name() {
    return this.hub.name;
  }
  get connected() {
    return this.hub.connected;
  }
  get running() {
    return this.hub.running;
  }

  on(type, fn) {
    return this.hub.on(type, (arg) => {
      if (!this.closed || ALWAYS.has(type)) fn(arg);
    });
  }

  async connect() {
    this.lastConnectError = null;
    try {
      const result = await this.hub.connect();
      if (this.check) await this.check(this.hub.name);
      return result;
    } catch (e) {
      this.lastConnectError = e;
      throw e;
    }
  }

  disconnect() {
    return this.hub.disconnect();
  }
  halt() {
    return this.hub.halt();
  }
  run(source) {
    return this.hub.run(source);
  }
  stop() {
    return this.hub.stop();
  }
  writeLine(text) {
    return this.hub.writeLine(text);
  }
}
