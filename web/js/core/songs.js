// The song a run starts with: just for fun. A list of short tunes in Pybricks' own note
// format (the one hub.speaker.play_notes() takes), what they sound like as plain tones
// (for the hub program and the browser preview), and the team's choice.
//
// A note is "C4/4": the name A to G (or R for a rest), an optional # or b, the octave 2
// to 8, a slash and the size of the note (4 = a quarter note, one beat), an optional
// "." (half as long again) and an optional "_" (run on into the next note).

export const SONG_KEY = "runforge.song.v1";

// name -> { notes, tempo (beats a minute) }. The first nine are the terminal app's.
export const SONGS = Object.freeze({
  Tetris: {
    notes: ["E5/4", "B4/8", "C5/8", "D5/4", "C5/8", "B4/8", "A4/4", "A4/8", "C5/8", "E5/4", "D5/8", "C5/8", "B4/4.", "C5/8", "D5/4", "E5/4", "C5/4", "A4/4", "A4/2"],
    tempo: 150,
  },
  "Imperial March": { notes: ["G4/4", "G4/4", "G4/4", "D#4/8.", "A#4/16", "G4/4", "D#4/8.", "A#4/16", "G4/2"], tempo: 100 },
  "Super Mario": { notes: ["E5/8", "E5/8", "R/8", "E5/8", "R/8", "C5/8", "E5/4", "G5/4", "R/4", "G4/4"], tempo: 180 },
  "Seven Nation Army": { notes: ["E4/4.", "E4/8", "G4/8.", "E4/8.", "D4/8", "C4/2", "B3/2"], tempo: 120 },
  "Smoke on the Water": {
    notes: ["G4/4", "A#4/4", "C5/4.", "G4/4", "A#4/4", "C#5/8", "C5/2", "G4/4", "A#4/4", "C5/4.", "A#4/4", "G4/2"],
    tempo: 112,
  },
  "Mission Impossible": { notes: ["G4/4.", "G4/4.", "A#4/4", "C5/4", "G4/4.", "G4/4.", "F4/4", "F#4/4"], tempo: 160 },
  "The Final Countdown": { notes: ["C#5/16", "B4/16", "C#5/4", "F#4/4", "R/8", "D5/16", "C#5/16", "D5/8", "C#5/8", "B4/4"], tempo: 120 },
  "Zelda secret": { notes: ["G5/16", "F#5/16", "D#5/16", "A4/16", "G#4/16", "E5/16", "G#5/16", "C6/4"], tempo: 120 },
  "Charge!": { notes: ["G4/8", "C5/8", "E5/8", "G5/4.", "E5/8", "G5/2"], tempo: 160 },
  // Old tunes that belong to everyone.
  "Ode to Joy": {
    notes: ["E4/4", "E4/4", "F4/4", "G4/4", "G4/4", "F4/4", "E4/4", "D4/4", "C4/4", "C4/4", "D4/4", "E4/4", "E4/4.", "D4/8", "D4/2"],
    tempo: 200,
  },
  "Beethoven's Fifth": { notes: ["G4/8", "G4/8", "G4/8", "Eb4/2", "R/8", "F4/8", "F4/8", "F4/8", "D4/2"], tempo: 120 },
  "Twinkle Twinkle": { notes: ["C4/4", "C4/4", "G4/4", "G4/4", "A4/4", "A4/4", "G4/2", "F4/4", "F4/4", "E4/4", "E4/4", "D4/4", "D4/4", "C4/2"], tempo: 220 },
  "Für Elise": { notes: ["E5/16", "D#5/16", "E5/16", "D#5/16", "E5/16", "B4/16", "D5/16", "C5/16", "A4/4"], tempo: 80 },
  "William Tell": { notes: ["B4/16", "B4/16", "B4/8", "B4/16", "B4/16", "B4/8", "B4/16", "B4/16", "E5/8", "F#5/8", "G#5/8"], tempo: 100 },
  "Hall of the Mountain King": {
    notes: ["B3/8", "C#4/8", "D4/8", "E4/8", "F#4/8", "D4/8", "F#4/4", "F4/8", "C#4/8", "F4/4", "E4/8", "C4/8", "E4/4"],
    tempo: 160,
  },
  "Shave and a Haircut": { notes: ["C5/4", "G4/8", "G4/8", "A4/4", "G4/4", "R/4", "B4/4", "C5/4"], tempo: 160 },
  "Take Me Out to the Ball Game": { notes: ["C4/2", "C5/4", "A4/4", "G4/4", "E4/4", "G4/2.", "D4/2."], tempo: 190 },
  "La Cucaracha": { notes: ["C4/8", "C4/8", "C4/8", "F4/4.", "A4/4", "C4/8", "C4/8", "C4/8", "F4/4.", "A4/2"], tempo: 150 },
  "A Little Night Music": {
    notes: ["G4/4", "R/8", "D4/8", "G4/4", "R/8", "D4/8", "G4/8", "D4/8", "G4/8", "B4/8", "D5/2"],
    tempo: 150,
  },
  "Jingle Bells": { notes: ["E4/4", "E4/4", "E4/2", "E4/4", "E4/4", "E4/2", "E4/4", "G4/4", "C4/4.", "D4/8", "E4/1"], tempo: 240 },
});

