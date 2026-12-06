// The header's pixel art, the same art as the terminal app's header (src/runforge/app.py):
// the Capybara Warrior sprite, the arcade "RUNFORGE" cooling from white-hot into Columbia
// blue, and the team name in a small pixel font. Each picture is a grid of colours
// (null = see-through), drawn onto a <canvas> one square per pixel.

const GOLD = "#FFD700";
const SHADOW = "#0B1428"; // a darker navy than the header

const SPRITE = `
S.............................
.S...........W..........W.....
..S..........WW........WW.....
...S..........WWKKKKKKWW......
....S........KHHHHHHHHHHK.....
.....S......KHHHHHHHHHHHhK....
......S....KGGGGGGGGGGGGGGK...
.......S..KDBBBBBBBBBBBBBBBK..
....GG.S.KDDBBBBBBBBBBBBBBBBK.
.....GGG.KDBBBBBKKBBBBBBBBBBBK
......oG.KRBBBBBKEBBBBBBBBBBLK
.....o..KRRBBBBBBBBBBBBBBBBLLK
...KKKKKRRRBBBBBBBBBBBBBBBLLNK
..KBBBRRRRRBBBBBBBBBBBBBBLLLLK
.KBBBBBRRRBBBBBBBBBBBBBBBKKKK.
.KBBBBBBRRBBBBBBBBBBBBBBK.....
.KDBBBBBBBBBBBBBBBLLLLBDK.....
..KDDBBBBBBBBBBBBBBBBDDK......
...KDDK..KDDK....KDDK.KDDK....
...KKKK..KKKK....KKKK.KKKK....
`; // the Capybara Warrior: horned helmet, sword on its back, red cape

const SPRITE_COLOURS = {
  K: "#2A1708", B: "#A0703F", L: "#C9965E", D: "#6E4626", N: "#1A0F06", o: "#8A5A2B", // fur
  H: "#B8C2CC", h: "#7C8794", G: GOLD, W: "#F3E9CF", // helmet, gold band, horns
  S: "#E5E7EB", R: "#E3342F", E: "#FFFFFF", // sword, cape, the shine in its eye
};

const FONT = { // 5 x 7 arcade letters, # = lit
  C: [".###.", "##.##", "##...", "##...", "##...", "##.##", ".###."],
  A: [".###.", "##.##", "##.##", "#####", "##.##", "##.##", "##.##"],
  P: ["####.", "##.##", "##.##", "####.", "##...", "##...", "##..."],
  Y: ["##.##", "##.##", "##.##", ".###.", "..#..", "..#..", "..#.."],
  B: ["####.", "##.##", "##.##", "####.", "##.##", "##.##", "####."],
  R: ["####.", "##.##", "##.##", "####.", "##.#.", "##.##", "##.##"],
  W: ["##.##", "##.##", "##.##", "#####", "#####", "##.##", "#...#"],
  I: ["####", ".##.", ".##.", ".##.", ".##.", ".##.", "####"],
  O: [".###.", "##.##", "##.##", "##.##", "##.##", "##.##", ".###."],
  S: [".####", "##...", "##...", ".###.", "...##", "...##", "####."],
  U: ["##.##", "##.##", "##.##", "##.##", "##.##", "##.##", ".###."],
  N: ["##.##", "###.#", "#####", "#.###", "##.##", "##.##", "##.##"],
  F: ["#####", "##...", "##...", "####.", "##...", "##...", "##..."],
  G: [".####", "##...", "##...", "##.##", "##.##", "##.##", ".###."],
  E: ["#####", "##...", "##...", "####.", "##...", "##...", "#####"],
  " ": ["...", "...", "...", "...", "...", "...", "..."],
};

// White into Columbia blue, top to bottom: steel cooling off the forge.
const TITLE_RAMP = [
  "#FFFFFF", "#F9FBFE", "#F4F8FC", "#EDF3FA", "#E5EFF8", "#DDE9F5", "#D4E3F2",
  "#CADDEE", "#C0D6EB", "#B7D0E8", "#ADCAE5", "#A3C4E2", "#99BEDF", "#8FB8DC",
];
const SPARKS = [[1, 3, "#FFFFFF"], [2, 2, "#FFFFFF"], [3, 0, "#D4E3F2"], [3, 4, "#A3C4E2"]]; // x past the word, y, colour

