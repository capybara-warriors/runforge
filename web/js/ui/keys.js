// The keyboard. Every key is ignored while the focus is in a text box or menu, while a
// dialog is open (Esc closes dialogs; the browser does that) and during the setup.

import { typing } from "./dom.js";

const ARROWS = { ArrowUp: "forward", ArrowDown: "back", ArrowLeft: "left", ArrowRight: "right" };

// app: { blocked(), move(dir), light(dir, on), stepBy(d), setStep(i), undo(), note(), toggleKeys(),
//        main(), newAttempt(), copy(), stop(), pick(step), hasAttempts(), arcs(), mark(), runKind(kind) }
export function installKeys(app) {
  const onFocusableControl = () => {
    const el = document.activeElement;
    return el && el !== document.body && !el.classList.contains("chip") && el.matches("button, a, [tabindex]");
  };

  document.addEventListener("keydown", (e) => {
    if (app.blocked() || typing()) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const dir = ARROWS[e.key];
    if (dir) {
      e.preventDefault(); // no scrolling
      app.light(dir, true);
      app.move(dir);
      return;
    }
    switch (e.key) {
      case " ":
        // Space presses a focused button; anywhere else it would scroll the page.
        if (!onFocusableControl()) e.preventDefault();
        return;
      case "Enter":
        e.preventDefault();
        if (!e.repeat) app.main();
        return;
      case "Tab":
        // Tab picks the next attempt (Shift+Tab the one before) unless the focus is
        // already on a control, where Tab moves the focus as usual.
        if (app.hasAttempts() && !onFocusableControl()) {
          e.preventDefault();
          app.pick(e.shiftKey ? -1 : 1);
        }
        return;
      case "[":
        app.stepBy(-1);
        break;
      case "]":
        app.stepBy(1);
        break;
      case "1":
      case "2":
      case "3":
      case "4":
      case "5":
        app.setStep(Number(e.key) - 1);
        break;
      case "u":
      case "U":
        app.undo();
        break;
      case "#":
        app.note();
        break;
      case "m":
      case "M":
        app.toggleKeys();
        break;
      case "n":
      case "N":
        app.newAttempt();
        break;
      case "c":
      case "C":
        app.copy();
        break;
      case "x":
      case "X":
        app.stop();
        break;
      case "p":
      case "P":
        if (!app.arcs()) return;
        app.mark();
        break;
      case "s":
      case "S":
        if (!app.arcs()) return;
        app.runKind("steps");
        break;
      case "a":
      case "A":
        if (!app.arcs()) return;
        app.runKind("arc");
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  document.addEventListener("keyup", (e) => {
    const dir = ARROWS[e.key];
    if (dir) app.light(dir, false);
  });
  // A key let go while the window had lost focus would leave its button lit.
  window.addEventListener("blur", () => Object.values(ARROWS).forEach((d) => app.light(d, false)));
}
