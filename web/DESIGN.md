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
| `canceled` | the person closed the Bluetooth chooser |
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
S 150 90 1                           (the arrow keys' speed, with their tight landing: see below)
X                                    (let go of the wheels, when the code has finished)
N                                    (start the song: see "The song")
Q                                    (quit)
```

It prints `CALIBRATING`, `BAT`, `DEBUG READY`, then `AT d h c d` (distance mm, heading degrees, the two attachment motors' angles) and `BAT` after every command, and `ERR text` before the `AT` if a command failed. Inside the app the right attachment motor is always `C` and the left one `D`, whatever ports they are on; the setup says which ports.

`robot.reset()` runs once, at the green light, so heading 0 is the way the robot faces on the launch spot, and the program keeps running through every pause, change and arrow key until it is stopped or sent back to the start. So the heading that `turn(..., absolute=True)` counts from never changes in the middle of a run: Pybricks measures an absolute turn in the drive base's own heading, the one `robot.angle()` reports (`pbio_drivebase_drive_turn` in `lib/pbio/src/drivebase.c`), and an arrow-key turn moves along that same heading.

Absolute turns need Pybricks 4.0 or newer (they arrived in 4.0.0b5).

### Arrow-key moves land where they were asked

Round 7 found a 10 mm press written as `straight(7)`, a 25 as 24, a 5° turn as 2°. From the Pybricks source (`pybricks-micropython`, master, December 2026):

- A drive base move counts as done (`pbio_control_check_completion` in `lib/pbio/src/control.c`) once its planned time is over, it moves slower than the speed tolerance, and it is within the position tolerance of the target. With `then=Stop.HOLD` (the default) the controller then keeps pulling the robot onto the target.
- The drive base's default position tolerance is `actuation_max / pid_kp` (`drivebase_adopt_settings` in `lib/pbio/src/drivebase.c`), which for SPIKE motors (precision profile 11, kp halved for drive bases) comes to about 26 degrees of wheel turn: roughly 13 mm of distance with 56 mm wheels, and roughly 13 degrees of heading with a 112 mm axle. The speed tolerance is 50 degrees per second of wheel turn (about 24 mm/s).
- Our program printed `AT` straight after that "done", so it read the robot up to 13 mm or 13 degrees before it had finished pulling in. That is how we read it, not how far it drove: the next relative move starts from the previous target while HOLD is active (`pbio_control_start_position_control_relative`), so the robot itself does not pile the shortfall up.

What changed: the arrow keys (and undo, and a changed number on the line just done) send `S 150 90 1`, which sets `robot.distance_control.target_tolerances(speed=10, position=2)` and `robot.heading_control.target_tolerances(speed=10, position=1)` (public API, in mm, mm/s, degrees, degrees per second) and makes each move wait for that tight "done" before it answers, for at most 3 s (a robot pushing on a wall never gets there; then it reports where it is). The `S` before code lines puts the drive base's own tolerances back, so a run drives exactly as the copied code does. Settings these for a robot that is holding is allowed (the setter has no "control active" check).

Then, in `_moved()`: a move that landed within that tolerance of what was asked (2 mm, 1 degree) is written as the number asked for; further off, as measured. Why the asked number: inside the tolerance the robot is where it was asked to be as far as the firmware can tell, and it keeps holding that target, so the next move starts from there; writing 9 for a 10 would put an error into the code that the robot doesn't have. Further off (a wheel against a wall, a mission model in the way) the difference is real, and the code says what really happened, as it always did.

Unverified on a hub: whether 2 mm / 1 degree is reachable on a mat (the drive base has no integral term, so a tight tolerance takes proportional torque alone; the 3 s cap keeps it from hanging if not). On the robot: press 10 mm forward ten times and measure (should be 100 mm, within a few mm), and turn 5 degrees six times (30 degrees). If a press now takes noticeably long to finish (about 3 s), the tolerance is too tight for that robot: tell us.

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

`session.stage()` is what the drive screen is doing, and the buttons and keys follow it (round 7):

| stage | the robot | buttons (Enter is the first) |
|---|---|---|
| `offline` | no hub | Run, Step (off) |
| `released` | no program on the hub: the wheels are loose, carry it to the launch spot | Run, Step |
| `start` | live on the launch spot, nothing driven yet | Run, Step |
| `sending` | the program is going over, the gyro is getting ready | Stop |
| `running` | a code line moves it | Stop, Step (= pause after this line) |
| `paused` | live part-way through the code | Continue, Step, Finish (`f`) |
| `plotting` | live at the end of the code (after driving, or after a run): the arrow keys write the code | Finish |
| `ending` | Finish or Stop was pressed | none |

One rule for Enter (`session.primary()`): live and away from the launch spot it never starts a run from the top: Finish at the end, Continue part-way. Released (or live on the launch spot) it is Run. `go()` and `step()` at the end refuse with a message. **Finish** (`session.finish()`; `restart()` is the old name) ends the hub program, which coasts every motor and stops the drive base (`pbio_main_stop_application_resources` → `pbio_port_stop_user_actions` → `pbio_dcmotor_reset`, Pybricks `lib/pbio`), so the robot can be picked up without the wheels fighting; the cursor goes to line 1 and nothing moves until Run or Step. A move the arrow keys are making lands first. `r` is gone: Finish is one concept with one name. Stop (`x`) is on screen, and the key works, only while a run can move the robot.

**Changing the code keeps the robot and the code together** (`session.canChange(i, "number" | "delete")` → `{ ok, moves }` or `{ ok: false, error }`):

- released: any number, any line; nothing moves, the next run uses it.
- live, a line the robot hasn't reached: it changes (or goes); nothing moves.
- live, the line it has just done (the last code line before the cursor): a number changes and the robot moves by the difference, through the same path as an arrow key (`_difference()`: `F` the difference for `straight`, `T` the difference for a relative turn, `H` the new heading for an absolute one, `R` the extra angle for an arc (a new radius is refused), `A` the difference for a motor line; a speed or a wait moves nothing). It can't be deleted (u undoes arrow-key moves).
- live, a line before that: locked; a click says "Press Finish, then change it".

Rob's brief said lines ahead of the robot should be locked too ("Step to this line to change it"). They are left open: nothing has moved for them, so nothing can get out of step, and on the launch spot (stage `start`, where there is no Finish button) they are the only way to change the code without running it.

**Run as** (Steps | Smooth arcs, `session.setKind()`) is the choice "how do I run this now?", so it is made only with the robot let go: stages `released`, `start` (live on the launch spot, nothing run yet) and `offline` (`Session.CAN_SWITCH`). Anywhere else `setKind()` refuses with a message and nothing ends (round 8: switching in the middle used to Finish the robot by itself, which was confusing). Driving always writes the Steps: an arrow key at the start or at the end of an arcs run goes back to the Steps and drives (below).

`state.phase` is one of `disconnected`, `connecting`, `ready` (connected, no program on the hub: the robot belongs on the launch spot), `uploading`, `calibrating`, `driving` (a code line is moving the robot), `paused` (waiting: the arrow keys drive), `lost`.

`state.callout` is the big word: `CONNECT`, `SEARCHING`, `LOST`, `UPLOADING`, `HANDS OFF`, `CARRY BACK` (after Finish), `READY` (at the start), `DRIVE` (nothing left to run here: the arrow keys add code), `DRIVING`, `PAUSED`, `DONE`, `STOPPED`, `MOTOR` (waiting, with the motor keys on).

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
session.setKind(kind)              // true | false: only released, at the start or offline (Session.CAN_SWITCH)
session.breaks(kind?)              // [line index, ...] of the breakpoints, sorted
session.toggleBreak(i, kind?)      // on a note or empty line it lands on the next code line

session.numbers(i)                 // [{start, end, value, unit}]: the numbers in line i that can be changed;
                                   //   start/end are positions in the shown text, unit is "mm" | "deg" | "ms" | "speed"
session.setNumber(i, n, value)     // {ok: true} | {ok: false, error}; value is a number or the text typed;
                                   //   on the line just done (robot live) the robot moves by the difference
session.deleteLine(i)              // true | false
session.note(text, i = null)       // a note before line i, or (null) where the robot is; true | false
session.startOver()                // Clear run: empty the program and go back to the start, in any state: a moving or
                                   //   live robot is stopped (the hub program ends), a program being sent is called
                                   //   off, a move landing isn't written back and the waiting ones never go

await session.go()                 // Run
await session.step()               // one line, then pause
await session.stop()               // stop the robot now
session.canStop()                  // is anything moving or being sent? (Stop is live only then)
await session.finish()             // Finish: the hub program ends, the robot lets go (restart() is the old name)
session.stage()                    // see the table above
session.primary()                  // what Enter does now: "run" | "continue" | "finish" | null
session.canChange(i, what)         // may line i change now, and does the robot move: see above
```

- `connect()` sends the program and pauses at line 1 (`cursor` 0), so the arrow keys drive straight away. With an empty program that is also the end: drive, and the code appears.
- `go()`: with no program on the hub it sends it and runs from the top; at a pause it carries on from the cursor; at the end of the code it refuses (Finish first). It stops at the next breakpoint or the end. `step()` is the same for one line.
- An arrow key with no program on the hub sends it and pauses at line 1; that press does not drive.
- A breakpoint pauses before its line runs. Run from a pause does not stop again on the line it is paused at.
- While `phase === "paused"`, `move()`, `nudge()`, `undo()`, `mark()` work. What they drive is written into the step code at the cursor as it happens, merged by the step-code rules (and into the line before, when that is the same kind of move: `straight(200)` plus two 10 mm presses becomes `straight(220)`). `cursor` moves past the new lines; `go()` / `step()` carry on with the rest. `undo()` takes back the moves made since the last Run, Step or change to the code.
- Only the step code can be changed, and only while nothing is moving: `setNumber`, `deleteLine`, `note` and the arrow keys refuse (with a message) while a line moves or while the arc view is on screen. While the robot is live, `canChange()` above decides which lines.
- A line the hub couldn't do (`ERR`, or a `run_angle` on a motor that isn't plugged in) pauses the run with that line still next.
- `stop()` and `finish()` both end the program on the hub, as does the hub's own button: `state.debug` is `null`, `phase` is `ready` (stage `released`), and the message says to carry the robot back to the launch spot. `stop()` is for a robot that is moving (`canStop()`); at a pause it only says to use Finish.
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

