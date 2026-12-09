# RunForge

**Drive it · fix it · forge the code.** RunForge is a keyboard tool for [Pybricks](https://pybricks.com) robots (SPIKE Prime and Robot Inventor hubs). You drive your robot to a mission spot with the arrow keys. RunForge writes the Pybricks code to drive there again, then runs that code a line at a time so you can see where it goes wrong and fix it.

It was built for the Capybara Warriors' FIRST LEGO League season, and they're sharing it with other teams. The code is AI-written (Claude), and the coaches provide it the way they'd provide a laptop. What a team owns is how it uses the tool: where it drives, which attempts it compares, and which run it keeps because it repeats.

## Use it in your browser

**Open [capybara-warriors.github.io/runforge](https://capybara-warriors.github.io/runforge/) in Chrome or Edge.** There is nothing to install and no account: it works on Windows, Mac, Chromebooks and Linux, the same way [Pybricks Code](https://code.pybricks.com) does, and it keeps working offline once it has loaded.

You need a hub running **Pybricks firmware 4.0 or newer** (install it at [code.pybricks.com](https://code.pybricks.com)) and a laptop with Bluetooth. Safari and Firefox can't talk to a hub, and neither can an iPad.

1. **Set up your robot, once.** Turn the hub on, press **Connect** and pick it from the list. Give the robot a name. RunForge wiggles each motor and asks what moved (the left wheel, rolling forward?), so there are no ports to look up, and it shows you the port letter it found. Two short calibration drives measure your wheels (you can skip them and do them later). Then say which attachments are on the robot and pick their gears from a list of LEGO gear sizes. The last screen lists everything RunForge now knows about your robot in plain words. It is always there under **Robot setup**: change one part when the robot changes, save the setup to a file to share with the rest of the team, or set up a different robot.
2. **Drive.** Put the robot on its launch spot. When the light turns green, the arrow keys drive it, and every move appears in the code panel as you make it: a few `straight()` and `turn()` lines. Pick how far each press goes with the move size (10, 25, 50 or 100 mm, and 5, 10, 15 or 30 degrees; keys `1`–`4`, or `[` and `]`). `u` takes the last move back, and the robot really drives it back. `m` switches the arrows to the attachment motors, with their own four sizes (5, 15, 45 or 90 degrees, same keys).
3. **Finish, carry it back, run it.** One rule for Enter: while the robot is live and away from the launch spot, Enter means **Finish**; once it has let go, Enter means **Run**.
   - **Finish** (Enter) ends the program on the hub, so the motors let go and the wheels don't fight you when you pick the robot up. The code stays, and the cursor goes back to line 1.
   - Carry the robot back to the launch spot. Nothing moves until you press **Run** (Enter) or **Step** (Space). Then the gyro gets ready (hands off) and it goes.
   - Click a line number to put a **breakpoint** there: Run pauses before that line.
   - **Stop** (`x`) is on screen whenever a run can move the robot, and stops it at once. Then carry it back and run again.
   - At the end of a run the robot is still live, so the arrow keys can add more moves. Enter is Finish again, never a second run from where the robot stands.
4. **Fix it.** This is the part worth learning: run to where it goes wrong, and fix it there.
   - Paused part-way, **Continue** (Enter) runs on, **Step** (Space) does one line, and **Finish** (`f`) gives up this run so you can carry the robot back.
   - At a pause, the arrow keys drive the robot, and what you drive is written into the code right there. If the robot stopped 20 mm short, tap forward twice and `straight(200)` becomes `straight(220)`. Then Continue or Step carries on with the rest.
   - Click a **number** in the code to change it: type a new one, or press up and down to change it by the move size. While the robot is live, the line it has just done is the one to change, and the robot moves by the difference (`straight(99)` to `straight(199)` drives 100 mm on), so the robot and the code always agree. Lines it hasn't reached yet can change too (nothing moves). Lines it drove before that are locked: press Finish first. Once the robot has let go, any number can change and any line can go; nothing moves, and the next run uses them.
   - Delete a line you don't want, or add a note (`#`). **Clear run** (`n`) empties the code. It works at any time and always asks first; if the robot is moving or live, it says so, and clearing stops the robot.
5. **Copy it.** Three ways, depending on what your team already has:
   - **Just the moves**, to paste into a program you already have. The settings say what your program calls the robot and its motors.
   - **A complete program** that runs as pasted into Pybricks Code.
   - **A starter kit**: `bot.py`, `main.py` (a menu of runs on the hub's buttons) and `run_A.py`, for a team starting from nothing.

| Keys | What they do |
|---|---|
| ← ↑ → ↓ | drive (up/down = straight, left/right = turn) whenever the robot is waiting; the moves go into the code where the robot is |
| `[` `]` or `1`–`4` | move size (the drive keys and the motor keys each keep their own) |
| `u` | undo the last move |
| `#` | add a note to the code |
| `m` | motor keys and back: ← → pick an attachment motor, ↑ ↓ turn it by the move size |
| Enter | the main button: **Run** (once the robot has let go), **Continue** (at a pause), **Finish** (at the end, or while you drive) |
| Space | step: run one line, then pause |
| `f` | Finish from a pause part-way: give up this run and carry the robot back |
| `x` | stop the robot now (while a run moves it) |
| `b` | breakpoint on the picked line |
| `n` | clear the run (empties the code; asks first, and stops the robot if it is moving) |
| `c` | copy the code |

Under the move sizes, keycaps show the keys that work right now and have no button of their own (the arrows, `[` `]`, `u`, `#`, `p`): click one and it does what its key does. The position under the map and the map's scale are in inches or millimeters (inches in a US English browser, millimeters elsewhere); the code and the move sizes are always millimeters, because that is what Pybricks uses.

The code is made of `straight()`, `turn()`, `arc()`, `run_angle()`, `set_gears()` and `wait()` lines, and notes. The app is dark only, navy, so it reads the same on any classroom screen.

**A song, just for fun.** The robot plays a short tune when a run starts from the launch spot. Pick one, leave it on random or turn it off under **Song** in the menu; it stays out of the code you copy unless you ask for it.

**Try it without a robot:** press "Try it without a robot" on the first screen, or open [capybara-warriors.github.io/runforge/?demo](https://capybara-warriors.github.io/runforge/?demo).

**Smooth arcs** are off to begin with, because most runs are straights and turns. Turn them on in the settings and you can mark must-hit spots (`p`) and get a second version of the code that swoops through them with `arc()`. Which one runs is picked with **Steps | Smooth arcs** (`s` / `a`), which is on screen once the robot has let go (after Finish, or before the first run): that is the moment to choose how to run it. Driving always writes the Steps; an arrow key at the end of a Smooth arcs run goes back to the Steps and drives.

The rest of this page is about the older terminal app, which does the same job from a terminal window. It is still here for teams that prefer it.

## The terminal app

### What you need

- A hub running **Pybricks firmware 4.0 or newer** (the code uses absolute turns, which arrived in 4.0; flash it at [code.pybricks.com](https://code.pybricks.com)), with a Bluetooth name you know.
- A laptop with Bluetooth: **Windows 10/11**, macOS or Linux. Chromebooks can't run it.
- On Windows, use **Windows Terminal** (the default on Windows 11). The old console can't draw the map.

### Install

#### Windows: no install

1. Download `runforge.exe` from the [latest release](https://github.com/capybara-warriors/runforge/releases/latest).
2. Put it in a folder of its own, for example `Documents\RunForge`.
3. Double-click it. The first time, it makes `robot.toml` next to it and tells you where. Open that file in Notepad, set your hub name, ports and wheel sizes (see below), then start RunForge again.

Windows SmartScreen may warn about an unknown app, because the file isn't signed. Click **More info → Run anyway**.

#### Any computer, with uv

[uv](https://docs.astral.sh/uv/) installs Python and everything else for you:

```
uvx --from git+https://github.com/capybara-warriors/runforge runforge init
uvx --from git+https://github.com/capybara-warriors/runforge runforge
```

To install it as a plain `runforge` command, run `uv tool install git+https://github.com/capybara-warriors/runforge`.

### Set up your robot: `robot.toml`

`runforge init` writes this file in the current folder. RunForge looks for `./robot.toml` first, then in your user settings folder (`%APPDATA%\RunForge` on Windows, `~/.config/runforge` elsewhere). Run `runforge where` to see which file it's using, and `runforge check` to test it.

```toml
team = "Capybara Warriors"   # shown at the top of the screen
hub = "capy"                 # the hub's Bluetooth name

[drive]
left_port = "F"
left_direction = "counterclockwise"   # the way it turns when the robot drives forward
right_port = "B"
right_direction = "clockwise"
wheel_diameter = 55.3                 # mm, calibrated
axle_track = 128.3                    # mm, calibrated

[attachments]                         # two attachment motors; an empty port is fine
left_port = "D"
left_direction = "clockwise"
right_port = "C"
right_direction = "counterclockwise"

[code]                                # the names the copied code uses
left_motor = "left_arm"
right_motor = "right_arm"
set_gears = "set_gears"
```

**Calibrate the two sizes.** The code comes from the robot's own encoders and gyro, so wrong sizes give wrong distances. Drive 500 mm and measure how far the robot really went, then scale `wheel_diameter` by real ÷ 500. Turn 4 × 360°, see how far it really turned, and scale `axle_track` by 1440 ÷ real.

**Make the code paste into your program.** `runforge starter` prints a program header for your robot. It sets up the same `robot`, the two arm motors under your `[code]` names, and a `set_gears()` function. Paste it at the top of your mission program, and RunForge's copied code runs as is. If your program already has its own names (`bot.front_left_attach`, say), put those in `[code]` instead.

### Using it

Run `runforge` (or double-click `runforge.exe`) with the hub on and blinking blue, and the robot on its launch spot. It connects, waits for the gyro (the hub light goes red, then green), and goes straight into driving.

| Keys | What they do |
|---|---|
| ← ↑ → ↓ | drive (up/down = straight, left/right = turn) |
| `[` `]` · `-` `+` | step size · speed |
| `p` | mark a **must-hit spot** (the arc code goes through it), and name it |
| `#` | add a note to the code |
| `u` | undo the last move (the robot really drives it back) |
| `m` | switch to **motor keys**: ← → pick an arm motor, ↑ ↓ turn it one step, `g` puts gears on it, `a` saves a new attachment |
| Enter | done: keep this drive as an attempt |
| `s` · `a` | drive the attempt's **step** code · **arc** code from the launch spot |
| Enter / space | run it again |
| `n` · Tab | new attempt · pick an attempt |
| `1` · `2` | copy the step · arc code to the clipboard |
| `c` `v` · `d` `f` | after a run arrives: spin the right · left arm motor to test it there |
| `x` · `q` | stop · quit (every attempt's code is printed when you quit) |

When you quit, every attempt's code is printed in the terminal. Paste whichever one repeated into your mission program.

**A song, just for fun.** The robot plays a short tune when a run starts from the launch spot. Pick one, leave it on random or turn it off under **Song** in the menu; it stays out of the code you copy unless you ask for it.

**Try it without a robot:** `runforge --replay` drives a pretend robot. **Showing off:** `runforge --demo` adds bigger steps and faster speeds.

Saved attachments (a name and their gears) go in `attachments.json` next to `robot.toml`. Keep that folder in your team's git repo so every laptop shares them.

## How it works, briefly

- **One Bluetooth connection.** A hub stops advertising while a program runs, so RunForge connects once and swaps programs over the same link.
- **Dead reckoning.** Position comes from encoder distance × gyro heading, as the hub reports after every move.
- **Two kinds of code.** *Step code* merges the moves into a few `straight()` / `turn(..., absolute=True)` lines. *Arc code* drives a straight where you drove a line and an `arc()` where you swerved, through every marked spot. It backs up where you backed up and stops wherever an arm moved.
- **Whole numbers.** Pybricks truncates decimal arguments to `straight()`, `turn()` and `arc()`, so every number is rounded, and each leg starts from where the rounded previous leg really ends.

`src/runforge/path_math.py` has the math, and `src/runforge/app.py` has the terminal app. The web app is in `web/`; `web/DESIGN.md` says how it is put together.

## Developing

```
uv run runforge --replay     # the terminal app, from a checkout, with a pretend hub
uv run pytest                # its tests

python3 -m http.server -d web 8000        # the web app: open http://localhost:8000/?demo
node --test "tests/web/*.test.mjs"        # its tests (Node 22 or newer)
```

The web app has no build step: `web/` is served as it is. Pushing to `main` publishes it to GitHub Pages.

Pushing a tag like `v1.0.1` makes GitHub Actions build `runforge.exe` on Windows and attach it to a release.

## License

MIT. Made by the Capybara Warriors (FLL). Teams are welcome to use it, change it, and send improvements.
