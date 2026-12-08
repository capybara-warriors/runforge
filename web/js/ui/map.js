// The map: the hero of the screen. An SVG in millimetres where forward is up.
//
// The robot's world has x forward and y to the right (mm from the launch spot) and
// headings clockwise-positive. On screen: sx = y, sy = -x, and an SVG rotate() is
// clockwise too, so a heading is a rotation as it is.
//
// The map is updated in place (never rebuilt), so the robot can glide from pose to
// pose with a CSS transition. While a line moves, main.js drives the robot along it with
// placeRobot() on every animation frame (nothing else is redrawn).
//
// The zoom is calm on purpose: it starts well zoomed out, keeps its scale while
// everything fits inside the middle 90% of the view, and when something gets nearer the
// edge than that it zooms out in one bigger jump, so what's drawn fills about 60%. It
// never zooms back in by itself, only when the view starts over (fitKey changes: the code
// was cleared, or the run went back to the start).

import { MM_PER_INCH, fmtLength } from "../core/units.js";
import { svg, h } from "./dom.js";

const MIN_SPAN = 800; // never zoom in closer than this many mm across
const KEEP = 0.9; // keep the zoom while everything is inside this middle part of the view
const FILL = 0.6; // a new zoom makes what's drawn fill about this much of the view
const JUMP = 1.5; // and zooms out at least this much at once

const toScreen = ([x, y]) => [y, -x];
const pointsAttr = (pts) => pts.map((p) => toScreen(p).map((n) => n.toFixed(1)).join(",")).join(" ");

export class MapView {
  constructor(root) {
    this.root = root;
    this.view = null; // [minX, minY, w, h] in screen mm
    this.fitKey = null;
    this.robotKey = "";
    this.robotPose = [0, 0, 0]; // where the robot is drawn now (the tests read it)
    this._heading = 0; // the heading as drawn: whole turns kept, so it never spins the long way
    this.svg = svg("svg", { class: "map-svg", role: "img", "aria-label": "Map of where the robot drove", preserveAspectRatio: "xMidYMid meet" });
    this.grid = svg("g", { class: "map-grid" });
    this.launch = svg("g", { class: "map-launch" });
    this.arc = svg("polyline", { class: "map-arc", fill: "none" });
    this.code = svg("polyline", { class: "map-code", fill: "none" });
    this.pins = svg("g", { class: "map-pins" });
    this.robot = svg("g", { class: "map-robot" });
    this.svg.append(this.grid, this.launch, this.arc, this.code, this.robot, this.pins); // pins on top: the robot often sits on one
    this.scaleBar = h("div", { class: "map-scale", "aria-hidden": "true" }, h("div", { class: "map-scale-bar" }), h("span", {}, "100 mm"));
    this.legend = h("div", { class: "map-legend", "aria-hidden": "true" });
    root.append(this.svg, this.scaleBar, this.legend);
    this._resize = new ResizeObserver(() => this._placeScale());
    this._resize.observe(root);
  }

  // What to draw:
  //   config      the setup (robot size)
  //   pose        [x, y, heading] of the robot marker (where the code has got to)
  //   driving     a line is moving: placeRobot() puts the robot, every frame (not this)
  //   codePath    [[x, y], ...] where the code goes (solid blue)
  //   arcPath     [[x, y], ...] or null: the smooth-arc code's path
  //   pins        [{number, name, pose}] must-hit spots
  //   fitKey      a value that changes when the view should start over (the code emptied)
  //   legend      [{kind, text}] what the lines mean
//   units       "in" | "mm": the scale bar's (the code is mm whatever this says)
  update({ config, pose, driving = false, codePath, arcPath, pins, fitKey, legend, units = "mm" }) {
    if (units !== this.units) {
      this.units = units;
      this._placeScale();
    }
    this._drawRobot(config);
    this.code.setAttribute("points", pointsAttr(codePath || []));
    this.arc.setAttribute("points", pointsAttr(arcPath || []));
    this.arc.style.display = arcPath && arcPath.length > 1 ? "" : "none";
    if (!driving) this.placeRobot(pose);
    const [x, y] = pose;

    // Everything that should be in view.
    const pts = [[0, 0], [x, y], ...(codePath || []), ...(arcPath || []), ...(pins || []).map((p) => p.pose)];
    const reach = this.robotReach;
    const box = bounds(pts.map(toScreen), reach);
    const fresh = fitKey !== this.fitKey || !this.view;
    if (fresh || !inside(box, this.view, KEEP)) {
      this.fitKey = fitKey;
      this._fit(box, fresh);
    }
    this._drawPins(pins || []);
    this._drawLegend(legend || []);
  }

