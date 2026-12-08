// Lengths as people measure them. The code RunForge writes is always millimeters,
// because Pybricks is; this is only for what a person reads off a tape measure or the
// screen: the calibration questions, the position readout, the map's scale.
//
// config.units is "in" or "mm". With neither set, it follows the browser's language:
// inches for US English, millimeters for everyone else.

export const MM_PER_INCH = 25.4;

export function defaultUnits(language = globalThis.navigator?.language || "en-US") {
  return /^en-US\b/i.test(language) ? "in" : "mm";
}

export function unitsOf(config) {
  const u = config && config.units;
  return u === "in" || u === "mm" ? u : defaultUnits();
}

// A length in mm as text in the given units: "12.5 in", "318 mm". Inches get one
// decimal by default (a tape measure's eighths are finer than the robot is).
export function fmtLength(mm, units, { decimals = 1, unit = true } = {}) {
  if (units === "in") {
    const text = (mm / MM_PER_INCH).toFixed(decimals).replace(/\.0+$/, "");
    return unit ? `${text} in` : text;
  }
  const text = String(Math.round(mm));
  return unit ? `${text} mm` : text;
}

// What a person typed, in the given units, as mm (NaN if it isn't a number).
// Accepts "19.5", "19 1/2" and "19-1/2" for inches.
export function toMm(text, units) {
  const s = String(text).trim();
  if (units !== "in") return Number(s);
  const m = s.match(/^(\d+)?(?:[\s-]+)?(\d+)\s*\/\s*(\d+)$/);
  if (m) return ((Number(m[1] || 0)) + Number(m[2]) / Number(m[3])) * MM_PER_INCH;
  return Number(s) * MM_PER_INCH;
}
