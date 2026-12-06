// The map: the hero of the screen. An SVG in millimetres where forward is up.
//
// The robot's world has x forward and y to the right (mm from the launch spot) and
// headings clockwise-positive. On screen: sx = y, sy = -x, and an SVG rotate() is
// clockwise too, so a heading is a rotation as it is.
//
// The map is updated in place (never rebuilt), so the robot can glide from pose to
// pose with a CSS transition, and the view only re-zooms when something nears the edge.

import { svg, h } from "./dom.js";

const MIN_SPAN = 600; // never zoom in closer than this many mm across
const MARGIN = 200; // mm of room around what's drawn
const EDGE = 90; // refit when something comes this close to the edge

const toScreen = ([x, y]) => [y, -x];
const pointsAttr = (pts) => pts.map((p) => toScreen(p).map((n) => n.toFixed(1)).join(",")).join(" ");

export class MapView {
  constructor(root) {
    this.root = root;
    this.view = null; // [minX, minY, w, h] in screen mm
    this.fitKey = null;
    this.robotKey = "";
    this.svg = svg("svg", { class: "map-svg", role: "img", "aria-label": "Map of where the robot drove", preserveAspectRatio: "xMidYMid meet" });
    this.grid = svg("g", { class: "map-grid" });
    this.launch = svg("g", { class: "map-launch" });
    this.ghosts = svg("g", { class: "map-ghosts" });
    this.trail = svg("polyline", { class: "map-trail", fill: "none" });
    this.arc = svg("polyline", { class: "map-arc", fill: "none" });
    this.code = svg("polyline", { class: "map-code", fill: "none" });
    this.pins = svg("g", { class: "map-pins" });
    this.robot = svg("g", { class: "map-robot" });
    this.svg.append(this.grid, this.launch, this.ghosts, this.trail, this.arc, this.code, this.robot, this.pins); // pins on top: the robot often sits on one
    this.scaleBar = h("div", { class: "map-scale", "aria-hidden": "true" }, h("div", { class: "map-scale-bar" }), h("span", {}, "100 mm"));
    this.legend = h("div", { class: "map-legend", "aria-hidden": "true" });
    root.append(this.svg, this.scaleBar, this.legend);
    this._resize = new ResizeObserver(() => this._placeScale());
    this._resize.observe(root);
  }

  // What to draw:
  //   config      the setup (robot size)
  //   pose        [x, y, heading] of the robot marker
  //   trail       [[x, y], ...] what was driven (light, dotted)
  //   codePath    [[x, y], ...] where the code goes (solid blue)
  //   arcPath     [[x, y], ...] or null: the smooth-arc code's path
  //   ghosts      [{letter, path}] other attempts, faint
  //   pins        [{number, name, pose}] must-hit spots
  //   fitKey      a value that changes when the view should start over (another attempt)
  //   legend      [{kind, text}] what the lines mean
  update({ config, pose, trail, codePath, arcPath, ghosts, pins, fitKey, legend }) {
    this._drawRobot(config);
    this.trail.setAttribute("points", pointsAttr(trail || []));
    this.code.setAttribute("points", pointsAttr(codePath || []));
    this.arc.setAttribute("points", pointsAttr(arcPath || []));
    this.arc.style.display = arcPath && arcPath.length > 1 ? "" : "none";
    const [x, y, heading] = pose;
    const [sx, sy] = toScreen([x, y]);
    this.robot.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) rotate(${heading.toFixed(1)}deg)`;

    // Everything that should be in view.
    const pts = [[0, 0], [x, y], ...(trail || []), ...(codePath || []), ...(arcPath || []), ...(pins || []).map((p) => p.pose)];
    for (const g of ghosts || []) pts.push(...g.path);
    const reach = this.robotReach;
    const box = bounds(pts.map(toScreen), reach);
    if (fitKey !== this.fitKey || !this.view || !inside(box, this.view, EDGE)) {
      this.fitKey = fitKey;
      this._fit(box);
    }
    this._drawGhosts(ghosts || []);
    this._drawPins(pins || []);
    this._drawLegend(legend || []);
  }

  _fit(box) {
    let [minX, minY, maxX, maxY] = box;
    minX -= MARGIN; minY -= MARGIN; maxX += MARGIN; maxY += MARGIN;
    const grow = (lo, hi) => {
      const span = hi - lo;
      if (span >= MIN_SPAN) return [lo, hi];
      const mid = (lo + hi) / 2;
      return [mid - MIN_SPAN / 2, mid + MIN_SPAN / 2];
    };
    [minX, maxX] = grow(minX, maxX);
    [minY, maxY] = grow(minY, maxY);
    this.view = [minX, minY, maxX - minX, maxY - minY];
    this.svg.setAttribute("viewBox", this.view.map((n) => n.toFixed(1)).join(" "));
    // Labels and pins keep about the same size on screen however far the map zooms out.
    this.unit = Math.max(1, Math.max(this.view[2], this.view[3]) / 800);
    this.svg.style.setProperty("--u", this.unit.toFixed(3));
    this._ghostKey = null;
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

  // The scale bar is HTML over the map: 100 mm at the current zoom.
  _placeScale() {
    if (!this.view) return;
    const rect = this.svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const scale = Math.min(rect.width / this.view[2], rect.height / this.view[3]); // px per mm
    this.scaleBar.firstChild.style.width = `${Math.round(scale * 100)}px`;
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

  _drawGhosts(ghosts) {
    const key = ghosts.map((g) => g.letter + ":" + g.path.length + ":" + (g.path.at(-1) || []).join(",")).join("|");
    if (key === this._ghostKey) return;
    this._ghostKey = key;
    this.ghosts.replaceChildren(
      ...ghosts.flatMap((g) => {
        const end = toScreen(g.path.at(-1) || [0, 0]);
        return [
          svg("polyline", { class: "ghost-path", fill: "none", points: pointsAttr(g.path) }),
          svg("text", { class: "ghost-label", x: end[0] + 10 * (this.unit || 1), y: end[1] - 10 * (this.unit || 1) }, g.letter),
        ];
      }),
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

function inside([minX, minY, maxX, maxY], [vx, vy, vw, vh], edge) {
  return minX >= vx + edge && minY >= vy + edge && maxX <= vx + vw - edge && maxY <= vy + vh - edge;
}

// "320 mm forward · 45 mm right · facing 37° right"
export function poseText([x, y, heading]) {
  const fwd = Math.round(x);
  const side = Math.round(y);
  let hd = ((Math.round(heading) % 360) + 540) % 360 - 180;
  if (hd === -180) hd = 180;
  const a = fwd >= 0 ? `${fwd} mm forward` : `${-fwd} mm back`;
  const b = side === 0 ? "0 mm sideways" : side > 0 ? `${side} mm right` : `${-side} mm left`;
  const c = hd === 0 ? "facing straight ahead" : `facing ${Math.abs(hd)}° ${hd > 0 ? "right" : "left"}`;
  return `${a} · ${b} · ${c}`;
}
