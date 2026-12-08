// The look: which stylesheet draws the app. "classic" (css/app.css, dark and light) or
// "faceplate" (css/faceplate.css, the flat house style, dark only). index.html picks it
// before first paint from ?look= or localStorage (runforge-look); this swaps it while the
// app runs (the settings), without a reload, so a connected hub stays connected.
// A trial: when one look is chosen the other is deleted (DESIGN.md, "Looks").

import { applyTheme } from "./theme.js";

export const LOOK_KEY = "runforge-look";
export const LOOKS = { classic: "css/app.css", faceplate: "css/faceplate.css" };

export function lookNow() {
  return document.documentElement.dataset.look === "faceplate" ? "faceplate" : "classic";
}

export function setLook(look) {
  if (!(look in LOOKS)) look = "classic";
  try {
    window.localStorage.setItem(LOOK_KEY, look);
  } catch {
    // storage switched off: the choice lasts for this visit
  }
  if (look === lookNow()) return look;
  // Load the new sheet next to the old one and drop the old one once it has loaded, so the
  // page is never unstyled in between.
  const old = document.getElementById("look-css");
  const next = document.createElement("link");
  next.rel = "stylesheet";
  next.href = LOOKS[look];
  next.addEventListener("load", () => {
    old?.remove();
    next.id = "look-css";
  });
  (old || document.head.lastChild).after(next);
  document.documentElement.dataset.look = look;
  applyTheme();
  return look;
}
