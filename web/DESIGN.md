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
S 150 90 1                           (the arrow keys' speed; a move that gets stuck gives up: see below)
X                                    (let go of the wheels, when the code has finished)
N                                    (start the song: see "The song")
Q                                    (quit)
```

It prints `CALIBRATING`, `BAT`, `TOL mm deg` (the drive base's own "done" tolerances, see below), `DEBUG READY`, then `AT d h c d` (distance mm, heading degrees, the two attachment motors' angles) and `BAT` after every command, `ERR text` before the `AT` if a command failed, and `STALLED` before the `AT` of an arrow-key move that got stuck. Inside the app the right attachment motor is always `C` and the left one `D`, whatever ports they are on; the setup says which ports.

`robot.reset()` runs once, at the green light, so heading 0 is the way the robot faces on the launch spot, and the program keeps running through every pause, change and arrow key until it is stopped or sent back to the start. So the heading that `turn(..., absolute=True)` counts from never changes in the middle of a run: Pybricks measures an absolute turn in the drive base's own heading, the one `robot.angle()` reports (`pbio_drivebase_drive_turn` in `lib/pbio/src/drivebase.c`), and an arrow-key turn moves along that same heading.

Absolute turns need Pybricks 4.0 or newer (they arrived in 4.0.0b5).

### Arrow-key moves land where they were asked

On a real robot a 15° press must be written as 15, the next press must go at once, and the robot must not sit humming. What the Pybricks source says (`pybricks-micropython`, master, November 2026; files under `lib/pbio/src/` unless named):

- **When a move is done.** `DriveBase.done()` and `wait=True` are both `pbio_drivebase_is_done()` (`drivebase.c`; `pybricks/robotics/pb_type_drivebase.c`): both the distance and the heading controller report complete. `pbio_control_check_completion()` (`control.c`) says complete once the planned time is over, the speed is under `speed_tolerance` and the position is within `position_tolerance` of the target. `target_tolerances(speed, position)` sets exactly those two numbers (`pbio_control_settings_set_target_tolerances()`, `control_settings.c`). `stall_tolerances()` does not take part in `done()` for `straight()`/`turn()`: it only sets when `stalled()` says yes.
- **The default tolerance is what the motors can be sure of reaching.** `drivebase_adopt_settings()` (`drivebase.c`) sets `position_tolerance = actuation_max / pid_kp`, "so we always apply enough proportional torque to keep moving near the end", with kp halved for drive bases and no integral term (`pid_ki = 0`). For SPIKE motors (precision profile 11, `servo.c` and `motor/servo_settings.c`) that is about 26° of motor turn: about 13 mm with 56 mm wheels and about 13° of heading with 112 mm between them. The hub reports the real numbers at the green light (`TOL`). A tighter tolerance means a remaining error whose proportional torque is less than the motors' maximum, and with gear lash and friction it can be less than what it takes to move at all, so the robot never becomes done.
- **The hum.** With `then=Stop.HOLD` (the default) the controller keeps actuating after done (`pbio_control_update()`, `control.c`: an active completion type keeps the PID torque on): torque = kp × the error left. An error of a degree or two gives a small torque that can't overcome friction, so the motors are powered without turning, and they hum faintly. That is HOLD doing its job, as long as it holds. With a tolerance tighter than the motors can reach (2 mm, 1° was tried) a move waits for a "done" that cannot come, so the hum is heard as a wait.
- **The next move starts from the target, not from where the robot stopped.** `straight()` and `turn()` call `pbio_control_start_position_control_relative()` (`control.c`), which, while the controller is active (it is, under HOLD), adds the new distance to the current *reference*, and after the trajectory's end the reference is the previous target. That holds for both controllers: a `straight()` is a heading change of 0 from the heading reference (`pbio_drivebase_drive_relative()`), so a robot that stopped 2° short still drives the next straight along the commanded heading (with the gyro on, the heading controller measures the gyro, `pbio_drivebase_get_state_control()`, and steers toward it), and a relative `turn(15)` turns 15° from the previous target heading, not from the measured one. `turn(n, absolute=True)` aims at n directly (`pbio_drivebase_drive_turn()`). So the asked number is the truth for the next move.
- **A move that gets stuck never becomes done.** Against a wall the torque saturates, the trajectory pauses (`pbio_control_get_ref_time()`, `pbio_position_integrator_pause()`), the planned time never ends, and `done()` stays false for ever; `stalled()` becomes true once that has lasted `stall_time` (200 ms by default; `pbio_position_integrator_stalled()`, `pbio_drivebase_is_stalled()`). The paused reference is where the robot got to, not the target.

What the hub program does now: the drive base keeps its own tolerances for every move, the code lines and the arrow keys alike, and nothing waits after `done()`. The arrow keys' `S 150 90 1` only switches on the stuck check: an arrow-key move is started with `wait=False` and the program loops on `robot.done()`; if `robot.stalled()` comes first it prints `STALLED`, calls `robot.stop()` and `robot.straight(0, wait=False)` (hold where it really is, so the next move starts from there instead of pushing on), and answers. No extra settle time: the next move starts from the target whether or not the robot has crept the last degree in, so waiting would buy nothing for the code. A press made while a move is under way waits its turn in the app and goes out the moment the `AT` comes back. Code lines run as the copied code does (`wait=True`): one that gets stuck still pushes until Stop, as it would in the team's own program.

What the app writes (`Session._landing()`, `_moved()`): `state.jog.pose` and the session's distance reference are the drive base's targets. A move counts as landed when the hub said neither `STALLED` nor `ERR` and the measured result is within the reported tolerance plus a margin (`LANDING_MARGIN`, 2 mm and 2°: `robot.distance()` is whole mm and `AT` is read a moment after `done()`): a straight within that of the asked distance, with the heading within that of the heading it holds; a turn with the heading within that of the commanded heading (previous target plus the asked degrees; an absolute turn aims at its number). Landed: the asked number goes into the code, a turn as the commanded heading (the code line is an absolute heading), and the map's robot is put on that target. Not landed (stuck, ERR, or far off because something pushed it): the measured numbers, as the robot really is; from then on the targets are those. The same rule applies to undo and to a changed number on the line just done. When the arrow keys start at a pause the robot is put where the code so far ends (`simulate()`), facing the code's heading when the drive base still holds it (it does after code lines; not after the wheels were let go at the end of a run) and the measured heading is within the tolerance of it.

The pretend hub models this (`hub.landing`): `short` makes every move stop that far short of its target and hold, the next starting from the target; `blocked` makes a move get 40% of the way and, with the arrow keys, say `STALLED`. The tests press 15° twice and drive 50 mm with the robot landing 2 mm and 2° short (written 15, 30, 50), drive and turn while blocked (written as far as it got), and check a second press goes out as soon as the first answers.

To check on the real robot:

1. Press 15° (size 3) right twice, and 50 mm forward: the code says `turn(15, …)`, `turn(30, …)` (merged into one line) and `straight(50)`.
2. Press keys quickly one after another: each press starts as soon as the robot stops; there is no pause of a second or more.
3. Listen after a press: a faint hum while the robot stands may remain (that is HOLD); it should not come with a wait. Tell us if it is loud or the robot creeps.
4. Turn 5° six times, then drive 100 mm and measure: the robot should face 30° (within a couple of degrees) and drive along that heading, not along a heading a few degrees short.
5. Drive into a wall with the 100 mm size: within about half a second the robot stops pushing, the message says it got stuck, and the code says how far it really went.
6. Push the robot by hand while it holds, then press a key: the code follows the target as long as the push was within the tolerance; a big push shows in the numbers.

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

- The code panel's head is exactly one row in every state, with no label: the run buttons on the left, Clear run and Copy at the far end, always in the same place. The toolbar shows only the buttons that can act in the current `session.stage()` (`toolsFor()` in `main.js`); the primary one is blue and is what Enter does. In the row the primary one comes first at a fixed width (`--lead-w`): Run / Continue, Finish when Enter is Finish, or Stop while a line moves; then Step, then Finish at a pause (`f`). So Step does not move between states. With arcs on and the robot let go, Steps | Smooth arcs follows in the same row (no caption: its title and the status line say "Run as"), each with a glyph of what it does: a path of straight lines with sharp corners for Steps, the same path with the corners rounded for Smooth arcs (`pathSharp`, `pathRound` in `dom.js`, drawn on the house 16 grid; sky and aqua, muted at rest, full when hovered, focused or picked). Each button has its glyph (Run, Step, Stop, Finish, Clear run's trash can, Copy) at 16 px with its own hue, muted at rest and full on hover or focus; on the blue primary button the glyph takes the ink. Each shows its key as a chip; when the row is tight the chips go first (`CodePanel._fitHead()` sets `data-tight` 1..4: Run as's, then Step's and Finish's, then the primary one's, which also gives up its fixed width; the glyphs only at 4). Measured: at 1366 a pause keeps every chip; released with arcs on drops Run as's, Step's and Enter (data-tight 3) at 1366 and 1280 since Run as has its glyphs, so there (only) Step sits further left; at 1280 a pause drops Space and f. Clear run's and Copy's chips (`n`, `c`) show only in a panel 760 px wide or more, so the two never move; their keys are in their titles. The e2e checks one row, one-line status and the fixed Clear run / Copy at 1366 and 1280 in every state, arcs off and on.
- **Clear run** keeps its red outline in every state where there is code: it can be pressed at any time (it is off only with no code). It always asks first; when the robot is moving the confirm says so and its button is "Stop and clear", and when it is live it says the robot lets go. Confirming calls `session.startOver()`.
- The status line under the head is there whenever there is code, and always one line: the messages are written short for a 1280 px screen (no ellipsis). "Mark a spot" is the `p` keycap in the key row under the map (arcs on, Steps, the robot live), not a button in the panel.
- "Step" means one thing on this screen: the debugger's Step (Space, one line). How far one arrow press goes is the **move size**, everywhere (label, hints, settings, README, messages).
- The key hints under the move sizes (`keyHints()` in `main.js`, drawn by `controls.js`) show only the keys that work now and have **no button showing them**: the four arrows as one group, labeled "drive" (in every state; turning is implied) or "pick and turn a motor" in motor keys; `[` `]` "move size"; `u` undo; `#` note; `p` mark a spot (arcs on, Steps). Enter, Space, f, x, c, n, m, s and a are on their buttons (as chips, or in the button's title where the chip is left out), so they are not repeated. White keycaps, one row from 1280 px up (1024 may wrap, never cut); every keycap is a button doing its key's job. While the robot runs the row is empty.
- Move sizes: 10 mm · 5°, 25 mm · 10° (the default), 50 mm · 15°, 100 mm · 30°; keys `1`–`4` and `[` `]`. Nothing smaller: on a real robot a 1° turn is about 1 mm at the wheel, inside the gear lash, and a 5 mm or 1° command may land inside the drive base's tolerance without moving. The motor keys have four sizes of their own in the same strip, 5°, 15° (the default), 45°, 90° (`MOTOR_STEPS`), with the same keys; nothing smaller than 5° for the same reason. The buttons say mm, what the code says, in inches too (a mm ruler or the sum does the rest). One row: the "Move size" label, the sizes, and the Drive | Motor switch, all at the one control height (32 px; the e2e checks it against Drive, and in motor keys checks the four sizes, their colors and one height). Each size has its own color, calm to hot (blue, green, amber, red, the same four for the motor sizes), as a short rule under its numbers inside the button (so the strip keeps its border all round, like Drive | Motor) and a tint when picked.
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

A push to `main` that touches `web/` runs `.github/workflows/pages.yml`: the Node tests, then the Pages deploy. The deploy step sometimes fails with "No artifacts named github-pages were found" although the upload just succeeded, so the workflow tries it a second time after 30 seconds. If both tries fail, re-run the failed job from the Actions tab.

## Arcs that barely bulge

`arcLeg()` writes a leg as a straight line (aim, then drive) when the arc would bulge less than `FLAT_MM` (15 mm) off the line to the spot: bulge = (distance / 2) x tan(sweep / 4). Without it, a path that ends almost dead ahead came out as `arc(radius=-11892, angle=4)`: correct arithmetic, useless code. The terminal app has no such rule, so the tests that compare with its output pass `flatMm = 0`.
