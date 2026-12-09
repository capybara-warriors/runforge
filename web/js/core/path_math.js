// The path math: turn a jogged path into code that goes exactly through every marked
// spot, as one straight line where the robot drove one and as a smooth arc() where it
// swerved. Headings are clockwise-positive like turn(); x = forward, y = right, in mm,
// measured from the launch spot. A line-for-line port of src/runforge/path_math.py.
//
// Every number in the code is a whole mm or degree: the hub reads the arguments of
// straight(), turn() and arc() as whole numbers and simply drops the decimals
// (28.9 becomes 28, -2.55 becomes -2), so a decimal in the code is a lie. Each leg is
// computed from where the previous leg's whole numbers really end, so rounding never
// piles up from one spot to the next.

// A leg whose jog never strayed further than this from the straight line between its two
// spots is driven as that line. Gyro wobble and a nudge or two to stay on course are a
// few mm; a swerve round a mission model is 50 mm or more.
export const STRAIGHT_MM = 30;

// Python's round(): a number exactly half-way between two whole numbers goes to the EVEN
// one (round(2.5) is 2, round(3.5) is 4). JavaScript's Math.round always goes up, which
// would make the code differ from the Python app's by one now and then.
export function pyRound(x) {
  const floor = Math.floor(x);
  const diff = x - floor; // exact for any number the robot could produce
  let r;
  if (diff < 0.5) r = floor;
  else if (diff > 0.5) r = floor + 1;
  else r = floor % 2 === 0 ? floor : floor + 1;
  return r === 0 ? 0 : r; // never -0: Python's round() gives a plain 0
}

// Python's "{:.0f}".format(x): the same rounding, but a negative number that rounds to
// zero keeps its minus sign ("-0"), as Python prints it.
export function pyFormat0(x) {
  const r = pyRound(x);
  return r === 0 && (x < 0 || Object.is(x, -0)) ? "-0" : String(r);
}

// Python's math.radians() and math.degrees() multiply by one ready-made number; doing
// the sum in another order can land one hair away, which is enough to tip a half-way
// rounding the other way.
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
export const toRadians = (deg) => deg * DEG_TO_RAD;
export const toDegrees = (rad) => rad * RAD_TO_DEG;

// Python's math.hypot(), which is more careful than JavaScript's Math.hypot: for a spot
// 10.5 mm away, Math.hypot can say 10.500000000000002 where Python says
// 10.499999999999998, and then the code says straight(11) instead of straight(10).
// This is CPython's own method: scale, square and add without losing any digits,
// take the square root, then correct it once.
function twoProduct(a, b) {
  // a * b as two numbers whose sum is exact (Dekker's split; what fma() gives in C)
  const p = a * b;
  const SPLIT = 134217729; // 2^27 + 1
  const ca = SPLIT * a;
  const ahi = ca - (ca - a);
  const alo = a - ahi;
  const cb = SPLIT * b;
  const bhi = cb - (cb - b);
  const blo = b - bhi;
  return [p, ((ahi * bhi - p) + ahi * blo + alo * bhi) + alo * blo];
}

export function hypot(...values) {
  const vec = values.map(Math.abs);
  const max = Math.max(0, ...vec);
  if (!Number.isFinite(max)) return max;
  if (max === 0 || vec.length <= 1) return max;
  // frexp(): max = m * 2^e with 0.5 <= m < 1
  let e = Math.floor(Math.log2(max)) + 1;
  while (max * 2 ** -e >= 1) e++;
  while (max * 2 ** -e < 0.5) e--;
  const scale = 2 ** -e;
  let csum = 1.0;
  let frac1 = 0.0;
  let frac2 = 0.0;
  for (let x of vec) {
    x *= scale; // lossless
    const [hi, lo] = twoProduct(x, x); // lossless squaring
    const sum = csum + hi; // lossless addition (csum >= hi)
    frac2 += csum - sum + hi;
    csum = sum;
    frac1 += lo;
  }
  let h = Math.sqrt(csum - 1.0 + (frac1 + frac2));
  const [hi, lo] = twoProduct(-h, h);
  const sum = csum + hi;
  frac2 += csum - sum + hi;
  csum = sum;
  frac1 += lo;
  h += (csum - 1.0 + (frac1 + frac2)) / (2.0 * h); // differential correction
  return h / scale;
}

export function normalize(angle) {
  // Shortest way round: -180..180
  while (angle > 180) angle -= 360;
  while (angle < -180) angle += 360;
  return angle;
}

// An arc that bulges less than this off its chord is written as a straight line.
export const FLAT_MM = 15;

// How far the jog strayed from the straight line through start and end, in mm: the
// biggest distance of any point from that line. Turning in place and then driving
// straight scores ~0, and so does overshooting the spot and backing up to it; a swerve
// round a model scores how wide it went.
export function bend(points, start, end) {
  const [ax, ay] = start;
  const [bx, by] = end;
  const dx = bx - ax;
  const dy = by - ay;
  const length = hypot(dx, dy);
  let most = 0;
  for (const [px, py] of points) {
    // the spots are on top of each other: how far did it wander?
    const off = length < 1 ? hypot(px - ax, py - ay) : Math.abs((px - ax) * dy - (py - ay) * dx) / length;
    most = Math.max(most, off);
  }
  return most;
}