const NOTE = /^(?:([A-G])([#b]?)([2-8])|R)\/(\d{1,2})(\.?)(_?)$/;
const SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// Is this a note play_notes() takes? (B#, Cb, E# and Fb aren't.)
export function noteOk(note) {
  const m = NOTE.exec(String(note));
  if (!m || !Number(m[4])) return false;
  return !["B#", "Cb", "E#", "Fb"].includes((m[1] || "") + (m[2] || ""));
}

// Notes as plain tones: [[hz, ms sounding, ms silent], ...], with hz 0 for a rest. A
// note sounds for 7/8 of its length, as on the hub, unless it ends in "_".
export function tones(notes, tempo) {
  const whole = (4 * 60 * 1000) / tempo;
  return notes.map((note) => {
    const m = NOTE.exec(note);
    if (!m) throw new Error(`"${note}" isn't a note`);
    const ms = Math.round((whole / Number(m[4])) * (m[5] ? 1.5 : 1));
    if (!m[1]) return [0, ms, 0];
    const midi = 12 * (Number(m[3]) + 1) + SEMITONE[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
    const on = m[6] ? ms : Math.round((ms * 7) / 8);
    return [Math.round(440 * 2 ** ((midi - 69) / 12)), on, ms - on];
  });
}

// How long a song lasts, in seconds (one decimal).
export function seconds(song) {
  return Math.round(tones(song.notes, song.tempo).reduce((sum, [, on, off]) => sum + on + off, 0) / 100) / 10;
}

// The team's choice: { choice: "random" | "off" | a song's name, inCode: false }.
export function loadSong(storage) {
  const song = { choice: "random", inCode: false };
  try {
    const data = JSON.parse((storage && storage.getItem(SONG_KEY)) || "null");
    if (data && (data.choice === "off" || data.choice in SONGS)) song.choice = data.choice;
    if (data && data.inCode === true) song.inCode = true;
  } catch {
    // not ours: the defaults
  }
  return song;
}

export function saveSong(storage, song) {
  storage.setItem(SONG_KEY, JSON.stringify({ choice: song.choice, inCode: Boolean(song.inCode) }));
}

// The song for a choice: { name, notes, tempo }, or null for "off".
export function pickSong(choice, random = Math.random) {
  if (choice === "off") return null;
  const names = Object.keys(SONGS);
  const name = choice in SONGS ? choice : names[Math.min(names.length - 1, Math.floor(random() * names.length))];
  return { name, ...SONGS[name] };
}

// The song as code a kid can read and change: the notes as a list, and one line that
// plays them. hub = what the program calls its hub ("hub", "bot.hub").
export function songLines(song, hub = "hub") {
  return [
    `# ${song.name}: the robot plays it first (about ${seconds(song)} seconds), then drives.`,
    `song = [${song.notes.map((n) => JSON.stringify(n)).join(", ")}]`,
    `${hub}.speaker.play_notes(song, tempo=${song.tempo})`,
  ];
}
