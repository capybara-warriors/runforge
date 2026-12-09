// The keyboard: driving is keyboard only. Every key is ignored while the focus is in a
// text box or menu (typing a number must not drive the robot), while a dialog is open
// (Esc closes dialogs; the browser does that) and during the setup.

import { typing } from "./dom.js";

const ARROWS = { ArrowUp: "forward", ArrowDown: "back", ArrowLeft: "left", ArrowRight: "right" };

// app: { blocked(), move(dir), stepBy(d), setStep(i), undo(), note(), toggleKeys(), main(),
//        step(), clearRun(), copy(), stop(), finish(), arcs(), runAs(), mark(), setTab(kind),
//        toggleBreak(), edit(), deleteLine(), select(delta), escape() }
export function installKeys(app) {
  // Enter and Space press a button that has the keyboard focus. Only Tab puts it there:
  // a mouse click never leaves the focus on a button (see main.js).
  const onFocusableControl = () => {
    const el = document.activeElement;
    return el && el !== document.body && el.matches("button, a, [tabindex]");
  };

  document.addEventListener("keydown", (e) => {
    if (app.blocked() || typing()) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const dir = ARROWS[e.key];
    if (dir) {
      e.preventDefault(); // no scrolling
      app.move(dir);
      return;
    }
    switch (e.key) {
      case " ":
        if (onFocusableControl()) return;
        e.preventDefault();
        if (!e.repeat) app.step();
        return;
      case "Enter":
        if (onFocusableControl()) return;
        e.preventDefault();
        if (!e.repeat) app.main();
        return;
      case "Escape":
        app.escape();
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
        app.clearRun();
        break;
      case "c":
      case "C":
        app.copy();
        break;
      case "x":
      case "X":
        app.stop();
        break;
      case "f":
      case "F":
        app.finish(); // Finish at a pause (at the end, Enter is Finish)
        break;
      case "b":
      case "B":
        app.toggleBreak();
        break;
      case "e":
      case "E":
      case "F2":
        app.edit();
        break;
      case "Delete":
        app.deleteLine();
        break;
      case "j":
      case "J":
        app.select(1);
        break;
      case "k":
      case "K":
        app.select(-1);
        break;
      case "p":
      case "P":
        if (!app.arcs()) return;
        app.mark();
        break;
      case "s":
      case "S":
        if (!app.runAs()) return; // only while Run as is on screen (the robot let go)
        app.setTab("steps");
        break;
      case "a":
      case "A":
        if (!app.runAs()) return; // only while Run as is on screen (the robot let go)
        app.setTab("arc");
        break;
      default:
        return;
    }
    e.preventDefault();
  });
}
