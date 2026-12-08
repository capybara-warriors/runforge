// The song a run starts with: every song's notes are real Pybricks notes, the choice
// is kept, the hub program and the copied code get it only when asked, and the session
// starts it on a Run from the launch spot and nowhere else.
import assert from "node:assert/strict";
import { test } from "node:test";
import { INTERNAL_NAMES } from "../../web/js/core/codegen.js";
import { PROGRAM_KEY, defaults } from "../../web/js/core/config.js";
import { STARTER_NAMES, completeProgram, debugProgram, movesText, starterKit } from "../../web/js/core/programs.js";
import { Session } from "../../web/js/core/session.js";
import { SONGS, SONG_KEY, loadSong, noteOk, pickSong, saveSong, seconds, songLines, tones } from "../../web/js/core/songs.js";
import { compileFile } from "../../web/js/hub/compiler.js";
import { FakeHub } from "../../web/js/hub/fake.js";

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
}

const LINES = ["robot.straight(60)", "robot.turn(30, absolute=True)"];

test("every song is made of notes play_notes() takes, lasts 1 to 9 seconds, and stays in the speaker's range", () => {
  assert.ok(Object.keys(SONGS).length >= 15, "more songs than the terminal app's nine");
  for (const [name, song] of Object.entries(SONGS)) {
    for (const note of song.notes) assert.ok(noteOk(note), `${name}: "${note}" is a Pybricks note`);
    assert.ok(seconds(song) >= 1 && seconds(song) <= 9, `${name} lasts ${seconds(song)} s`);
    for (const [hz] of tones(song.notes, song.tempo)) assert.ok(hz === 0 || (hz >= 64 && hz <= 24000), `${name}: ${hz} Hz`);
  }
});

test("noteOk: the format in the Pybricks docs", () => {
  for (const good of ["C4/4", "F#4/8", "Bb3/4", "R/4", "E4/8.", "G5/16", "A4/2_", "D4/4._", "C2/1", "B8/32"]) assert.ok(noteOk(good), good);
  for (const bad of ["H4/4", "C4", "C/4", "C9/4", "C1/4", "B#4/4", "Cb4/4", "E#4/4", "Fb4/4", "R4/4", "C4/0", "c4/4", "C4/4..", ""]) assert.ok(!noteOk(bad), bad);
});

test("tones: A4 is 440 Hz, a quarter note at 120 is half a second, sounded for 7/8 of it", () => {
  assert.deepEqual(tones(["A4/4", "R/8", "C4/4._", "Eb4/2", "A#4/16"], 120), [[440, 438, 62], [0, 250, 0], [262, 750, 0], [311, 875, 125], [466, 109, 16]]);
  assert.throws(() => tones(["X"], 120));
});

test("the choice is kept: random and out of the code to begin with; nonsense falls back", () => {
  const storage = new MemoryStorage();
  assert.deepEqual(loadSong(storage), { choice: "random", inCode: false });
  saveSong(storage, { choice: "Charge!", inCode: true, name: "ignored" });
  assert.deepEqual(JSON.parse(storage.getItem(SONG_KEY)), { choice: "Charge!", inCode: true });
  assert.deepEqual(loadSong(storage), { choice: "Charge!", inCode: true });
  storage.setItem(SONG_KEY, '{"choice":"No Such Song","inCode":"yes"}');
  assert.deepEqual(loadSong(storage), { choice: "random", inCode: false });
  storage.setItem(SONG_KEY, "{broken");
  assert.deepEqual(loadSong(storage), { choice: "random", inCode: false });
});

test("pickSong: off is none, a name is that song, random is any of the list", () => {
  assert.equal(pickSong("off"), null);
  assert.equal(pickSong("Tetris").name, "Tetris");
  const names = Object.keys(SONGS);
  assert.equal(pickSong("random", () => 0).name, names[0]);
  assert.equal(pickSong("random", () => 0.999999).name, names.at(-1));
  const seen = new Set();
  for (let i = 0; i < 400; i++) seen.add(pickSong("random").name);
  assert.ok(seen.size > names.length / 2, "random really varies");
  for (const name of seen) assert.ok(name in SONGS);
});

test("the hub program: no song = an empty SONG; with one, its tones are built in; both compile", async () => {
  const none = debugProgram(defaults());
  assert.ok(none.includes("SONG = []  #"));
  const some = debugProgram(defaults(), pickSong("Charge!"));
  assert.ok(some.includes("SONG = [(392, 165, 23), (523, 165, 23), "));
  for (const src of [none, some]) {
    assert.ok(src.includes('elif cmd[0] == "N":\n        song[:] = SONG'));
    await compileFile(src, "main.py");
  }
});

