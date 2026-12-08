// The state banner: one big word with an icon, always visible, readable from across a
// table. Its color backs the word up (red = hands off / lost, green = ready / done,
// amber = stopped / motor keys); the word and the icon say it on their own too.

import { h, icon, setText, show } from "./dom.js";

// callout -> [tone, word, icon, spinner?]
const LOOKS = {
  CONNECT: ["idle", "CONNECT", "bluetooth", false],
  SEARCHING: ["wait", "CONNECTING", "bluetooth", true],
  UPLOADING: ["wait", "SENDING", "upload", true],
  "HANDS OFF": ["red", "HANDS OFF", "hand", true],
  DRIVE: ["green", "DRIVE", "robot", false],
  MOTOR: ["amber", "MOTOR KEYS", "motor", false],
  READY: ["green", "READY", "check", false],
  DRIVING: ["blue", "DRIVING", "play", true],
  PAUSED: ["green", "PAUSED", "pause", false],
  DONE: ["green", "DONE", "flag", false],
  STOPPED: ["amber", "STOPPED", "stop", false],
  "CARRY BACK": ["amber", "CARRY BACK", "hand", false], // Finish: the robot let go, to be carried to the launch spot
  LOST: ["red", "LOST", "warn", false],
};

export class Banner {
  constructor(root, { onConnect, onReconnect }) {
    this.root = root;
    this.icon = h("div", { class: "banner-icon" });
    this.word = h("div", { class: "banner-word" });
    this.message = h("div", { class: "banner-message" });
    this.progress = h("div", { class: "banner-progress", role: "progressbar", "aria-label": "Sending the program", "aria-valuemin": "0", "aria-valuemax": "100" }, h("div", { class: "banner-progress-fill" }));
    this.connectBtn = h("button", { type: "button", class: "btn banner-btn", "data-action": "connect", onclick: onConnect }, icon("bluetooth"), "Connect");
    this.reconnectBtn = h("button", { type: "button", class: "btn banner-btn", "data-action": "reconnect", onclick: onReconnect }, icon("bluetooth"), "Reconnect");
    this.battery = h(
      "div",
      { class: "battery", title: "Hub battery" },
      h("div", { class: "battery-shell" }, h("div", { class: "battery-fill" })),
      h("span", { class: "battery-text" }),
    );
    // The live region is just the word and message, so a screen reader hears what changed.
    this.live = h("div", { class: "banner-text", "aria-live": "polite", "aria-atomic": "true" }, this.word, this.message);
    root.append(this.icon, this.live, this.progress, this.connectBtn, this.reconnectBtn, this.battery);
    this._iconName = "";
  }

  render(state) {
    const callout = state.callout in LOOKS ? state.callout : state.phase === "lost" ? "LOST" : state.callout ? String(state.callout) : "CONNECT";
    // A word this screen doesn't know yet still shows, in the calm colour.
    const [tone, word, iconName, spins] = LOOKS[callout] || ["idle", callout, "robot", false];
    this.root.dataset.tone = tone;
    this.root.dataset.callout = callout;
    this.root.classList.toggle("spinning", spins);
    if (iconName !== this._iconName) {
      this._iconName = iconName;
      this.icon.replaceChildren(icon(iconName, 40), h("span", { class: "spinner", "aria-hidden": "true" }));
    }
    setText(this.word, word);
    setText(this.message, state.message || "");
    const uploading = state.phase === "uploading";
    show(this.progress, uploading);
    if (uploading) {
      const pct = Math.round((state.uploadProgress || 0) * 100);
      this.progress.firstChild.style.width = `${pct}%`;
      this.progress.setAttribute("aria-valuenow", String(pct));
    }
    show(this.connectBtn, state.phase === "disconnected");
    show(this.reconnectBtn, state.phase === "lost");
    const bat = state.battery;
    show(this.battery, Boolean(bat));
    if (bat) {
      this.battery.dataset.level = bat.level;
      this.battery.querySelector(".battery-fill").style.width = `${bat.percent}%`;
      setText(this.battery.querySelector(".battery-text"), `${bat.percent}%`);
      this.battery.title = `Hub battery: ${bat.percent}% (${(bat.mv / 1000).toFixed(2)} V)${bat.level === "critical" ? ": charge it soon" : ""}`;
    }
  }
}