  // Draw the robot at a pose. driving = it is part-way along a line: no glide, every
  // animation frame puts it where it is.
  placeRobot(pose, driving = false) {
    if (driving !== this.driving) {
      this.driving = driving;
      this.robot.classList.toggle("driving", driving);
    }
    const [x, y, heading] = pose;
    let turn = heading;
    while (turn - this._heading > 180) turn -= 360;
    while (turn - this._heading < -180) turn += 360;
    this._heading = turn;
    this.robotPose = [x, y, heading];
    const [sx, sy] = toScreen([x, y]);
    this.robot.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) rotate(${turn.toFixed(1)}deg)`;
  }

  // px per mm on screen right now (the scale bar and the tests use it).
  scale() {
    const rect = this.svg.getBoundingClientRect();
    if (!this.view || !rect.width || !rect.height) return 0;
    return Math.min(rect.width / this.view[2], rect.height / this.view[3]);
  }

  // fresh = start over: fit what's drawn. Otherwise only ever zoom out, in one jump.
  _fit(box, fresh) {
    const [minX, minY, maxX, maxY] = box;
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    let w = Math.max(MIN_SPAN, (maxX - minX) / FILL);
    let h = Math.max(MIN_SPAN, (maxY - minY) / FILL);
    if (!fresh && this.view) {
      // never in, and when out then by a good step, so the next zoom is a long way off
      w = Math.max(w, this.view[2] * JUMP);
      h = Math.max(h, this.view[3] * JUMP);
    }
    // one zoom for both directions: the larger span decides
    const span = Math.max(w, h);
    this.view = [midX - span / 2, midY - span / 2, span, span];
    this.svg.setAttribute("viewBox", this.view.map((n) => n.toFixed(1)).join(" "));
    // Labels and pins keep about the same size on screen however far the map zooms out.
    this.unit = Math.max(1, Math.max(this.view[2], this.view[3]) / 800);
    this.svg.style.setProperty("--u", this.unit.toFixed(3));
    this._pinsKey = null;
    this._drawGrid();
    this._placeScale();
  }

  _drawGrid() {
    const [vx, vy, vw, vh] = this.view;
    // Cover far more than the viewBox: the SVG keeps its shape, so the window can show more.
    const span = Math.max(vw, vh) * 2;
    const x0 = Math.floor((vx - span) / 100) * 100;
    const x1 = Math.ceil((vx + vw + span) / 100) * 100;
    const y0 = Math.floor((vy - span) / 100) * 100;
    const y1 = Math.ceil((vy + vh + span) / 100) * 100;
    const lines = [];
    for (let x = x0; x <= x1; x += 100) lines.push(svg("line", { x1: x, y1: y0, x2: x, y2: y1, class: x % 500 === 0 ? "major" : "" }));
    for (let y = y0; y <= y1; y += 100) lines.push(svg("line", { x1: x0, y1: y, x2: x1, y2: y, class: y % 500 === 0 ? "major" : "" }));
    this.grid.replaceChildren(...lines);
  }

  // The scale bar is HTML over the map: 100 mm (or 4 inches) at the current zoom.
  _placeScale() {
    if (!this.view) return;
    const rect = this.svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const scale = this.scale(); // px per mm
    const mm = this.units === "in" ? 4 * MM_PER_INCH : 100;
    this.scaleBar.firstChild.style.width = `${Math.round(scale * mm)}px`;
    const label = fmtLength(mm, this.units);
    if (this.scaleBar.lastChild.textContent !== label) this.scaleBar.lastChild.textContent = label;
  }

  _drawRobot(config) {
    const track = Number(config?.drive?.axleTrack) || 112;
    const wheel = Number(config?.drive?.wheelDiameter) || 56;
    const key = `${track}/${wheel}`;
    if (key === this.robotKey) return;
    this.robotKey = key;
    const tyre = Math.max(8, wheel * 0.3);
    const bodyW = Math.max(40, track - tyre * 1.2);
    const length = Math.max(track * 1.25, wheel * 1.8);
    const front = -length * 0.62;
    const back = length * 0.38;
    this.robotReach = Math.hypot(track / 2 + tyre / 2, Math.max(-front, back));
    const nose = Math.min(bodyW * 0.32, length * 0.25);
    this.robot.replaceChildren(
      svg("rect", { class: "robot-wheel", x: -track / 2 - tyre / 2, y: -wheel / 2, width: tyre, height: wheel, rx: 3 }),
      svg("rect", { class: "robot-wheel", x: track / 2 - tyre / 2, y: -wheel / 2, width: tyre, height: wheel, rx: 3 }),
      svg("rect", { class: "robot-body", x: -bodyW / 2, y: front, width: bodyW, height: back - front, rx: 8 }),
      // the nose: a bright arrow at the front, so the heading reads from across a table
      svg("path", {
        class: "robot-nose",
        d: `M0 ${front + 6} L${nose} ${front + 6 + nose * 1.1} L${nose * 0.35} ${front + 6 + nose * 1.1} L${nose * 0.35} ${front + 6 + nose * 2} L${-nose * 0.35} ${front + 6 + nose * 2} L${-nose * 0.35} ${front + 6 + nose * 1.1} L${-nose} ${front + 6 + nose * 1.1} Z`,
      }),
      svg("circle", { class: "robot-axle", cx: 0, cy: 0, r: Math.max(3, track * 0.04) }),
    );
    // The launch spot: the robot's footprint, dashed, where every run starts.
    this.launch.replaceChildren(
      svg("rect", { class: "launch-box", x: -track / 2 - tyre / 2 - 6, y: front - 6, width: track + tyre + 12, height: back - front + 12, rx: 10 }),
      svg("text", { class: "launch-label", x: 0, y: back + 34, "text-anchor": "middle" }, "START"),
    );
  }

  _drawPins(pins) {
    const key = JSON.stringify(pins) + this.unit;
    if (key === this._pinsKey) return;
    this._pinsKey = key;
    this.pins.replaceChildren(
      ...pins.map((p) => {
        const [sx, sy] = toScreen(p.pose);
        return svg(
          "g",
          { class: "pin", transform: `translate(${sx.toFixed(1)} ${sy.toFixed(1)}) scale(${(this.unit || 1).toFixed(3)})` },
          svg("title", {}, `Must-hit spot ${p.number}${p.name ? ": " + p.name : ""}`),
          svg("path", { class: "pin-shape", d: "M0 0 C-6 -14 -18 -22 -18 -36 A18 18 0 1 1 18 -36 C18 -22 6 -14 0 0 Z" }),
          svg("text", { class: "pin-number", x: 0, y: -30, "text-anchor": "middle" }, String(p.number)),
        );
      }),
    );
  }

  _drawLegend(items) {
    const key = items.map((i) => i.kind + i.text).join("|");
    if (key === this._legendKey) return;
    this._legendKey = key;
    this.legend.replaceChildren(...items.map((i) => h("span", { class: `legend-item legend-${i.kind}` }, h("i", {}), i.text)));
  }
}

function bounds(points, pad) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  if (minX === Infinity) return [-pad, -pad, pad, pad];
  return [minX - pad, minY - pad, maxX + pad, maxY + pad];
}

// Is the box inside the middle part (keep) of the view?
function inside([minX, minY, maxX, maxY], [vx, vy, vw, vh], keep) {
  const ex = (vw * (1 - keep)) / 2;
  const ey = (vh * (1 - keep)) / 2;
  return minX >= vx + ex && minY >= vy + ey && maxX <= vx + vw - ex && maxY <= vy + vh - ey;
}

// "320 mm forward · 45 mm right · facing 37° right", or in inches
// "12.6 in forward · 1.8 in right · facing 37° right" (units = "in" | "mm").
export function poseText([x, y, heading], units = "mm") {
  const len = (mm) => fmtLength(mm, units);
  const fwd = Math.round(x);
  const side = Math.round(y);
  let hd = ((Math.round(heading) % 360) + 540) % 360 - 180;
  if (hd === -180) hd = 180;
  const a = fwd >= 0 ? `${len(fwd)} forward` : `${len(-fwd)} back`;
  const b = side === 0 ? `${len(0)} sideways` : side > 0 ? `${len(side)} right` : `${len(-side)} left`;
  const c = hd === 0 ? "facing straight ahead" : `facing ${Math.abs(hd)}° ${hd > 0 ? "right" : "left"}`;
  return `${a} · ${b} · ${c}`;
}
