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

Three MicroPython programs, each starting with a marker comment so the pretend hub knows what it was sent.

**`# runforge:jog`**: the jog program. Same commands and replies as the Python app:

```
laptop -> hub, one per line        hub -> laptop
F 10        drive 10 mm (- = back)  CALIBRATING   gyro not ready, light red
T -5        turn 5 degrees left     BAT 7900      battery millivolts
S 80 45     set speeds              JOG READY     light green, heading zeroed
M C 300     spin motor C (0 stops)  AT d h c d    after every command: distance mm, heading
A C 200 -90 turn motor C -90        degrees, then the two attachment motors' angles
G C 12,28/12,20   gears on motor C (G C - = none)
Q           quit                    DONE
```

Inside the app the right attachment motor is always `C` and the left one `D`, whatever ports they are on; the setup says which ports. `robot.reset()` runs at the green light, so heading 0 is the way the robot faces on the launch spot.

**`# runforge:debug`**: runs an attempt's code one line at a time. It is the jog program with a few more commands: the app reads each code line (`js/core/lines.js`), sends it as one command when it is that line's turn, and waits for `AT`. The hub never holds the code, so stepping, breakpoints, an edit to a line that hasn't run yet and jogging in the middle are all the same thing to it: the next command.

```
laptop -> hub                        the code line it stands for
F 200                                robot.straight(200)
T 90                                 robot.turn(90)          (also a jog turn)
H 90                                 robot.turn(90, absolute=True)
R 150 45                             robot.arc(radius=150, angle=45)
A C 200 -90                          right_arm.run_angle(200, -90)
GG 12,36 -                           set_gears(left=[12, 36])   (left, then right; - = none)
W 500                                wait(500)
S 350 350                            (speeds: test-run speed for code lines, jog speed for arrow keys)
X                                    (let go of the wheels, when the code has finished)
```

It prints `CALIBRATING`, `BAT`, `DEBUG READY`, then `AT d h c d` and `BAT` after every command, and `ERR text` before the `AT` if a command failed. `robot.reset()` runs once, at the green light, and the program keeps running through every pause, edit and jog until the code is stopped or sent back to the start. So the heading that `turn(..., absolute=True)` counts from never changes in the middle of a run: Pybricks measures an absolute turn in the drive base's own heading, the one `robot.angle()` reports (`pbio_drivebase_drive_turn` in `lib/pbio/src/drivebase.c`), and a jog turn moves along that same heading.

Absolute turns need Pybricks 4.0 or newer (they arrived in 4.0.0b5).

**`# runforge:setup`**: used by the first-run setup, before the app knows anything about the robot.

```
laptop -> hub                               hub -> laptop
                                            PORTS ABDF     the ports with a motor plugged in
                                            SETUP READY
W A 180       turn the motor on port A      OK
              180 degrees, clockwise
D A ccw B cw 56 112   build a drive base    OK   (ERR text if it could not)
              (left port, direction, right
              port, direction, wheel, axle),
              gyro off
F 500         drive straight                AT distance angle
T 1440        turn                          AT distance angle
Q                                           DONE
```

## Moves, and the code made from them (`js/core/`)

The path is one ordered list of moves; both kinds of code are built from it, and undo takes the newest one back:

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

An attempt's code starts as what `stepsCode()` / `arcCode()` make from its moves. The first edit (typed, or jogged in at a pause) turns it into the attempt's own list of lines, kept in `attempt.code.steps` / `attempt.code.arc` with RunForge's own names; the screen shows them with the team's names.

The debugger runs these lines and nothing else, so a line is one of:

```
robot.straight(200)                 robot.turn(90)      robot.turn(90, absolute=True)
robot.arc(radius=150, angle=45)     left_arm.run_angle(200, 90)
set_gears(left=[12, 36])            wait(500)           # a note      (or an empty line)
```

each with an optional `# note` after it. Numbers are whole. `parseLine(text, names)` gives `{ok: true, stmt}` or `{ok: false, error}` with the error in words a kid can act on; `renderLine(stmt, names)` writes a line back the one standard way; `wireCommand(stmt)` is what goes to the hub. Every line it accepts is valid Python, so the three copy outputs still compile.

## The session (`js/core/session.js`)

`Session` is the app without a screen: it owns the connection state, the jog (pose, queue, undo), the attempts, their code and the debugger. The UI calls its methods and redraws on `change`. It is tested in Node against the pretend hub.

`state.phase` is one of `disconnected`, `connecting`, `ready`, `uploading`, `calibrating`, `jog` (driving a new attempt), `driving` (a code line is moving the robot), `paused` (the debugger is waiting: the arrow keys work), `lost`.

### The debugger

```js
state.debug = null            // no code is loaded on the hub
state.debug = {
  index,                      // which attempt
  kind,                       // "steps" | "arc"
  status,                     // "starting" (uploading, gyro) | "running" (a line is moving) | "paused" | "finished"
  cursor,                     // the line that runs next (lines.length when finished); lines before it have run
  current,                    // the line moving right now, or null
  jogged,                     // how many code lines the arrow keys have added at this pause
}

session.code(kind, names?)         // the selected attempt's lines, as shown (edits included)
session.isEdited(kind)             // the code is no longer just what was driven
session.breaks(kind)               // [line index, ...] of the breakpoints, sorted
session.toggleBreak(i, kind)       // on a note or empty line it lands on the next code line

session.checkLine(text)            // {ok: true} | {ok: false, error}, for checking while typing
session.editLine(i, text, kind)    // same result; on ok the line is replaced (written the standard way)
session.insertLine(i, text, kind)  // same result; inserts before line i (i = length adds at the end)
session.deleteLine(i, kind)        // true | false
session.revertCode(kind)           // throw the edits away: back to what was driven

await session.go(kind)             // Run: from the top if nothing is loaded, else on from the pause, to the next breakpoint or the end
await session.step(kind)           // one line, then pause
await session.stop()               // stop the robot now (ends the program on the hub)
await session.restart()            // back to the start: ends the program, nothing is "run" any more
```

- A breakpoint pauses before its line runs. Run from a pause does not stop again on the line it is paused at.
- Code can be edited whenever no line is moving. `editLine` and friends return `{ok: false, error}` while one is.
- While `phase === "paused"` (status `paused` or `finished`), `move()`, `nudge()`, `undo()` and `note()` work as in a jog. What they drive is written into the code at the cursor as it happens, merged by the step-code rules (and into the line before, when that is the same kind of move: `straight(200)` plus two 10 mm presses becomes `straight(220)`). `cursor` moves past the new lines; `go()` / `step()` carry on with the rest.
- A line the hub couldn't do (`ERR`, or a `run_angle` on a motor that isn't plugged in) pauses the run with that line still next, so changing or deleting it and pressing Run carries on.
- After `stop()` or `restart()`, or when the hub's button ends the program, `state.debug` is `null`: the next `go()` / `step()` sends the program again and starts at the top, so the robot must be on its launch spot.
- Picking another attempt, or starting a new one, ends a debug session.

## The setup (`js/core/config.js`)

One JSON object, saved in the browser's `localStorage` and exported or imported as `runforge-setup.json`:

```js
{
  version: 1,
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
}
```

A direction is the way the motor turns when the robot drives forward (drive motors) or when the arm moves the way the team calls "up" (attachment motors).
