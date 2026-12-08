# RunForge web: how it is put together

The web app is plain ES modules with no build step: GitHub Pages serves this folder as it is, and you can read every file in the browser's dev tools. It does in a browser tab what the Python app (`src/runforge/`) does in a terminal, with the same hub programs and the same line protocol.

```
web/
  index.html, css/, sw.js      the page, its styles, the offline cache
  js/core/                     pure logic: no DOM, no Bluetooth. Runs in Node for the tests
  js/hub/                      talking to a hub: Web Bluetooth, the compiler, the pretend hub
  js/ui/                       the screen
  vendor/mpy-cross-v6/         the MicroPython compiler (WebAssembly), MIT, from @pybricks/mpy-cross-v6
tests/web/                     node --test, plus Playwright against the pretend hub
```

`core` never imports from `hub` or `ui`. `hub` never imports from `core` or `ui`. `ui` imports both and is the only place they meet. Everything `core` needs from a hub it gets through the Hub interface below, so the pretend hub and the real one are interchangeable.

## The Hub interface (`js/hub/`)

`WebBluetoothHub` (`ble.js`) and `FakeHub` (`fake.js`) both provide exactly this:

```js
hub.isFake            // boolean
hub.name              // string: the hub's Bluetooth name once connected, "" before
hub.connected         // boolean
hub.running           // boolean: a user program is running on the hub
hub.on(type, fn)      // subscribe; returns a function that unsubscribes
await hub.connect()   // the real hub opens the browser's Bluetooth chooser: call it from a click
await hub.disconnect()
await hub.halt()      // stop the running program, if any, and wait until the hub says it stopped
await hub.run(source) // halt(), compile the MicroPython source, upload it, start it
await hub.stop()      // ask the hub to stop the program (does not wait)
await hub.writeLine(text)  // text + "\n" to the program's stdin
```

Events:

| type | argument | when |
|---|---|---|
| `line` | string | one complete line the program printed (no line ending) |
| `running` | boolean | the hub's "user program running" flag changed |
| `progress` | number 0..1 | upload progress |
| `disconnect` | none | the link dropped and nobody asked it to |
| `sim` | string | pretend hub only: what the pretend robot just did, in words, for a person to read |

Every method that touches the hub rejects with a `HubError` (`js/hub/errors.js`) whose `code` is one of:

| code | meaning |
|---|---|
| `unsupported` | this browser has no Web Bluetooth |
| `cancelled` | the person closed the Bluetooth chooser |
| `firmware` | not Pybricks firmware, or older than 3.3 (Pybricks profile 1.3.0) |
| `timeout` | the hub stopped answering; the hub object has already emitted `disconnect` |
| `compile` | the program did not compile; `error.lines` has the compiler's messages |
| `too-big` | the program is larger than the hub's limit |
| `not-connected` | called before `connect()` or after a drop |

Rules carried over from the Python app, where each one fixed a real failure:

- **One connection.** A hub stops advertising while a program runs, so a new connection could not find it. Connect once; `run()` stops the old program over the same link.
- **Timeouts on every Bluetooth call** (connect 15 s after the chooser closes, writes and stop 3 s, a whole upload 20 s), so a hub that has gone away cannot freeze the page. A timeout marks the hub lost.
- **`halt()` before the caller changes mode.** The old program's "stopped" report must land before the app starts treating lines as the new program's.
- **One GATT operation at a time.** Web Bluetooth rejects overlapping operations, so writes go through one queue.

The byte protocol is the Pybricks BLE profile: service `c5f50001-8280-46da-89f4-6d8051e4aeef`, command/event characteristic `c5f50002-…`, hub capabilities `c5f50003-…`. Commands are written with response: `STOP_USER_PROGRAM` = 0, `START_USER_PROGRAM` = 1 (followed by the slot byte when the hub has slots), `WRITE_USER_PROGRAM_META` = 3 (uint32 size), `WRITE_USER_RAM` = 4 (uint32 offset, then data), `WRITE_STDIN` = 6. Events arrive as notifications: 0 = status report (uint32 flags, bit 6 = program running; then the running program id and the selected slot on newer firmware), 1 = stdout bytes. An upload is: meta 0, the chunks (each `maxWriteSize - 5` bytes), meta with the real size, start. `js/hub/protocol.js` builds and parses these bytes and is tested on its own.