test("the copied code: no song unless asked; with one, the notes as a list and one line that plays them; all compile", async () => {
  const song = pickSong("Charge!");
  assert.deepEqual(songLines(song, "bot.hub"), [
    "# Charge!: the robot plays it first (about 2.1 seconds), then drives.",
    'song = ["G4/8", "C5/8", "E5/8", "G5/4.", "E5/8", "G5/2"]',
    "bot.hub.speaker.play_notes(song, tempo=160)",
  ]);
  const cfg = defaults();
  for (const text of [movesText(LINES), completeProgram(cfg, LINES), starterKit(cfg, LINES)["run_A.py"]]) assert.ok(!/speaker|song/.test(text));
  const moves = movesText(LINES, song);
  assert.ok(moves.startsWith("# Charge!") && moves.includes("hub.speaker.play_notes(song, tempo=160)\n\nrobot.straight(60)\n"));
  const complete = completeProgram(cfg, LINES, song);
  assert.ok(complete.indexOf("hub.speaker.play_notes(song, tempo=160)") > complete.indexOf("robot.reset()"), "after the gyro wait");
  assert.ok(complete.indexOf("hub.speaker.play_notes(song, tempo=160)") < complete.indexOf("robot.straight(60)"), "before the moves");
  assert.ok(!/async|multitask|run_task/.test(complete));
  await compileFile(complete, "main.py");
  const kit = starterKit(cfg, LINES.map((l) => l), song);
  assert.ok(kit["run_A.py"].includes("    bot.hub.speaker.play_notes(song, tempo=160)\n\n    robot.straight(60)\n"));
  for (const [name, text] of Object.entries(kit)) await compileFile(text, name);
  // a song with no moves yet is still a program
  await compileFile(starterKit(cfg, [], song)["run_A.py"], "run_A.py");
  assert.ok(INTERNAL_NAMES && STARTER_NAMES);
});

// ---- the session

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function open({ song } = {}) {
  const storage = new MemoryStorage();
  storage.setItem(PROGRAM_KEY, JSON.stringify({ lines: LINES }));
  if (song) storage.setItem(SONG_KEY, JSON.stringify(song));
  const session = new Session({ config: defaults(), storage });
  session.setStep(0); // 10 mm a press
  const hub = new FakeHub({ delayScale: 0 });
  const writes = [];
  const sources = [];
  const write = hub.writeLine.bind(hub);
  hub.writeLine = (text) => (writes.push(text), write(text));
  const run = hub.run.bind(hub);
  hub.run = (source) => (sources.push(source), run(source));
  const wait = async (check) => {
    for (const end = Date.now() + 4000; !check(session.state); await tick(1)) assert.ok(Date.now() < end, `stuck: ${JSON.stringify(session.state.debug)} ${session.state.message}`);
  };
  const rest = () => wait((s) => s.phase === "paused" && !s.jog.busy && !s.jog.waiting);
  const moves = () => writes.splice(0).filter((w) => !/^[SX]/.test(w));
  assert.equal(await session.connect(hub), true);
  await rest();
  return { session, hub, storage, sources, wait, rest, moves };
}

test("random by default: a song from the list is built into the hub program, and a Run from the launch spot starts it", async () => {
  const { session, sources, wait, rest, moves, hub } = await open();
  assert.ok(session.state.song.name in SONGS);
  assert.ok(!sources[0].includes("SONG = []"));
  await session.go();
  await wait((s) => s.debug.status === "finished");
  await rest();
  assert.deepEqual(moves(), ["N", "F 60", "H 30"], "the song starts, then the first line");
  await session.finish(); // at the end: Finish, carry it back, then Run from the top, with a song again
  await wait((s) => s.debug === null);
  await session.go();
  await wait((s) => s.debug.status === "finished" && s.phase === "paused");
  await rest();
  assert.deepEqual(moves(), ["N", "F 60", "H 30"]);
  await hub.disconnect();
});

test("no song on Step, on Continue, or on an arrow key", async () => {
  const { session, wait, rest, moves, hub } = await open({ song: { choice: "Tetris" } });
  assert.equal(session.state.song.name, "Tetris");
  await session.step();
  await rest();
  await session.move("forward");
  await rest();
  await session.go(); // Continue
  await wait((s) => s.debug.status === "finished");
  await rest();
  assert.deepEqual(moves(), ["F 60", "F 10", "H 30"]);
  await hub.disconnect();
});

test("Off sends nothing and builds nothing in; the choice is kept and heard from the next time the robot is got ready", async () => {
  const { session, storage, sources, wait, rest, moves, hub } = await open({ song: { choice: "off" } });
  assert.equal(session.state.song.name, null);
  assert.ok(sources[0].includes("SONG = []"));
  await session.go();
  await wait((s) => s.debug.status === "finished");
  await rest();
  assert.deepEqual(moves(), ["F 60", "H 30"]);
  session.setSong({ choice: "Charge!" });
  assert.deepEqual(JSON.parse(storage.getItem(SONG_KEY)), { choice: "Charge!", inCode: false });
  await session.finish(); // at the end: Finish, then Run sends the program again, now with the song
  await wait((s) => s.debug === null);
  await session.go();
  await wait((s) => s.debug.status === "finished" && s.phase === "paused");
  await rest();
  assert.equal(session.state.song.name, "Charge!");
  assert.deepEqual(moves(), ["N", "F 60", "H 30"]);
  assert.deepEqual(new Session({ config: defaults(), storage }).state.song, { choice: "Charge!", inCode: false, name: null });
  await hub.disconnect();
});

test("songForCode: nothing unless the box is ticked; random means the one the robot played", async () => {
  const { session, hub } = await open();
  assert.equal(session.songForCode(), null);
  session.setSong({ inCode: true });
  assert.equal(session.songForCode().name, session.state.song.name);
  session.setSong({ choice: "Ode to Joy" });
  assert.equal(session.songForCode().name, "Ode to Joy");
  session.setSong({ choice: "off" });
  assert.equal(session.songForCode(), null);
  session.setSong({ choice: "not a song" });
  assert.equal(session.state.song.choice, "random");
  await hub.disconnect();
});