## The drive screen's buttons and keys (`js/ui/`)

- The code panel's head is exactly one row in every state, with no label: the run buttons on the left, Clear run and Copy at the far end, always in the same place. The toolbar shows only the buttons that can act in the current `session.stage()` (`toolsFor()` in `main.js`); the primary one is blue and is what Enter does. In the row the primary one comes first at a fixed width (`--lead-w`): Run / Continue, Finish when Enter is Finish, or Stop while a line moves; then Step, then Finish at a pause (`f`). So Step does not move between states. With arcs on and the robot let go, Steps | Smooth arcs follows in the same row (no caption: its title and the status line say "Run as"). Each button has its glyph (Run, Step, Stop, Finish, Clear run's trash can, Copy) at 16 px with its own hue, muted at rest and full on hover or focus; on the blue primary button the glyph takes the ink. Each shows its key as a chip; when the row is tight the chips go first (`CodePanel._fitHead()` sets `data-tight` 1..4: Run as's, then Step's and Finish's, then the primary one's, which also gives up its fixed width; the glyphs only at 4). Measured: everything fits at 1366; at 1280 a pause drops Space and f, and released with arcs on drops Enter too, so there (only) Step sits further left. Clear run's and Copy's chips (`n`, `c`) show only in a panel 760 px wide or more, so the two never move; their keys are in their titles. The e2e checks one row, one-line status and the fixed Clear run / Copy at 1366 and 1280 in every state, arcs off and on.
- **Clear run** keeps its red outline in every state where there is code: it can be pressed at any time (it is off only with no code). It always asks first; when the robot is moving the confirm says so and its button is "Stop and clear", and when it is live it says the robot lets go. Confirming calls `session.startOver()`.
- The status line under the head is there whenever there is code, and always one line: the messages are written short for a 1280 px screen (no ellipsis). "Mark a spot" is the `p` keycap in the key row under the map (arcs on, Steps, the robot live), not a button in the panel.
- "Step" means one thing on this screen: the debugger's Step (Space, one line). How far one arrow press goes is the **move size**, everywhere (label, hints, settings, README, messages).
- The key hints under the move sizes (`keyHints()` in `main.js`, drawn by `controls.js`) show only the keys that work now and have **no button showing them**: the four arrows as one group, labeled "drive" (in every state; turning is implied) or "pick and turn a motor" in motor keys; `[` `]` "move size"; `u` undo; `#` note; `p` mark a spot (arcs on, Steps). Enter, Space, f, x, c, n, m, s and a are on their buttons (as chips, or in the button's title where the chip is left out), so they are not repeated. White keycaps, one row from 1280 px up (1024 may wrap, never cut); every keycap is a button doing its key's job. While the robot runs the row is empty.
- Move sizes: 10 mm · 5°, 25 mm · 10° (the default), 50 mm · 15°, 100 mm · 30°; keys `1`–`4` and `[` `]`. Nothing smaller: on a real robot a 1° turn is about 1 mm at the wheel, inside the gear lash, and a 5 mm or 1° command may land inside the drive base's tolerance without moving. The motor keys keep their five sizes (keys `1`–`5`). The buttons say mm, what the code says, in inches too (a mm ruler or the sum does the rest). One row: the "Move size" label, the sizes, and the Drive | Motor switch, all at the one control height (32 px; the e2e checks it against Drive). Each size has its own color, calm to hot (blue, green, amber, red; the motor's five add orange in the middle), as a short rule under its numbers inside the button (so the strip keeps its border all round, like Drive | Motor) and a tint when picked.
- The map column is the wider one (1.16 : 1), so the strip and the key row fit on one line down to 1280 px.
- The position readout under the map (`poseText(pose, units)`) and the map's scale bar (100 mm or 4 in) use `unitsOf(config)` / `fmtLength`.
- Numbers in the code panel: `.num-tok.live` on the line just done (changing it moves the robot), `.num-tok.locked` on lines the robot drove before that (a click shows the reason under the line).