`js/hub/compiler.js` turns source into the hub's blob (`compileProgram(source)`); it is checked byte for byte against pybricksdev's output.

## Hub programs (`js/core/programs.js`)

Two MicroPython programs, each starting with a marker comment so the pretend hub knows what it was sent.

**`# runforge:debug`**: the one program that drives the robot. It does one command at a time and never holds the code: the app reads each code line (`js/core/lines.js`), sends it as one command when it is that line's turn, and waits for `AT`. An arrow key is a command too. So running, stepping, a breakpoint, a changed number and driving in the middle of a run are all the same thing to the hub: the next command.

```
laptop -> hub                        what it is
F 200                                robot.straight(200)     (also an arrow key: F 10)
T 90                                 robot.turn(90)          (also an arrow key: T -5)
H 90                                 robot.turn(90, absolute=True)
R 150 45                             robot.arc(radius=150, angle=45)
A C 200 -90                          right_arm.run_angle(200, -90)   (also a motor key)
GG 12,36 -                           set_gears(left=[12, 36])   (left, then right; - = none)
G C 12,28/12,20                      gears on motor C, picked in the app (G C - = none)
W 500                                wait(500)
S 350 350                            (speeds: run speed for code lines, a calmer one for the arrow keys)
X                                    (let go of the wheels, when the code has finished)
N                                    (start the song: see "The song")
Q                                    (quit)
```