const MINI_FONT = { // 3 x 5 letters for the team name (M, N, W need 5 wide)
  A: [".#.", "#.#", "###", "#.#", "#.#"], B: ["##.", "#.#", "##.", "#.#", "##."],
  C: [".##", "#..", "#..", "#..", ".##"], D: ["##.", "#.#", "#.#", "#.#", "##."],
  E: ["###", "#..", "##.", "#..", "###"], F: ["###", "#..", "##.", "#..", "#.."],
  G: [".##", "#..", "#.#", "#.#", ".##"], H: ["#.#", "#.#", "###", "#.#", "#.#"],
  I: ["###", ".#.", ".#.", ".#.", "###"], J: ["..#", "..#", "..#", "#.#", ".#."],
  K: ["#.#", "#.#", "##.", "#.#", "#.#"], L: ["#..", "#..", "#..", "#..", "###"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#"], N: ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
  O: [".#.", "#.#", "#.#", "#.#", ".#."], P: ["##.", "#.#", "##.", "#..", "#.."],
  Q: [".#.", "#.#", "#.#", "##.", ".##"], R: ["##.", "#.#", "##.", "#.#", "#.#"],
  S: [".##", "#..", ".#.", "..#", "##."], T: ["###", ".#.", ".#.", ".#.", ".#."],
  U: ["#.#", "#.#", "#.#", "#.#", "###"], V: ["#.#", "#.#", "#.#", "#.#", ".#."],
  W: ["#...#", "#...#", "#.#.#", "##.##", "#...#"], X: ["#.#", "#.#", ".#.", "#.#", "#.#"],
  Y: ["#.#", "#.#", ".#.", ".#.", ".#."], Z: ["###", "..#", ".#.", "#..", "###"],
  0: ["###", "#.#", "#.#", "#.#", "###"], 1: [".#.", "##.", ".#.", ".#.", "###"],
  2: ["##.", "..#", ".#.", "#..", "###"], 3: ["##.", "..#", ".#.", "..#", "##."],
  4: ["#.#", "#.#", "###", "..#", "..#"], 5: ["###", "#..", "##.", "..#", "##."],
  6: [".##", "#..", "###", "#.#", "###"], 7: ["###", "..#", ".#.", ".#.", ".#."],
  8: ["###", "#.#", "###", "#.#", "###"], 9: ["###", "#.#", "###", "..#", "##."],
  "-": ["...", "...", "###", "...", "..."], "&": [".#.", "#.#", ".#.", "#.#", ".##"],
  "'": [".#.", ".#.", "...", "...", "..."], ".": ["...", "...", "...", "...", ".#."],
  " ": ["..", "..", "..", "..", ".."],
};

const blank = (w, h) => Array.from({ length: h }, () => new Array(w).fill(null));

export function spritePixels() {
  return SPRITE.trim().split("\n").map((row) => [...row.padEnd(30, ".")].map((c) => SPRITE_COLOURS[c] || null));
}

// White-hot letters cooling into Columbia blue, each with a dark drop shadow down and to
// the right; sparks fly off the last letter.
export function titlePixels(words = "RUNFORGE") {
  const lines = [0, 1, 2, 3, 4, 5, 6].map((y) => [...words].map((ch) => FONT[ch][y] + ".").join(""));
  const end = lines[0].length;
  const h = lines.length;
  const grid = blank(end + 4, h + 1);
  lines.forEach((line, y) => [...line].forEach((c, x) => c === "#" && (grid[y + 1][x + 1] = SHADOW)));
  lines.forEach((line, y) => [...line].forEach((c, x) => c === "#" && (grid[y][x] = TITLE_RAMP[Math.floor((y * (TITLE_RAMP.length - 1)) / (h - 1))])));
  for (const [x, y, colour] of SPARKS) grid[y][end + x] = colour;
  return grid;
}

// The team name in the small font: one colour, with the title's dark drop shadow.
export function miniPixels(words, colour = "#FFFFFF") {
  const text = [...String(words).toUpperCase()].map((ch) => (MINI_FONT[ch] ? ch : " "));
  const lines = [0, 1, 2, 3, 4].map((y) => text.map((ch) => MINI_FONT[ch][y] + ".").join(""));
  const grid = blank(lines[0].length + 1, 6);
  lines.forEach((line, y) => [...line].forEach((c, x) => c === "#" && (grid[y + 1][x + 1] = SHADOW)));
  lines.forEach((line, y) => [...line].forEach((c, x) => c === "#" && (grid[y][x] = colour)));
  return grid;
}

// A grid of colours as a crisp canvas: `scale` screen pixels per art pixel.
export function pixelCanvas(grid, scale, label = "") {
  const canvas = document.createElement("canvas");
  const w = grid[0]?.length || 1;
  const hgt = grid.length || 1;
  const dpr = Math.max(1, Math.round(globalThis.devicePixelRatio || 1));
  canvas.width = w * scale * dpr;
  canvas.height = hgt * scale * dpr;
  canvas.style.width = `${w * scale}px`;
  canvas.style.height = `${hgt * scale}px`;
  canvas.className = "pixel-art";
  if (label) {
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", label);
  } else {
    canvas.setAttribute("aria-hidden", "true");
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const s = scale * dpr;
  grid.forEach((row, y) =>
    row.forEach((colour, x) => {
      if (!colour) return;
      ctx.fillStyle = colour;
      ctx.fillRect(x * s, y * s, s, s);
    }),
  );
  return canvas;
}