// Where the spot is off the leading end of the robot, in degrees (+ = clockwise), and
// how far away. Backing up, the leading end is the tail.
function aim(pose, spot, reverse) {
  const [x, y, h] = pose;
  const [sx, sy] = spot;
  const back = reverse ? 180 : 0;
  return [normalize(toDegrees(Math.atan2(sy - y, sx - x)) - back - h), hypot(sx - x, sy - y)];
}

// Code lines that turn in place to point the leading end at spot and drive straight to
// it, and the pose they really end at. The plain leg for a spot the robot drove to in a
// straight line (it turned first, like the jog did). Returns [lines, pose].
export function straightLeg(pose, spot, reverse = false) {
  const [x, y] = pose;
  let h = pose[2];
  const lines = [];
  let [alpha, dist] = aim(pose, spot, reverse);
  if (dist < 5) return [lines, pose]; // marked twice in the same spot
  if (pyRound(h + alpha) !== pyRound(h)) {
    h = pyRound(h + alpha);
    lines.push(`robot.turn(${h}, absolute=True)`);
  }
  dist = pyRound(dist) * (reverse ? -1 : 1);
  lines.push(`robot.straight(${dist})`);
  return [lines, [x + dist * Math.cos(toRadians(h)), y + dist * Math.sin(toRadians(h)), h]];
}

// Where arc(radius, angle) ends: + radius curves right, angle is degrees driven, and a
// - angle drives the same circle backwards (the hub: the heading changes by angle when
// radius and angle have the same sign, by -angle when they don't).
function arcEnd(x, y, h, radius, angle) {
  const side = radius > 0 ? 1 : -1;
  const sweep = side * angle;
  const chord = 2 * Math.abs(radius) * Math.sin(toRadians(angle / 2));
  const mid = toRadians(h + sweep / 2); // a chord points halfway between the start and end headings
  return [x + chord * Math.cos(mid), y + chord * Math.sin(mid), h + sweep];
}

// Code lines that drive from pose = [x, y, heading] through spot = [x, y, ...] on one
// smooth arc, and the pose they really end at. Start each leg where the last one ended
// and the whole path is one swoop through every spot.
//
// The leg is the circle that leaves the robot's current heading and passes through the
// spot: if the spot is alpha degrees off the nose, the arc turns 2 x alpha (it crosses
// its chord at the same angle at both ends) with radius distance / (2 sin alpha). The
// sweep is a whole number of degrees and the radius is worked out from it, so the arc
// still lands on the spot.
//
// reverse=true backs up to the spot on the same circle, tail first: alpha is measured
// off the tail, and arc() with a negative angle drives backwards. Without it, a spot
// behind the robot means spinning round to face it, driving forwards, and spinning back.
// flatMm: an arc bulging less than this is a straight (0 = always the arc, as the
// terminal app does; the tests that compare with it use that).
export function arcLeg(pose, spot, reverse = false, flatMm = FLAT_MM) {
  const [x, y] = pose;
  let h = pose[2];
  const lines = [];
  let [alpha, dist] = aim(pose, spot, reverse);
  if (dist < 5) return [lines, pose]; // marked twice in the same spot
  if (Math.abs(alpha) > 80) {
    // An arc this tight loops past a semicircle: point at the spot first.
    h = pyRound(h + alpha); // turning by alpha points the leading end at it
    lines.push(`robot.turn(${h}, absolute=True)  # sharp corner: ${reverse ? "back up to" : "face"} the next spot first`);
    [alpha, dist] = aim([x, y, h], spot, reverse); // what rounding left: under half a degree
  }
  const sweep = pyRound(2 * Math.abs(alpha));
  // How far the arc would bulge off the straight line to the spot, in mm.
  const bulge = (dist / 2) * Math.tan(toRadians(sweep / 4));
  if (sweep < 2 || bulge < flatMm) {
    // Nearly straight ahead (or behind): a 1-degree arc on a 400 mm chord would need a
    // 23 m radius, and a 4-degree one on 830 mm a 12 m radius for a 7 mm bulge. That is a
    // straight line with extra numbers, so aim and drive straight instead.
    const [more, end] = straightLeg([x, y, h], spot, reverse);
    return [lines.concat(more), end];
  }
  // The circle's center is on the spot's side of the robot. Backing up, the tail's right
  // is the robot's left, so the side flips.
  const way = reverse ? -1 : 1;
  const radius = pyRound((way * (alpha > 0 ? 1 : -1) * dist) / (2 * Math.sin(toRadians(sweep / 2))));
  const angle = way * sweep;
  lines.push(`robot.arc(radius=${radius}, angle=${angle})`);
  // The next leg starts from where the ROUNDED numbers really end, so rounding never
  // piles up from one spot to the next.
  return [lines, arcEnd(x, y, h, radius, angle)];
}

// Turn to heading (a whole degree) where a leg arrived, unless it's already there, and
// the pose after the turn. Returns [lines, pose].
export function face(pose, heading) {
  const [x, y, h] = pose;
  const final = pyRound(h + normalize(heading - h));
  if (final === pyRound(h)) return [[], pose];
  const note = Math.abs(final - h) > 45 ? "  # big turn here: maybe mark a spot before it" : "";
  return [[`robot.turn(${final}, absolute=True)${note}`], [x, y, final]];
}