It prints `CALIBRATING`, `BAT`, `DEBUG READY`, then `AT d h c d` (distance mm, heading degrees, the two attachment motors' angles) and `BAT` after every command, and `ERR text` before the `AT` if a command failed. Inside the app the right attachment motor is always `C` and the left one `D`, whatever ports they are on; the setup says which ports.

`robot.reset()` runs once, at the green light, so heading 0 is the way the robot faces on the launch spot, and the program keeps running through every pause, change and arrow key until it is stopped or sent back to the start. So the heading that `turn(..., absolute=True)` counts from never changes in the middle of a run: Pybricks measures an absolute turn in the drive base's own heading, the one `robot.angle()` reports (`pbio_drivebase_drive_turn` in `lib/pbio/src/drivebase.c`), and an arrow-key turn moves along that same heading.

Absolute turns need Pybricks 4.0 or newer (they arrived in 4.0.0b5).

**`# runforge:setup`**: used by the first-run setup, before the app knows anything about the robot.

```
laptop -> hub                               hub -> laptop
                                            PORTS ABDF     the ports with a motor plugged in (Motor() raises
                                                           OSError ENODEV on an empty port and on a sensor,
                                                           so those are left out)
                                            SETUP READY
W A 180       turn the motor on port A      OK
              180 degrees, clockwise
D A ccw B cw 56 112   build a drive base    OK   (ERR text if it could not)
              (left port, direction, right
              port, direction, wheel, axle),
              gyro off
F 500         drive straight (508 = 20 in)  AT distance angle
T 1440        turn                          AT distance angle
Q                                           DONE
```

## Moves, and the code made from them (`js/core/`)

What the arrow keys drive at one pause is a short list of moves; it is written into the code as step code as each move lands, and undo takes the newest one back:

```js
["F", mm, [x, y, heading]]                    // drove straight, ending at that pose
["T", heading, headingBefore]                 // turned
["M", port, degrees, pose, speed, gears]      // an attachment motor turned; gears = {C: attachment|null, D: ...}
["P", pose, name]                             // a must-hit spot (only when arcs are on)
["#", text]                                   // a note for the code
```

x is forward, y is right, in mm from the launch spot; headings are clockwise-positive like `turn()`.

- `path_math.js` is a line-for-line port of `src/runforge/path_math.py`, and `codegen.js` of `steps_code()`, `arc_code()`, `merge_motors()` and `simulate()` in `app.py`. Rounding follows Python (`round()` rounds halves to even). The tests compare them with the Python functions' output on the same paths.
- Every number in the code is a whole mm or degree, because the hub truncates decimals.
- Code is rendered from the moves with a set of names, so changing the names in the settings changes the code on screen: `{robot, C, D, gears}`.

## Code lines (`js/core/lines.js`)

There is one program: a list of step-code lines, kept in the browser (`runforge.program.v1`) with RunForge's own names and shown with the team's. The arrow keys add lines to it; a kid changes its numbers, deletes lines and adds notes. Nothing types code.

A line is one of:

```
robot.straight(200)                 robot.turn(90)      robot.turn(90, absolute=True)
robot.arc(radius=150, angle=45)     left_arm.run_angle(200, 90)
set_gears(left=[12, 36])            wait(500)           # a note      (or an empty line)
```

each with an optional `# note` after it. Numbers are whole. `parseLine(text, names)` reads a line (`{ok: true, stmt}`), `renderLine(stmt, names)` writes it back the one standard way, `wireCommand(stmt)` is what goes to the hub. `lineNumbers(text)` finds the numbers a kid may change and `setLineNumber(text, n, value, names)` changes one, or says in plain words why not (a decimal, too big, an arc with radius 0). Every line is valid Python, so the three copy outputs compile.

With arcs on there is a second view, "Smooth arcs": `arcCode()` over `movesFromLines(lines)`, so it is always made from the step code (its `# spot N` notes are the must-hit spots). It can be run, stepped and copied, never changed.

## The session (`js/core/session.js`)

`Session` is the app without a screen: the connection, the program, and the debugger that runs it and drives the robot. The UI calls its methods and redraws on `change`. It is tested in Node against the pretend hub.

There are no attempts and no recording phase. Whenever the hub program is running and no line is moving, the arrow keys drive and what they drive is written into the code where the robot is.

`state.phase` is one of `disconnected`, `connecting`, `ready` (connected, no program on the hub: the robot belongs on the launch spot), `uploading`, `calibrating`, `driving` (a code line is moving the robot), `paused` (waiting: the arrow keys drive), `lost`.

`state.callout` is the big word: `CONNECT`, `SEARCHING`, `LOST`, `UPLOADING`, `HANDS OFF`, `READY` (at the start), `DRIVE` (nothing left to run here: the arrow keys add code), `DRIVING`, `PAUSED`, `DONE`, `STOPPED`, `MOTOR` (waiting, with the motor keys on).

```js
state.kind                    // "steps" | "arc": which code is on screen and runs ("arc" only with arcs on)
state.debug = null            // no program on the hub: at the start, nothing has run, the map robot is at START
state.debug = {
  kind,                       // "steps" | "arc"
  status,                     // "starting" (sending, gyro) | "running" (a line is moving) | "paused" | "finished" (a run reached the end)
  cursor,                     // the line that runs next (= how many lines there are, at the end); lines before it have run
  current,                    // the line moving right now, or null
  jogged,                     // how many code lines the arrow keys have added or changed at this pause (they end just before cursor)
}
state.jog = { busy, waiting, ... }   // an arrow-key move is on its way / how many are waiting

session.code(kind = state.kind, names?)  // the lines as shown
session.setKind(kind)              // true | false: only at the start (debug null, or cursor 0)
session.breaks(kind?)              // [line index, ...] of the breakpoints, sorted
session.toggleBreak(i, kind?)      // on a note or empty line it lands on the next code line

session.numbers(i)                 // [{start, end, value, unit}]: the numbers in line i that can be changed;
                                   //   start/end are positions in the shown text, unit is "mm" | "deg" | "ms" | "speed"
session.setNumber(i, n, value)     // {ok: true} | {ok: false, error}; value is a number or the text typed
session.deleteLine(i)              // true | false
session.note(text, i = null)       // a note before line i, or (null) where the robot is; true | false
session.startOver()                // empty the program and go back to the start

await session.go()                 // Run
await session.step()               // one line, then pause
await session.stop()               // stop the robot now
session.canStop()                  // is anything moving or being sent? (Stop is live only then)
await session.restart()            // back to the start
```

- `connect()` sends the program and pauses at line 1 (`cursor` 0), so the arrow keys drive straight away. With an empty program that is also the end: drive, and the code appears.
- `go()`: with no program on the hub it sends it and runs from the top; at a pause it carries on from the cursor; at the end of the code it starts again from the top (so the robot must be back on the launch spot). It stops at the next breakpoint or the end. `step()` is the same for one line.
- An arrow key with no program on the hub sends it and pauses at line 1; that press does not drive.
- A breakpoint pauses before its line runs. Run from a pause does not stop again on the line it is paused at.
- While `phase === "paused"`, `move()`, `nudge()`, `undo()`, `mark()` work. What they drive is written into the step code at the cursor as it happens, merged by the step-code rules (and into the line before, when that is the same kind of move: `straight(200)` plus two 10 mm presses becomes `straight(220)`). `cursor` moves past the new lines; `go()` / `step()` carry on with the rest. `undo()` takes back the moves made since the last Run, Step or change to the code.
- Only the step code can be changed, and only while nothing is moving: `setNumber`, `deleteLine`, `note` and the arrow keys refuse (with a message) while a line moves or while the arc view is on screen.
- A line the hub couldn't do (`ERR`, or a `run_angle` on a motor that isn't plugged in) pauses the run with that line still next.
- `stop()` and `restart()` both end the program on the hub, as does the hub's own button: `state.debug` is `null`, `phase` is `ready`, and the message says to put the robot back on the launch spot. `stop()` is for a robot that is moving (`canStop()`); at a pause it only says to use Back to start.
- The map drives the robot along a line while it moves. `session.movingSince` is when the line in `debug.current` was sent (ms, `Date.now()`), and `lineMotion(lines, i, RUN_SPEED)` (`lines.js`; lines in RunForge's own names, of the kind being run) gives `{ from, to, ms, at(fraction) }`: `at()` is the pose that far along the line's own shape (a straight, a turn on the spot the short way round, an arc), `ms` about how long the hub takes (it speeds up, cruises, slows down). The pretend hub takes that long too. When the line lands the robot settles on the end of the line.
- The smooth arcs are a second way to run the same path, not a second program. `state.kind` is kept with the program, so a reload comes back to the same view. An arrow key in the arcs view at the start or at the end switches back to the steps and drives (`session.switchedToSteps` is when, for a brief notice); in the middle of an arcs run it only says what to do.
- `state.attach` is the gears on the attachment motors right now: none when the program starts, then whatever a `set_gears` line or `putOn()` (at a pause) put on.

## The song (`js/core/songs.js`)

Just for fun: the robot plays a short tune when a Run starts from the launch spot. Never on Step, Continue or an arrow key, and never in the first-run setup.

```js
SONGS                           // name -> { notes, tempo }: notes in Pybricks' own format ("C4/4", "F#4/8.", "R/4")
tones(notes, tempo)             // [[hz, ms sounding, ms silent], ...], hz 0 = a rest: for the hub program and the browser preview
seconds(song)                   // how long it lasts
session.state.song              // { choice: "random" | "off" | a name, inCode, name: the one in the hub program now | null }
session.setSong({ choice, inCode })   // kept in the browser (runforge.song.v1), not in the setup
session.songForCode()           // { name, notes, tempo } | null: the last argument of movesText / completeProgram / starterKit
```

The song is built into the hub program when it is sent (`SONG = [(hz, on, off), ...]`), so starting it is the one short command `N`; a new choice is heard from the next time the program is sent. On the hub, while notes are left, a drive move is started with `wait=False` and the notes are played until `robot.done()`; Pybricks' own `wait=True` is that same check, and `then=Stop.HOLD` is passed either way, so the move is the same. A note is a blocking `beep`, so the next line can start up to one note late while the song plays. With no song playing every move is the plain blocking call. Stop ends the program, and the song with it.

In the copied code the song is off unless the team asks: then the notes are a list and one `play_notes()` line in front of the moves, which plays first and adds its length to the run. No `async` or `multitask` code is generated for it.

## The setup (`js/core/config.js`)

One JSON object, saved in the browser's `localStorage` and exported or imported as `runforge-setup.json`:

```js
{
  version: 1,
  robotName: "Chompy",       // what the team calls the robot: shown at the top, names the exported file
  hubName: "Pybricks Hub",   // the hub's Bluetooth name when it was set up ("" = not known)
  team: "My Team",
  drive: {
    left:  { port: "A", direction: "counterclockwise" },
    right: { port: "B", direction: "clockwise" },
    wheelDiameter: 56, axleTrack: 112,
  },
  attachments: { left: { port: "D", direction: "clockwise" } | null, right: { ... } | null },
  names: { robot: "robot", left: "left_arm", right: "right_arm", gears: "set_gears" },
  arcs: false,
  savedAttachments: [{ name: "lift arm", gears: [12, 36] }],
  measured: { motors: true, wheel: false, axle: false },  // what the team has checked on the real robot
  units: "in" | "mm" | null, // what people measure and read in; null = the browser's language (unitsOf() in units.js)
}
```

A direction is the way the motor turns when the robot drives forward (drive motors) or when the arm moves the way the team calls "up" (attachment motors).

There is one setup at a time (the exported file covers a second robot). First run is explicit: `load(storage)` is `null` -> the welcome and the guided setup; a setup -> straight to driving.

For the guided setup and the "Robot setup" screen:

```js
robotName(cfg)                    // the name to show: robotName, else hubName, else "My robot"
exportFileName(cfg)               // "runforge-setup-chompy.json"
summary(cfg)                      // [{ id, label, value, flagged, name? }]: everything the app believes, in plain words.
                                  //   id = the part "Change" redoes: "name" | "hub" | "motors" | "wheel" | "axle" | "attachments"
                                  //   flagged = "" or why it may be wrong ("not measured yet: ...")
loadProgress(storage)             // { step, draft } | null: where a half-finished setup had got to
saveProgress(storage, step, draft)
clearProgress(storage)
GEAR_SIZES                        // the LEGO gears to pick from, by teeth
gearsFromPairs([[12, 36]])        // picked pairs (motor gear, arm gear; one pair per shared axle) -> gears as set_gears() takes them
pairsFromGears(gears)             // and back, to edit a saved attachment
ratioWords(gears)                 // "the arm turns 3 times slower than the motor, and 3 times stronger"
```

`measured.motors` is set when the wiggle-and-ask answers are in, `measured.wheel` / `measured.axle` when that calibration drive is done; skipping a step leaves its flag false and the summary says so.

`units` only changes what people read and type (the calibration, the summary's sizes, `sizeText()`); the setup's sizes and the code are always mm. It is picked on the Wheel size step, in the summary (its own row, "Lengths in") and in the settings, and travels in the exported file.

## The welcome and the guided setup (`js/ui/onboarding.js`, `js/core/setup_flow.js`)

Round 7 changes, from the first drive on a real hub:

- **One look.** The pixel art is gone. The team's logo (their watercolor capybara, lettering removed, on a round cream badge so it sits cleanly on both themes) and a "RunForge" wordmark in the UI typeface are drawn by `js/ui/brand.js` for both the welcome and the top bar. Files: `img/logo-512.webp` (welcome, manifest), `img/logo-128.webp` (top bar), `img/icon-192.png` (manifest, apple-touch), `img/favicon-48.png`; about 60 KB in all. They were cut from the team's logo JPEG with Pillow: an ink mask against the paper color, connected components, keeping only those that reach above the lettering (the letters never touch the capybara), un-premultiplied against the paper, then composited onto a flat cream disc.
- **Welcome copy** is exactly two sentences, each its own line (`.welcome-line`, `nowrap` from 1024 px up; the e2e checks each is one line at 1366 and 1024).
- **Unsupported browser.** `browserProblem(navigator)` is `"mobile"` (phone or tablet, iPadOS included), `"bluetooth"` (no `navigator.bluetooth`: Safari, Firefox) or null. When it is set, the welcome opens with a big red "RunForge needs Chrome or Edge on a laptop or Chromebook" and one line of why. "Try it without a robot" still works.
- **What moved?** "Wiggle it again" is amber, beside the port, above the answers. Below the answers, quiet: which ports have a motor and which don't ("Motors on B, C, D, F. Nothing to set up on A, E: they are empty or hold a sensor."), and "Found so far".
- **Wheel size.** Tape at the robot's front, drive, measure from the tape to its front (with a picture). It drives 500 mm, or a round 20 in (`calibrationDrive(units)`); inches accept decimals and fractions (`toMm`). The direction check drives 100 mm or 4 in.
- **Turns.** The robot spins `TURN_DEG` (1440) to the right. Nobody types degrees turned: a dial (drag, click, arrow keys 5° / Shift 1°, Home) or big presets (back where it started; a bit, a quarter, half a turn short or past) or a typed angle with short/past say which way it faces now, -180..180 clockwise (minus = short). Before the spacing has ever been measured, "Did it do all 4 turns?" comes first ("about" / "short" / "more"), because a guessed spacing can be off by more than half a turn. `turnTotal(angle, count)` gives the degrees really turned; `calibratedAxle()` the new spacing (short = the spacing goes UP).
- **Results** use `sizeChange(before, after, units)`: unchanged at the precision shown says "Spot on: … stays 128 mm", with no arrow and nothing struck through; a change shows to 0.1 mm or 0.01 in, enough to see it.