`units` only changes what people read and type (the calibration, the summary's sizes, `sizeText()`); the setup's sizes and the code are always mm. It is picked on the Wheel size step, in the summary (its own row, "Lengths in") and in the settings, and travels in the exported file.

## The welcome and the guided setup (`js/ui/onboarding.js`, `js/core/setup_flow.js`)

Round 7 changes, from the first drive on a real hub:

- **One look.** The pixel art is gone. The team's logo (their watercolor capybara, lettering removed, on a round cream badge so it sits cleanly on the navy) and the "RunForge" wordmark are drawn by `js/ui/brand.js` for both the welcome and the top bar. Files: `img/logo-512.webp` (welcome, manifest), `img/logo-128.webp` (top bar), `img/icon-192.png` (manifest, apple-touch), `img/favicon-48.png`; about 60 KB in all. They were cut from the team's logo JPEG with Pillow: an ink mask against the paper color, connected components, keeping only those that reach above the lettering (the letters never touch the capybara), un-premultiplied against the paper, then composited onto a flat cream disc.
- **Welcome copy** is exactly two sentences, each its own line (`.welcome-line`, `nowrap` from 1024 px up; the e2e checks each is one line at 1366 and 1024).
- **Unsupported browser.** `browserProblem(navigator)` is `"mobile"` (phone or tablet, iPadOS included), `"bluetooth"` (no `navigator.bluetooth`: Safari, Firefox) or null. When it is set, the welcome opens with a big red "RunForge needs Chrome or Edge on a laptop or Chromebook" and one line of why. "Try it without a robot" still works.
- **What moved?** "Wiggle it again" is outlined in amber with an amber glyph, beside the port, above the answers. Below the answers, quiet: which ports have a motor and which don't ("Motors on B, C, D, F. Nothing to set up on A, E: they are empty or hold a sensor."), and "Found so far".
- **Wheel size.** Tape at the robot's front, drive, measure from the tape to its front (with a picture). It drives 500 mm, or a round 20 in (`calibrationDrive(units)`); inches accept decimals and fractions (`toMm`). The direction check drives 100 mm or 4 in.
- **Turns.** The robot spins `TURN_DEG` (1440) to the right. Nobody types degrees turned: a dial (drag, click, arrow keys 5° / Shift 1°, Home) or big presets (back where it started; a bit, a quarter, half a turn short or past) or a typed angle with short/past say which way it faces now, -180..180 clockwise (minus = short). Before the spacing has ever been measured, "Did it do all 4 turns?" comes first ("about" / "short" / "more"), because a guessed spacing can be off by more than half a turn. `turnTotal(angle, count)` gives the degrees really turned; `calibratedAxle()` the new spacing (short = the spacing goes UP).
- **Results** use `sizeChange(before, after, units)`: unchanged at the precision shown says "Spot on: … stays 128 mm", with no arrow and nothing struck through; a change shows to 0.1 mm or 0.01 in, enough to see it.

## The look (`css/faceplate.css`)

One stylesheet, dark only: the Faceplate house style (the flat instrument panel) in a "Warriors" skin. Navy ramp, white and blue-grey inks, the Columbia blue as the one accent, one 4 px radius, one 32 px control height, the 4/8/16/24/32/48 spacing scale, color only for state, no gradients, shadows, pills, glows or emoji, no trailing ellipses. `<meta name="color-scheme" content="dark">`; there is no light theme and no Colors setting.

Type: the "RunForge" wordmark, in the title bar and on the welcome only, is Russo One (`vendor/russo-one/`, SIL OFL, latin, 7 KB, precached): sturdy and squared like a stamped metal plate, which suits a forge and a robot without going sci-fi, and its rounded corners sit well beside the round capybara badge. Round 8 tried Chakra Petch 700 (too thin and techno at 18 px), Oxanium 800 (close, but colder and more sci-fi), Bungee (all caps, shouts) and Saira Stencil One (military). It stays real text (the welcome's `h1`). The UI is Atkinson Hyperlegible Next (`vendor/atkinson-hyperlegible/`, SIL OFL, latin subset, precached so it works offline), drawn to tell l, I, 1, O and 0 apart at a glance. The code and every value use the platform's code-editor mono (`ui-monospace, "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace`): narrow and familiar, one mono everywhere.

Where the app departs from the house law on purpose:

- **The state band** is a full-width solid status color, so a kid reads HANDS OFF / READY / DRIVING / CARRY BACK from across the table. Flat, slim, square; its icon at text size.
- **The code text is a step larger than the UI** (15 px on a 24 px line; it was 17 px until round 8, which fit too few lines): it is the lesson. The panel's chrome follows the law.
- **The welcome and the first-run setup are large.** Kids answer these from across a table, so they are the one exception to the single control height and the 18 px heading: headings 26–34 px, body 18–20 px, the primary button 60 px tall, other buttons 44–52 px ("Wiggle it again" and the dial presets 52), the "What moved?" answers as big tiles with 18 px words, the logo at 152 px and the wordmark at 44–64 px (in Russo One, above). Still flat, square-cornered and in the palette. Robot setup (the summary, reopened from the drive screen) uses the same screens, so it is large too. Below 800 px tall they tighten so a step fits a 1366×768 screen. The e2e checks the sizes.
- **The team's logo** is a picture in its own round frame; the map, the dial and the robot pictures are drawings in flat lines.

`tests/web/e2e/screens.mjs` saves the main screens at 1440×900 and 1366×768 for a design review (welcome, wiggle, turn dial, summary, the drive screen empty, plotting, carried back, running, paused, the copy dialog, settings, arcs on, motor keys).

## Deploying

A push to `main` that touches `web/` runs `.github/workflows/pages.yml`: the Node tests, then the Pages deploy. If the deploy step fails with "No artifacts named github-pages were found", that is a hiccup on GitHub's side, not the build: re-run the failed job from the Actions tab.

## Arcs that barely bulge

`arcLeg()` writes a leg as a straight line (aim, then drive) when the arc would bulge less than `FLAT_MM` (15 mm) off the line to the spot: bulge = (distance / 2) x tan(sweep / 4). Without it, a path that ends almost dead ahead came out as `arc(radius=-11892, angle=4)`: correct arithmetic, useless code. The terminal app has no such rule, so the tests that compare with its output pass `flatMm = 0`.
