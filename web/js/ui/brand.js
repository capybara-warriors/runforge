// The team's logo and the RunForge wordmark: the welcome screen and the top bar use the
// same two, so the app has one look. The logo is the team's watercolor capybara on a
// round cream badge (img/logo-*.webp; how they were made is in DESIGN.md), and the
// wordmark is plain text in the UI typeface.

import { h } from "./dom.js";

// The logo as an <img>: size is the CSS size in px; the file is picked to stay sharp.
export function logo(size, { alt = "The Capybara Warriors logo", className = "logo" } = {}) {
  const src = size > 64 ? "img/logo-512.webp" : "img/logo-128.webp";
  return h("img", { class: className, src, width: size, height: size, alt, decoding: "async", draggable: "false" });
}

export function wordmark(className = "wordmark") {
  return h("span", { class: className }, "RunForge");
}

// The top bar's left side: logo, wordmark, the team's name small, and the robot's name.
export function brandContent(team, robotName) {
  return [
    logo(40, { className: "logo brand-logo" }),
    h("div", { class: "brand-words" }, wordmark(), team && h("span", { class: "brand-team" }, team)),
    h("div", { class: "brand-robot", "data-value": "robot-name", title: "The robot" }, robotName),
  ];
}
