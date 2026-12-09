// Tiny DOM helpers: build elements without a framework.
//
//   h("button", { class: "big", onclick: go }, "Connect")
//
// Attributes starting with "on" become event listeners; `class`, `style` (a string),
// `dataset` (an object) and everything else become attributes. `false`, `null` and
// `undefined` attributes and children are left out, so conditions read naturally.

export function h(tag, attrs = {}, ...children) {
  const el = tag.startsWith("svg:")
    ? document.createElementNS("http://www.w3.org/2000/svg", tag.slice(4))
    : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "text") el.textContent = value;
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  append(el, children);
  return el;
}

export function svg(tag, attrs = {}, ...children) {
  return h("svg:" + tag, attrs, ...children);
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === false || child === null || child === undefined) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

// Replace an element's children.
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export const $ = (selector, root = document) => root.querySelector(selector);

// Set text only when it changed (keeps screen readers and selections calm).
export function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

// Show or hide with the `hidden` attribute.
export function show(el, visible) {
  if (el.hidden === Boolean(visible)) el.hidden = !visible;
}

// Is the keyboard focus somewhere that types (so single-letter keys must not act)?
export function typing() {
  const el = document.activeElement;
  if (!el) return false;
  return el.matches?.("input, textarea, select, [contenteditable=''], [contenteditable='true']") || false;
}

// Line-art icons, drawn on a 24 x 24 grid with the current text color.
const ICONS = {
  up: "M12 5v14M6 11l6-6 6 6",
  down: "M12 19V5M6 13l6 6 6-6",
  left: "M5 12h14M11 6l-6 6 6 6",
  right: "M19 12H5M13 6l6 6-6 6",
  turnLeft: "M9 4 4 9l5 5M4 9h9a6 6 0 0 1 6 6v5",
  turnRight: "M15 4l5 5-5 5M20 9h-9a6 6 0 0 0-6 6v5",
  gear: "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  note: "M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4",
  check: "M4 12l5 5L20 6",
  play: "M7 4v16l13-8z",
  stepOver: "M5 5v14l9-7zM18 5v14",
  restart: "M4 12a8 8 0 1 0 2.4-5.7M4 4v5h5",
  plus: "M12 5v14M5 12h14",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  stop: "M6 6h12v12H6z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  pause: "M8 5v14M16 5v14",
  pin: "M12 21s-6-6.2-6-11a6 6 0 0 1 12 0c0 4.8-6 11-6 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  menu: "M5 12h.01M12 12h.01M19 12h.01",
  close: "M6 6l12 12M18 6 6 18",
  bluetooth: "M7 7l10 10-5 5V2l5 5L7 17",
  warn: "M12 3 2 21h20zM12 10v5M12 18h.01",
  wifi: "M2 9a15 15 0 0 1 20 0M5 13a10 10 0 0 1 14 0M8.5 16.5a5 5 0 0 1 7 0M12 20h.01",
  hand: "M8 13V5a1.5 1.5 0 0 1 3 0v6M11 11V3.5a1.5 1.5 0 0 1 3 0V11M14 11V5a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-.5a6 6 0 0 1-4.9-2.6L2.4 14a1.5 1.5 0 0 1 2.4-1.8L8 15",
  flag: "M5 21V4M5 4h11l-2 4 2 4H5",
  motor: "M12 12m-7 0a7 7 0 1 0 14 0 7 7 0 1 0-14 0M12 12l4-4M12 5v2M19 12h-2M12 19v-2M5 12h2",
  upload: "M12 16V4M6 10l6-6 6 6M4 20h16",
  download: "M12 4v12M6 10l6 6 6-6M4 20h16",
  file: "M6 2h8l4 4v16H6zM14 2v4h4",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l5 5",
  battery: "M3 7h15v10H3zM21 10v4",
  robot: "M5 8h14v11H5zM9 4h6v4H9zM9 13h.01M15 13h.01",
  speaker: "M4 9h4l5-4v14l-5-4H4zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11",
};

// Glyphs drawn on the house 16 x 16 grid at the house 1.3 line (newer ones go here).
const GLYPHS = {
  // Run as Steps: a path of straight lines with a sharp corner
  pathSharp: "M2.5 13.5h4.5V3.5h6.5",
  // Run as Smooth arcs: the same path with that corner rounded
  pathRound: "M2.5 13.5h1.5a3 3 0 0 0 3-3V6.5a3 3 0 0 1 3-3h3.5",
};

export function icon(name, size = 24) {
  if (GLYPHS[name]) {
    return svg(
      "svg",
      { class: "icon g16", width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": "true", focusable: "false" },
      svg("path", { d: GLYPHS[name], fill: "none", stroke: "currentColor", "stroke-width": 1.3, "stroke-linecap": "round", "stroke-linejoin": "round" }),
    );
  }
  return svg(
    "svg",
    { class: "icon", width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" },
    svg("path", { d: ICONS[name] || "", fill: "none", stroke: "currentColor", "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round" }),
  );
}

// Save text as a file (a download), with a name.
export function download(name, text, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h("a", { href: url, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// Ask for a file; resolves with its text, or null when nothing was picked.
export function pickFile(accept = ".json,application/json") {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept, hidden: true });
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      input.remove();
      resolve(file ? await file.text() : null);
    });
    input.addEventListener("cancel", () => {
      input.remove();
      resolve(null);
    });
    document.body.append(input);
    input.click();
  });
}
