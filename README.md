# RunForge

**Drive it · mark it · forge the code.** RunForge is a full-screen keyboard app for [Pybricks](https://pybricks.com) robots (SPIKE Prime and other Pybricks hubs). You drive your robot to a mission spot with the arrow keys. RunForge writes the Pybricks code to drive there again, both step by step and as smooth arcs through the spots you marked. Then it re-runs that code so you can test whether it repeats.

It was built for the Capybara Warriors' FIRST LEGO League season, and they're sharing it with other teams. The code is AI-written (Claude), and the coaches provide it the way they'd provide a laptop. What a team owns is how it uses the tool: which spots it marks, which attempts it compares, and which run it keeps because it repeats.

## What you need

- A hub running **Pybricks firmware 3.3 or newer** (flash it at [code.pybricks.com](https://code.pybricks.com)), with a Bluetooth name you know.
- A laptop with Bluetooth: **Windows 10/11**, macOS or Linux. Chromebooks can't run it.
- On Windows, use **Windows Terminal** (the default on Windows 11). The old console can't draw the map.

## Install

### Windows: no install

1. Download `runforge.exe` from the [latest release](https://github.com/capybara-warriors/runforge/releases/latest).
2. Put it in a folder of its own, for example `Documents\RunForge`.
3. Double-click it. The first time, it makes `robot.toml` next to it and tells you where. Open that file in Notepad, set your hub name, ports and wheel sizes (see below), then start RunForge again.

Windows SmartScreen may warn about an unknown app, because the file isn't signed. Click **More info → Run anyway**.

### Any computer, with uv

[uv](https://docs.astral.sh/uv/) installs Python and everything else for you:

```
uvx --from git+https://github.com/capybara-warriors/runforge runforge init
uvx --from git+https://github.com/capybara-warriors/runforge runforge
```

To install it as a plain `runforge` command, run `uv tool install git+https://github.com/capybara-warriors/runforge`.

## Set up your robot: `robot.toml`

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

## Using it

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

**Try it without a robot:** `runforge --replay` drives a pretend robot. **Showing off:** `runforge --demo` adds bigger steps and faster speeds.

Saved attachments (a name and their gears) go in `attachments.json` next to `robot.toml`. Keep that folder in your team's git repo so every laptop shares them.

## How it works, briefly

- **One Bluetooth connection.** A hub stops advertising while a program runs, so RunForge connects once and swaps programs over the same link.
- **Dead reckoning.** Position comes from encoder distance × gyro heading, as the hub reports after every move.
- **Two kinds of code.** *Step code* merges the moves into a few `straight()` / `turn(..., absolute=True)` lines. *Arc code* drives a straight where you drove a line and an `arc()` where you swerved, through every marked spot. It backs up where you backed up and stops wherever an arm moved.
- **Whole numbers.** Pybricks truncates decimal arguments to `straight()`, `turn()` and `arc()`, so every number is rounded, and each leg starts from where the rounded previous leg really ends.

`src/runforge/path_math.py` has the maths, and `src/runforge/app.py` has the app.

## Developing

```
uv run runforge --replay     # run from a checkout
uv run pytest                # tests
```

Pushing a tag like `v1.0.1` makes GitHub Actions build `runforge.exe` on Windows and attach it to a release.

## License

MIT. Made by the Capybara Warriors (FLL). Teams are welcome to use it, change it, and send improvements.
