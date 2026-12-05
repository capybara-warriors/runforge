# RUNFORGE: drive a Pybricks robot to a mission spot with the arrow keys, and it writes
# the code to drive there again. It connects to the hub ONCE and keeps the connection,
# so it can stop a program and send the next one (a running hub can't be found by a new
# connection). Every jog is kept as an attempt (A, B, C...) so you can compare them.
# The robot itself (ports, wheels, the names the code uses) comes from robot.toml: see
# config.py. Keys:
#   arrows drive, p marks a must-hit spot (and asks for its name), # adds a note to the
#   code, u undoes the last move, motor move, mark or note, Enter = done
#   n  new attempt   s / a  drive the step or arc code   Enter / space  again
#   c v / d f  spin the attachment motors: tap to start, tap to stop. While jogging that
#              goes into the code as a run_angle(); once a run has arrived it's a test
#   m  motor keys (and back): ← → pick a motor, ↑ ↓ turn it one step, [ ] - + its step
#      and speed, g puts a saved attachment's gears on it, a adds a new attachment
#   Tab  pick an attempt
#   1 / 2  copy steps / arc   x  stop   Backspace twice  clear all   c  reconnect   q  quit
# Testing without a hub: runforge --replay uses a fake hub that "runs" programs and jog
# moves. Demo driving: runforge --demo adds bigger steps and faster speeds to [ ] and - +,
# and starts on the biggest and fastest.

import ast
import asyncio
import contextlib
import io
import json
import os
import random
import re
import sys
import tempfile
import time
from math import cos, radians, sin

from rich import box
from rich.align import Align
from rich.console import Console, Group
from rich.layout import Layout
from rich.live import Live
from rich.panel import Panel
from rich.spinner import Spinner
from rich.syntax import Syntax
from rich.table import Table
from rich.text import Text

from . import config, path_math
from . import keys as keyboard  # noqa: E402

ARGS = config.parse_args(sys.argv[1:])
_done = config.main_command(ARGS)  # init / starter / where don't open the screen
if _done is not None:
    sys.exit(_done)
CFG = config.load_for_run(ARGS)
NAMES = CFG["names"]  # what the copied code calls the motors and the gears call
hub_name = CFG["hub"]
demo = ARGS.demo  # showing off, not making a run: big steps, top speed
replay = ARGS.replay or os.environ.get("RUNFORGE_REPLAY")
tmp = tempfile.mkdtemp(prefix="runforge_")

# The same robot setup as the runs use, so a test drive behaves like the real one.
SETUP = config.setup_code(CFG) + """

def speed(mm, deg):
    robot.settings(straight_speed=mm, straight_acceleration=2 * mm, turn_rate=deg, turn_acceleration=2 * deg)


def spin(port, deg_s, deg=None):
    # M C 300 = spin attachment motor C at 300 deg/s, M C 0 = stop it,
    # A C 300 -90 = turn it 90 degrees back (what undo sends).
    m = motors.get(port)
    if m is None:
        print("No motor plugged into port", port)
    elif deg is not None:
        m.run_angle(deg_s, deg)
    elif deg_s:
        m.run(deg_s)
    else:
        m.hold()  # stop right there, like run_angle() does in the code


def turned(port):
    m = motors.get(port)
    return m.angle() if m else 0


def commands():
    # The laptop sends one command per line: hand them out as lists of words.
    line = ""
    while True:
        b = read_input_byte()
        if b is None:
            wait(5)
        elif b != 10:
            line += chr(b)
        else:
            cmd, line = line.split(), ""
            if cmd:
                yield cmd


print("CALIBRATING")
while not hub.imu.ready():
    hub.light.on(Color.RED)
    wait(10)
wait(200)  # hands off, then heading 0 = the way the robot faces RIGHT NOW, on the launch
robot.reset()  # spot: every turn(..., absolute=True) is measured from here
hub.light.on(Color.GREEN)  # no beep: a test run starts its tune as it drives
print("BAT", hub.battery.voltage())  # the laptop shows it as a battery meter
"""

# The drive and a tune run at the same time (Pybricks multitask): every robot call is
# awaited, so the hub switches between driving and playing notes as it goes.
PROGRAM = SETUP + """from pybricks.tools import multitask, run_task

robot.settings(straight_speed=350, straight_acceleration=700, turn_rate=350, turn_acceleration=700)
{gears}

async def drive():
    print("DRIVING")
{code}
    robot.stop()  # coast, so the wheels don't fight you when you pick it up
    print("BAT", hub.battery.voltage())  # read right after the load: the honest number
    print("DONE")


async def music():
    await hub.speaker.play_notes({song}, tempo={tempo})


run_task(multitask(drive(), music()))
# Stay on at the mission spot, so the laptop can spin the attachment motors there.
for cmd in commands():
    if cmd[0] == "M":
        spin(cmd[1], int(cmd[2]))
    elif cmd[0] == "Q":
        break
"""

# Jog: the laptop sends one command per line, the hub does it and says where it is:
# AT distance heading, then how far attachment motors C and D have turned.
#   F 10 = drive 10 mm (- = back)   T -5 = turn 5 deg left   S 80 45 = speeds   Q = quit
#   M C 300 = spin attachment motor C at 300 deg/s (M C 0 = stop it)
#   A C 300 -90 = turn motor C 90 degrees back at 300 deg/s
#   G C 12,28/12,20 = put gears [[12, 28], [12, 20]] on motor C (G C - = no gears)
JOG_PROGRAM = SETUP + """speed({speed}, {rate})
_set_gears({gears})  # the attachments picked on the laptop (g in motor keys)


def gears_from(text):
    # 12,28/12,20 = [[12, 28], [12, 20]], 12,36 = [12, 36], - = no gears
    if text == "-":
        return None
    trains = [[int(n) for n in train.split(",")] for train in text.split("/")]
    return trains if len(trains) > 1 else trains[0]


print("JOG READY")
for cmd in commands():
    if cmd[0] == "F":
        robot.straight(float(cmd[1]))
    elif cmd[0] == "T":
        robot.turn(float(cmd[1]))
    elif cmd[0] == "S":
        speed(int(cmd[1]), int(cmd[2]))
    elif cmd[0] == "M":
        spin(cmd[1], int(cmd[2]))
    elif cmd[0] == "A":
        spin(cmd[1], int(cmd[2]), float(cmd[3]))
    elif cmd[0] == "G":
        gear(cmd[1], gears_from(cmd[2]))
    elif cmd[0] == "Q":
        break
    print("AT", robot.distance(), robot.angle(), turned("C"), turned("D"))
    print("BAT", hub.battery.voltage())
robot.stop()
print("DONE")
"""


state = {"status": "", "callout": "SEARCHING", "mode": "idle", "running": False, "connected": False, "battery": None,
         "flash": 0.0, "confirm_clear": 0.0, "arrived": False,  # arrived: a test run finished, motor keys work
         "typing": None}  # the open text box (see ask()): every key goes into it until Enter or Esc
# Every finished jog is an attempt: {"letter", "code": {"steps", "arc"}, "runs", "trail", "marks", "pose"}.
attempts = []
selected = None  # index into attempts that s / a / Enter / 1 / 2 act on
code = {"steps": [], "arc": []}  # the selected attempt's code (the same dict object)
runs = {"steps": 0, "arc": 0}
errors = []
last = "steps"
stdout_buf = bytearray()
console = Console()
the_hub = None

# Jog step sizes ([ / ]) and speeds (- / +): (mm, degrees) and (mm/s, deg/s).
STEPS = [(5, 1), (10, 5), (25, 5), (50, 15), (100, 30)]
SPEEDS = [(40, 20), (80, 45), (150, 90), (250, 150)]
# Motor keys (m) use the same keys for the attachment motors: a step in degrees and a
# speed in deg/s, at the ARM when the motor has an attachment's gears on it.
MOTOR_STEPS = [1, 5, 15, 45, 90]
MOTOR_SPEEDS = [50, 100, 200, 400]
# keys = which keys the arrows are ("drive" or "motor"); motor = the one ← → picked.
# These stay put from one attempt to the next, like the step and speed.
jog = {"step": 1, "speed": 1, "keys": "drive", "motor": "C", "mstep": 2, "mspeed": 2}
if demo:
    # Two more notches on each gauge, and start at the top. 350 is what test runs
    # already drive at; 450 mm/s is ~930 deg/s at the wheel, near a SPIKE motor's max.
    STEPS += [(200, 45), (400, 90)]
    SPEEDS += [(350, 250), (450, 360)]
    jog.update(step=len(STEPS) - 1, speed=len(SPEEDS) - 1)

# The attachments the team has built, saved in attachments.json next to robot.toml
# (put that folder in git and every laptop has them): {"name": "run C arm", "gears": [[12, 28], [12, 20]]}.
# Which one is on which motor is only for this session: a choice left over from last
# time could be the wrong arm, and every number would quietly be wrong.
ATTACHMENTS_FILE = os.path.join(os.path.dirname(CFG["path"]), "attachments.json")
SIDES = dict(D="left", C="right")  # set_gears(left=..., right=...)
PORT = {p: CFG["arm_ports"][p][0] for p in "CD"}  # the hub port each one is really on, for the screen
attach = {"C": None, "D": None}


def train_ok(train):
    return isinstance(train, list) and len(train) >= 2 and all(type(n) is int and n > 0 for n in train)


def gears_ok(gears):
    # set_gears() style: [12, 36], or a list of those for gears on shared axles.
    return train_ok(gears) or (isinstance(gears, list) and len(gears) > 0 and all(train_ok(t) for t in gears))


def trains(gears):
    return gears if isinstance(gears[0], list) else [gears]


def ratio(attachment):
    # How many times the motor turns for one turn of the arm: each train is last / first
    # (the gears between just pass it on). No attachment = 1.
    r = 1.0
    for train in trains(attachment["gears"]) if attachment else []:
        r *= train[-1] / train[0]
    return r


def load_attachments():
    # (attachments, whether a can save to the file). A broken file isn't overwritten,
    # so whatever someone typed in it can still be fixed by hand.
    try:
        with open(ATTACHMENTS_FILE, encoding="utf-8") as f:
            saved = json.load(f)["attachments"]
        good = [a for a in saved if isinstance(a, dict) and isinstance(a.get("name"), str) and gears_ok(a.get("gears"))]
        if len(good) < len(saved):
            errors.append("attachments.json: skipped {} attachment(s) without a name and gears like [12, 36]."
                          .format(len(saved) - len(good)))
        return good, True
    except FileNotFoundError:
        return [], True  # g says so, and a makes the file
    except Exception as e:
        errors.append("attachments.json is broken, so no saved attachments ({}). Fix it, then restart.".format(e))
        return [], False


def save_attachments():
    # One attachment per line, so a git diff shows exactly what changed.
    if not attachments_saveable:
        return False
    with open(ATTACHMENTS_FILE, "w", encoding="utf-8") as f:
        f.write('{"attachments": [\n' + ",\n".join("  " + json.dumps(a) for a in attachments) + "\n]}\n")
    return True


attachments, attachments_saveable = load_attachments()

# A test run plays one of these, picked at random, WHILE it drives. Notes are Pybricks
# style: "C5/8" = C in octave 5, an eighth note; "R" = rest; "." = half as long again;
# "#" = sharp. Short riffs (a few seconds): add your own, the hub plays anything in this form.
SONGS = {
    "Tetris": (["E5/4", "B4/8", "C5/8", "D5/4", "C5/8", "B4/8", "A4/4", "A4/8", "C5/8", "E5/4", "D5/8", "C5/8",
                "B4/4.", "C5/8", "D5/4", "E5/4", "C5/4", "A4/4", "A4/2"], 150),
    "Imperial March": (["G4/4", "G4/4", "G4/4", "D#4/8.", "A#4/16", "G4/4", "D#4/8.", "A#4/16", "G4/2"], 100),
    "Super Mario": (["E5/8", "E5/8", "R/8", "E5/8", "R/8", "C5/8", "E5/4", "G5/4", "R/4", "G4/4"], 180),
    "Seven Nation Army": (["E4/4.", "E4/8", "G4/8.", "E4/8.", "D4/8", "C4/2", "B3/2"], 120),
    "Smoke on the Water": (["G4/4", "A#4/4", "C5/4.", "G4/4", "A#4/4", "C#5/8", "C5/2", "G4/4", "A#4/4", "C5/4.",
                            "A#4/4", "G4/2"], 112),
    "Mission Impossible": (["G4/4.", "G4/4.", "A#4/4", "C5/4", "G4/4.", "G4/4.", "F4/4", "F#4/4"], 160),
    "The Final Countdown": (["C#5/16", "B4/16", "C#5/4", "F#4/4", "R/8", "D5/16", "C#5/16", "D5/8", "C#5/8",
                             "B4/4"], 120),
    "Zelda secret": (["G5/16", "F#5/16", "D#5/16", "A4/16", "G#4/16", "E5/16", "G#5/16", "C6/4"], 120),
    "Charge!": (["G4/8", "C5/8", "E5/8", "G5/4.", "E5/8", "G5/2"], 160),
}


def song():
    # A random tune for a hub program, and its name for the screen.
    name = random.choice(list(SONGS))
    notes, tempo = SONGS[name]
    return name, dict(song=repr(notes), tempo=tempo)



def say(callout, text):
    # callout = the big word kids read from across the table; text = the details.
    state["callout"], state["status"] = callout, text


def select(i):
    global selected, code, runs
    selected = i
    if i is None:
        code, runs = {"steps": [], "arc": []}, {"steps": 0, "arc": 0}
    else:
        code, runs = attempts[i]["code"], attempts[i]["runs"]


def jog_reset():
    # pose = where the robot is (x, y, heading), worked out from the hub's AT lines.
    # moves = the path so far, in order; it's what the code is made from and what u
    # takes back, newest first:
    #   ("F", mm, pose)                 drove straight, ending at pose
    #   ("T", heading, heading before)  turned
    #   ("M", port, degrees, pose, speed, gears)  an attachment motor turned, with the robot
    #                                   at pose; gears = what was on both motors then
    #                                   ({"C": attachment or None, "D": ...})
    #   ("P", pose, name)               a must-hit spot (name can be "")
    #   ("#", text)                     a note for the code
    # motors = which way each attachment motor is spinning (1, -1, 0): only after a test
    # run (tap-to-spin); while jogging, motors move by the motor keys' steps.
    jog.update(moves=[], pose=[0.0, 0.0, 0.0], d=0.0, busy=None, sent=None, queue=[], trail=[(0.0, 0.0)],
               motors=dict(C=0, D=0))


jog_reset()


def spots(moves):
    # The must-hit spots in a path: [((x, y, heading), name), ...]
    return [(m[1], m[2]) for m in moves if m[0] == "P"]


def next_letter():
    return chr(ord("A") + len(attempts)) if len(attempts) < 26 else "#{}".format(len(attempts) + 1)


def jog_status():
    return "Attempt {}: arrows drive it, p marks a spot it must hit, Enter when it's there.".format(next_letter())


def jog_line(word):
    # The hub finished a move: note where it is, then send the next waiting one.
    if word == "JOG READY":
        say("JOG", jog_status())
        return
    at = word.split()
    d, h = float(at[1]), float(at[2])
    kind, sent, jog["busy"] = jog["busy"], jog["sent"], None
    if kind in ("F", "U"):  # U = an undo: the robot really moved, but it isn't part of the path
        moved = d - jog["d"]
        jog["pose"][0] += moved * cos(radians(h))
        jog["pose"][1] += moved * sin(radians(h))
    if kind == "F":
        jog["moves"].append(("F", moved, tuple(jog["pose"])))
        jog["trail"].append((jog["pose"][0], jog["pose"][1]))
    elif kind == "T":
        jog["moves"].append(("T", h, jog["pose"][2]))
    elif kind == "A":  # a motor-key nudge: the degrees asked for, so the code gets clean numbers
        jog["moves"].append(("M", sent[1], sent[3], tuple(jog["pose"]), sent[2], dict(attach)))
        say("JOG", "Motor {} turned {}°{}: that's in the code now (u takes it back).".format(
            PORT[sent[1]], sent[3], " at the arm" if attach[sent[1]] else ""))
    jog["d"], jog["pose"][2] = d, h
    jog_next()


def jog_next():
    # Send the next waiting move (or undo) once the robot is free.
    if jog["queue"] and not jog["busy"]:
        cmd = jog["queue"].pop(0)
        asyncio.get_running_loop().create_task(jog_undo() if cmd == ("UNDO",) else jog_send(*cmd))


async def jog_send(*cmd, kind=None):
    if jog["busy"]:
        # Holding an arrow key repeats it: keep at most one of each move waiting, so
        # the robot stops soon after you let go instead of working through a backlog.
        # Motor nudges (A) too. Motor taps, gear and speed changes all count, so those
        # always wait their turn.
        if cmd[0] not in ("F", "T", "A") or cmd not in jog["queue"]:
            jog["queue"].append(cmd)
        return
    jog["busy"], jog["sent"] = kind or cmd[0], cmd
    await hub_call(the_hub.write_line(" ".join(str(c) for c in cmd)), 3)


async def jog_undo():
    # Take back the newest move, motor move, mark or note: the robot drives it
    # backwards (turns back to the heading it had, or runs the motor back), and it
    # comes out of the code. Like the arrow keys, only one press waits while the
    # robot is moving, so holding u or tapping it fast can't pile up a backlog.
    if jog["busy"]:
        if ("UNDO",) not in jog["queue"]:
            jog["queue"].append(("UNDO",))
        return
    if not jog["moves"]:
        say("JOG", "Nothing left to undo: this is where attempt {} started.".format(next_letter()))
        return jog_next()
    entry = jog["moves"].pop()
    if entry[0] == "F":
        jog["trail"].pop()
        say("JOG", "Undo: {} {:.0f} mm.".format("backing up" if entry[1] > 0 else "driving forward", abs(entry[1])))
        return await jog_send("F", round(-entry[1], 1), kind="U")
    elif entry[0] == "T":
        say("JOG", "Undo: turning back to {:.1f}°.".format(entry[2]))
        return await jog_send("T", round(entry[2] - jog["pose"][2], 1), kind="U")
    elif entry[0] == "M":
        # If the gears on that motor changed since, the same turn is a different number now.
        back = -entry[2] * ratio(entry[5][entry[1]]) / ratio(attach[entry[1]])
        say("JOG", "Undo: turning motor {} back {:.0f}°.".format(PORT[entry[1]], -back))
        return await jog_send("A", entry[1], entry[4], round(back), kind="U")
    elif entry[0] == "P":
        say("JOG", "Undid must-hit spot {}.".format(len(spots(jog["moves"])) + 1))
    else:
        say("JOG", "Undid the note \"{}\".".format(entry[1]))
    jog_next()  # nothing was sent, so nothing will answer: hand on to whatever is waiting


ATTACH_NAMES = dict(C=NAMES["C"], D=NAMES["D"])  # robot.toml [code]: what the copied code calls them


def gears_args(gears):
    # set_gears() arguments for the motors that have an attachment on: left=..., right=...
    return ", ".join("{}={}".format(SIDES[p], gears[p]["gears"]) for p in SIDES if gears.get(p))


def motor_code(move, emitted):
    # A motor move as code. emitted = the gears this piece of code has set up so far
    # (empty = none, which is how a run starts). If this move had different gears on,
    # a set_gears() line goes first, so run_angle() counts ARM degrees.
    port, deg = move[1], move[2]
    speed, gears = move[4:6] if len(move) > 5 else (MOTOR_SPEEDS[-1], {})
    gears = {p: a for p, a in gears.items() if a}
    lines = []
    if gears != emitted:
        names = ", ".join("{}: {}".format(SIDES[p], gears[p]["name"]) for p in SIDES if p in gears)
        lines.append("{}({})  # {}".format(NAMES["gears"], gears_args(gears), names or "no gears: motor degrees"))
        emitted.clear()
        emitted.update(gears)
    lines.append("{}.run_angle({}, {:.0f}){}".format(
        ATTACH_NAMES[port], speed, deg, "" if port in gears else "  # motor degrees"))
    return lines


def merge_motors(moves):
    # Motor moves in a row on the same motor, at the same speed with the same gears,
    # add up to one run_angle(), the way a run of straights becomes one straight().
    # Up a step and back down again adds up to nothing, so it leaves no line.
    merged = []
    for move in map(tuple, moves):
        last = merged[-1] if merged else ()
        if move[0] == "M" and last[:1] == ("M",) and last[1] == move[1] and last[4:] == move[4:]:
            merged[-1] = last[:2] + (last[2] + move[2],) + last[3:]
        else:
            merged.append(move)
    return [m for m in merged if m[0] != "M" or round(m[2])]


def spot_note(number, name):
    return "# spot {}: {}".format(number, name) if name else "# spot {}".format(number)


def steps_code(moves):
    # The moves the robot really made, as code: runs of steps become one straight(),
    # runs of turns one turn() to the heading the gyro reported, in whole degrees (the
    # hub truncates a decimal anyway: turn(40.9) is turn(40) to it, so round it here).
    # Motor moves, must-hit spots and notes come out where they happened.
    merged, emitted = [], {}
    for move in merge_motors(moves):
        if move[0] in ("F", "T") and merged and merged[-1][0] == move[0]:
            merged[-1][1] = merged[-1][1] + move[1] if move[0] == "F" else move[1]
        else:
            merged.append(list(move))
    lines, spot = [], 0
    for move in merged:
        if move[0] == "F" and abs(move[1]) >= 1:
            lines.append("robot.straight({:.0f})".format(move[1]))
        elif move[0] == "T":
            lines.append("robot.turn({}, absolute=True)".format(round(move[1])))
        elif move[0] == "M":
            lines += motor_code(move, emitted)
        elif move[0] == "P":
            spot += 1
            lines.append(spot_note(spot, move[2]))
        elif move[0] == "#":
            lines.append("# " + move[1])
    return lines


def arc_code(moves, end):
    # Code through every must-hit spot to where the robot ended up, one leg per spot: a
    # turn and a straight() where the jog stayed on the straight line between the two
    # spots (path_math.bend() under STRAIGHT_MM: turning in place then driving counts),
    # a smooth arc() where it swerved off that line. Where an attachment motor ran, the
    # legs go to that spot as well and turn the way the robot faced there, because the
    # arm has to move in the right place. A leg backs up if the robot backed up more
    # than it drove forward on the way there while jogging. A note goes after the leg
    # it was written on, or before it if nothing had driven yet on that leg.
    pose, lines, after, drove, net, spot = (0.0, 0.0, 0.0), [], [], False, 0.0, 0
    start, trail = (0.0, 0.0), []  # where the jog began this leg, and where it went since
    emitted = {}  # the gears set up so far (see motor_code())
    for move in moves + [("END", end)]:
        if move[0] == "F":
            net += move[1]
            trail.append(move[2][:2])
        if move[0] in ("F", "T"):
            drove = True
        elif move[0] == "#":
            (after if drove else lines).append("# " + move[1])
        else:  # a spot the legs have to reach: a must-hit spot, a motor move, the end
            target = move[3] if move[0] == "M" else move[1]
            straight = path_math.bend(trail, start, target) <= path_math.STRAIGHT_MM
            leg, pose = (path_math.straight_leg if straight else path_math.arc_leg)(pose, target, reverse=net < 0)
            turn, pose = ([], pose) if move[0] == "P" else path_math.face(pose, target[2])
            lines += leg + turn + after
            after, drove, net, start, trail = [], False, 0.0, target[:2], []
            if move[0] == "P":
                spot += 1
                lines.append(spot_note(spot, move[2]))
            elif move[0] == "M":
                lines += motor_code(move, emitted)
    return lines


def jog_finish():
    # Keep this jog as a new attempt and select it.
    pose = tuple(jog["pose"])
    attempt = {
        "letter": next_letter(),
        "code": {"steps": steps_code(jog["moves"]), "arc": arc_code(merge_motors(jog["moves"]), pose)},
        "runs": {"steps": 0, "arc": 0},
        "trail": list(jog["trail"]), "marks": spots(jog["moves"]), "pose": pose,
    }
    attempts.append(attempt)
    select(len(attempts) - 1)
    return attempt


def handle(line):
    word, mode = line.strip(), state["mode"]
    if mode == "jog" and (word == "JOG READY" or word.startswith("AT ")):
        jog_line(word)
    elif word.startswith("BAT "):
        state["battery"] = int(word.split()[1])  # millivolts, from the hub
    elif word.startswith("PROGRAM"):
        pass  # the fake hub saying what it was sent
    elif mode == "jog" and word in ("CALIBRATING", "DONE"):
        if word == "CALIBRATING":
            say("HANDS OFF", "The gyro is calibrating. Wait for the green light.")
    elif mode == "jogged" and word == "DONE":
        pass  # the jog program ending after Enter: jog_key() already said "Jog done"
    elif mode in ("steps", "arc") and word in ("CALIBRATING", "DRIVING", "DONE"):
        letter = attempts[selected]["letter"] if selected is not None else ""
        if word == "CALIBRATING":
            say("HANDS OFF", "The gyro is calibrating. Wait for the green light.")
        elif word == "DRIVING":
            say("DRIVING", "Driving attempt {} {} code, run {}.  ♪ {}".format(letter, mode, runs[mode],
                                                                           state.get("song", "")))
        else:
            say("DONE", "✔ {} {} run {}! c v / d f spin the attachment motors here, x when you're done."
                .format(letter, mode, runs[mode]))
            state["flash"], state["arrived"] = time.time(), True
    elif "program was stopped" in line:
        pass  # set_running() says what stopped
    elif word:
        errors.append(line)  # tracebacks and anything unexpected, in any mode, shown as-is
        del errors[:-15]


HUB_LOG = os.path.join(tempfile.gettempdir(), "runforge_hub.log")


def on_stdout(data):
    # The hub sends its prints in chunks: cut them into lines. Everything is also
    # logged raw, for working out what the hub said when the screen looks stuck.
    with open(HUB_LOG, "ab") as f:
        f.write(data)
    stdout_buf.extend(data)
    while b"\n" in stdout_buf:
        i = stdout_buf.index(b"\n")
        line = stdout_buf[:i].decode("utf-8", "replace").rstrip("\r")
        del stdout_buf[: i + 1]
        try:
            handle(line)
        except Exception:
            # This runs inside the Bluetooth callback, which swallows errors: show them.
            import traceback
            errors.extend(traceback.format_exc().splitlines()[-4:])
            del errors[:-15]
            with open(HUB_LOG, "a", encoding="utf-8") as f:
                f.write("\n[laptop error handling {!r}]\n{}".format(line, traceback.format_exc()))


def set_running(running):
    was, state["running"] = state["running"], running
    if not running:
        state["arrived"] = False  # the hub stops the motors when the program ends
        jog["motors"] = dict(C=0, D=0)
    if was and not running:
        if state["mode"] == "jog":  # stopped with x (or the hub button) before Enter
            state["mode"] = "jogged"
            say("STOPPED", "Jog stopped before Enter: those moves weren't kept. n starts a new attempt.")
        elif state["mode"] == "jogged":
            pass  # jog_key() already said "Jog done"
        elif state["callout"] != "DONE":
            say("STOPPED", "Stopped.")


def dropped():
    state["connected"] = state["running"] = False
    say("LOST", "Lost the hub! Turn it on (blinking blue), then press c to reconnect.")


# ---------------------------------------------------------------- the screen

# The palette: navy, Columbia blue and white
# carry the screen; amber, red and green are kept for things that need noticing (status,
# the robot's arrow, must-hit marks, a big step). The names say the job, not the colour.
PLUM, MAUVE, CREAM = "#1B2A4A", "#9CA3AF", "#E5E7EB"  # background navy, muted steel, silver text
AMBER, TEAL, PINK, LIME = "#F59E0B", "#8FB8DC", "#F87171", "#22C55E"  # amber, Columbia blue, red, green
GOLD, DIM = "#FFD700", "#8B95A7"  # the helmet band; the map's 200 mm grid dots
GHOST = "#4B5563"  # other attempts: their letters and the compare panel
GHOST_LINE = "#7FA3C8"  # other attempts' paths on the map: soft Columbia blue

# The header art is pixel art: each character cell is two pixels stacked (▀ with a
# top colour and a bottom colour), so it looks like an 8-bit game sprite.
SPRITE = """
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
"""  # the Capybara Warrior: horned helmet, sword on its back, red cape
SPRITE_COLOURS = {
    "K": "#2A1708", "B": "#A0703F", "L": "#C9965E", "D": "#6E4626", "N": "#1A0F06", "o": "#8A5A2B",  # fur
    "H": "#B8C2CC", "h": "#7C8794", "G": GOLD, "W": "#F3E9CF",  # helmet, gold band, horns
    "S": "#E5E7EB", "R": "#E3342F", "E": "#FFFFFF",  # sword, cape, the shine in its eye
}
FONT = {  # 5 x 7 arcade letters, # = lit
    "C": [".###.", "##.##", "##...", "##...", "##...", "##.##", ".###."],
    "A": [".###.", "##.##", "##.##", "#####", "##.##", "##.##", "##.##"],
    "P": ["####.", "##.##", "##.##", "####.", "##...", "##...", "##..."],
    "Y": ["##.##", "##.##", "##.##", ".###.", "..#..", "..#..", "..#.."],
    "B": ["####.", "##.##", "##.##", "####.", "##.##", "##.##", "####."],
    "R": ["####.", "##.##", "##.##", "####.", "##.#.", "##.##", "##.##"],
    "W": ["##.##", "##.##", "##.##", "#####", "#####", "##.##", "#...#"],
    "I": ["####", ".##.", ".##.", ".##.", ".##.", ".##.", "####"],
    "O": [".###.", "##.##", "##.##", "##.##", "##.##", "##.##", ".###."],
    "S": [".####", "##...", "##...", ".###.", "...##", "...##", "####."],
    "U": ["##.##", "##.##", "##.##", "##.##", "##.##", "##.##", ".###."],
    "N": ["##.##", "###.#", "#####", "#.###", "##.##", "##.##", "##.##"],
    "F": ["#####", "##...", "##...", "####.", "##...", "##...", "##..."],
    "G": [".####", "##...", "##...", "##.##", "##.##", "##.##", ".###."],
    "E": ["#####", "##...", "##...", "####.", "##...", "##...", "#####"],
    " ": ["...", "...", "...", "...", "...", "...", "..."],
}
TITLE_RAMP = [  # white into Columbia blue, top to bottom: steel cooling off the forge
    "#FFFFFF", "#F9FBFE", "#F4F8FC", "#EDF3FA", "#E5EFF8", "#DDE9F5", "#D4E3F2",
    "#CADDEE", "#C0D6EB", "#B7D0E8", "#ADCAE5", "#A3C4E2", "#99BEDF", "#8FB8DC",
]
SPARKS = [(1, 3, "#FFFFFF"), (2, 2, "#FFFFFF"), (3, 0, "#D4E3F2"), (3, 4, "#A3C4E2")]  # (x past the word, y, colour)
TITLE_SHADOW = "#0B1428"  # a darker navy than the header


MINI_FONT = {  # 3 x 5 letters for the team name, under the tool's name (M, N, W need 5 wide)
    "A": [".#.", "#.#", "###", "#.#", "#.#"], "B": ["##.", "#.#", "##.", "#.#", "##."],
    "C": [".##", "#..", "#..", "#..", ".##"], "D": ["##.", "#.#", "#.#", "#.#", "##."],
    "E": ["###", "#..", "##.", "#..", "###"], "F": ["###", "#..", "##.", "#..", "#.."],
    "G": [".##", "#..", "#.#", "#.#", ".##"], "H": ["#.#", "#.#", "###", "#.#", "#.#"],
    "I": ["###", ".#.", ".#.", ".#.", "###"], "J": ["..#", "..#", "..#", "#.#", ".#."],
    "K": ["#.#", "#.#", "##.", "#.#", "#.#"], "L": ["#..", "#..", "#..", "#..", "###"],
    "M": ["#...#", "##.##", "#.#.#", "#...#", "#...#"], "N": ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
    "O": [".#.", "#.#", "#.#", "#.#", ".#."], "P": ["##.", "#.#", "##.", "#..", "#.."],
    "Q": [".#.", "#.#", "#.#", "##.", ".##"], "R": ["##.", "#.#", "##.", "#.#", "#.#"],
    "S": [".##", "#..", ".#.", "..#", "##."], "T": ["###", ".#.", ".#.", ".#.", ".#."],
    "U": ["#.#", "#.#", "#.#", "#.#", "###"], "V": ["#.#", "#.#", "#.#", "#.#", ".#."],
    "W": ["#...#", "#...#", "#.#.#", "##.##", "#...#"], "X": ["#.#", "#.#", ".#.", "#.#", "#.#"],
    "Y": ["#.#", "#.#", ".#.", ".#.", ".#."], "Z": ["###", "..#", ".#.", "#..", "###"],
    "0": ["###", "#.#", "#.#", "#.#", "###"], "1": [".#.", "##.", ".#.", ".#.", "###"],
    "2": ["##.", "..#", ".#.", "#..", "###"], "3": ["##.", "..#", ".#.", "..#", "##."],
    "4": ["#.#", "#.#", "###", "..#", "..#"], "5": ["###", "#..", "##.", "..#", "##."],
    "6": [".##", "#..", "###", "#.#", "###"], "7": ["###", "..#", ".#.", ".#.", ".#."],
    "8": ["###", "#.#", "###", "#.#", "###"], "9": ["###", "#.#", "###", "..#", "##."],
    "-": ["...", "...", "###", "...", "..."], "&": [".#.", "#.#", ".#.", "#.#", ".##"],
    "'": [".#.", ".#.", "...", "...", "..."], ".": ["...", "...", "...", "...", ".#."],
    " ": ["..", "..", "..", "..", ".."],
}


def mini_pixels(words, colour):
    # The team name in the small font: one colour, with the title's dark drop shadow.
    lines = ["".join(MINI_FONT.get(ch, MINI_FONT[" "])[y] + "." for ch in words) for y in range(5)]
    grid = [[None] * (len(lines[0]) + 1) for _ in range(6)]
    for y, line in enumerate(lines):
        for x, c in enumerate(line):
            if c == "#":
                grid[y + 1][x + 1] = TITLE_SHADOW
    for y, line in enumerate(lines):
        for x, c in enumerate(line):
            if c == "#":
                grid[y][x] = colour
    return grid


def sprite_pixels():
    rows = SPRITE.strip("\n").splitlines()
    return [[SPRITE_COLOURS.get(c) for c in row.ljust(30, ".")] for row in rows]


def title_pixels(words, scale=1, sparks=()):
    # White-hot letters cooling into Columbia blue, each with a dark drop shadow down and
    # to the right. scale=2 makes every letter pixel 2 x 2; sparks fly off the last letter.
    lines = ["".join(FONT[ch][y] + "." for ch in words) for y in range(7)]
    lines = ["".join(c * scale for c in line) for line in lines for _ in range(scale)]
    end, h = len(lines[0]), len(lines)
    grid = [[None] * (end + max([1] + [x + 1 for x, _, _ in sparks])) for _ in range(h + 1)]
    for y, line in enumerate(lines):
        for x, c in enumerate(line):
            if c == "#":
                grid[y + 1][x + 1] = TITLE_SHADOW
    for y, line in enumerate(lines):
        for x, c in enumerate(line):
            if c == "#":
                grid[y][x] = TITLE_RAMP[y * (len(TITLE_RAMP) - 1) // (h - 1)]
    for x, y, colour in sparks:
        grid[y][end + x] = colour
    return grid


def pixel_text(grid):
    # Two pixel rows per text row: ▀ in the top colour on the bottom colour.
    if len(grid) % 2:
        grid = grid + [[None] * len(grid[0])]
    out = Text(no_wrap=True)
    for y in range(0, len(grid), 2):
        for top, bottom in zip(grid[y], grid[y + 1]):
            if top and bottom:
                out.append("▀", style="{} on {}".format(top, bottom))
            elif top:
                out.append("▀", style=top)
            elif bottom:
                out.append("▄", style=bottom)
            else:
                out.append(" ")
        if y + 2 < len(grid):
            out.append("\n")
    return out


SPRITE_ART = pixel_text(sprite_pixels())
TITLE_ART = pixel_text(title_pixels("RUNFORGE", sparks=SPARKS))
HEADER_ROWS = len(SPRITE_ART.split("\n"))  # 10
TEAM_ART = pixel_text(mini_pixels(CFG["team"].upper(), "#FFFFFF"))  # robot.toml's team, under the tool's name
TAGLINE = "drive it · mark it · forge the code"
CALLOUTS = {  # big word -> (colour, spins while waiting?)
    "SEARCHING": (AMBER, True), "UPLOADING": (AMBER, True), "HANDS OFF": (PINK, True),
    "DRIVING": (TEAL, True), "JOG": (TEAL, False), "DONE": (LIME, False), "CLEAR ALL?": (PINK, False),
    "READY": (CREAM, False), "STOPPED": (MAUVE, False), "LOST": (PINK, False),
    "NAME IT": (AMBER, False), "NOTE": (AMBER, False), "GEARS": (AMBER, False),  # the text box is open
    "MOTOR": (AMBER, False),  # JOG with the motor keys on: its own colour, so it doesn't look like driving
}
spinner = Spinner("dots12", style="bold " + AMBER)  # one object, so it keeps animating


def mode_badge():
    mode, running = state["mode"], state["running"]
    if mode == "jog":
        return " JOG {} · {} KEYS ".format(next_letter(), jog["keys"].upper()), KEYS_COLOURS[jog["keys"]]
    if mode in ("steps", "arc") and running:
        return " RUN {} {} ".format(attempts[selected]["letter"] if selected is not None else "", mode), AMBER
    return " READY ", MAUVE


def battery():
    # The hub's battery as a rough percent and a colour. The SPIKE hub pack is two Li-ion
    # cells: ~8.3 V full, and Pybricks flashes the button orange and then shuts the hub
    # down somewhere under 7 V, so that end is 0. Under load the voltage sags, so the
    # number dips while driving and comes back a little after: that's real, not noise.
    mv = state["battery"]
    if mv is None:
        return "", LIME
    pct = max(0, min(100, round((mv - 6800) / (8300 - 6800) * 100)))
    return " {}% ".format(pct), LIME if pct >= 50 else AMBER if pct >= 25 else PINK


def hub_badge():
    if state["connected"]:
        meter, colour = battery()
        return " ● {} connected{}{}".format(hub_name, meter or " ", "· DEMO " if demo else ""), colour
    if state["callout"] == "LOST":
        return " ✖ {} lost ".format(hub_name), PINK
    return " ◌ looking for {} ".format(hub_name), AMBER


def header(small):
    badges = Text()
    for i, (label, colour) in enumerate((hub_badge(), mode_badge())):
        badges.append("  " if i else "")
        badges.append(label, style="bold {} on {}".format(PLUM, colour))
    # Right-justified text gets its trailing spaces trimmed, which ate the last badge's
    # right edge: keep the text left-justified and right-align the whole block instead.
    badges.no_wrap, badges.justify = True, "left"
    if small:
        title = Text("RUNFORGE  ", style="bold white")
        title.append(CFG["team"].lower() + "  ", style=CREAM)
        return Align.left(title + badges)
    # The tool's name is the hero. (Double size was too tall: it crowded out the rest.)
    banner = TITLE_ART.copy()
    banner.append("\n")
    banner.append(TEAM_ART)
    banner.append("\n" + TAGLINE, style=TEAL)
    # Badges sit on the right when there's room, otherwise under the title.
    wide = console.size.width >= len(TEAM_ART.split("\n")[0]) + 80  # the team name is the widest line
    if not wide:
        banner.append("\n")
        banner.append(badges)
    grid = Table.grid(expand=True, padding=(0, 3))
    grid.add_column(width=30)
    grid.add_column(ratio=1, vertical="middle")
    if wide:
        grid.add_column(justify="right", vertical="middle", no_wrap=True)
    grid.add_row(SPRITE_ART, banner, *([Align.right(badges)] if wide else []))
    return Panel(grid, box=box.HEAVY, border_style=TEAL, style="on " + PLUM, padding=(0, 2))


GAUGE_RAMP = [LIME, "#A3E635", "#FACC15", AMBER, "#F97316", PINK]  # calm green up to hot red


def gauge_colour(index, options):
    return GAUGE_RAMP[round(index * (len(GAUGE_RAMP) - 1) / max(1, len(options) - 1))]


def gauge(index, options):
    # Like a speedometer: each lit block is hotter than the last, so a big step or a
    # fast speed glows orange-red and you notice before you drive into something.
    lit = Text()
    for i in range(index + 1):
        lit.append("▮", style="bold " + gauge_colour(i, options))
    return lit + Text("▯" * (len(options) - index - 1), style=MAUVE)


def status_bar():
    if state["typing"]:  # the text box: what you're naming, then what you've typed
        typing = state["typing"]
        colour = CALLOUTS[typing["callout"]][0]
        row = Table.grid(padding=(0, 2))
        row.add_column(no_wrap=True)
        row.add_column(ratio=1)
        line = Text(typing["prompt"] + "\n", style=MAUVE) + Text(typing["text"], style="bold " + CREAM)
        row.add_row(Text(" ✎ {} ".format(typing["callout"]), style="bold reverse " + colour),
                    line + Text("▏", style="blink bold " + colour))
        return Panel(row, box=box.ROUNDED, border_style=colour, padding=(0, 1))
    callout = state["callout"]
    if callout == "JOG" and jog["keys"] == "motor":
        callout = "MOTOR"
    colour, spins = CALLOUTS.get(callout, (CREAM, False))
    flashing = callout == "DONE" and time.time() - state["flash"] < 1.5
    word = Text(" {} ".format("✔ DONE!" if callout == "DONE" else callout),
                style="bold reverse blink " + colour if flashing else "bold reverse " + colour)
    row = Table.grid(padding=(0, 2))
    row.add_column(no_wrap=True)
    row.add_column(no_wrap=True)
    row.add_column(ratio=1)
    if spins:
        spinner.update(text="")
    detail = Text(state["status"], style=CREAM)
    motor_keys = state["mode"] == "jog" and jog["keys"] == "motor"
    if motor_keys:  # the same gauges, for the picked attachment motor
        deg, v = MOTOR_STEPS[jog["mstep"]], MOTOR_SPEEDS[jog["mspeed"]]
        detail = Text("step ", style=MAUVE) + gauge(jog["mstep"], MOTOR_STEPS) + Text(
            " {}°   ".format(deg), style="bold " + gauge_colour(jog["mstep"], MOTOR_STEPS))
        detail += Text("speed ", style=MAUVE) + gauge(jog["mspeed"], MOTOR_SPEEDS) + Text(
            " {}°/s   ".format(v), style="bold " + gauge_colour(jog["mspeed"], MOTOR_SPEEDS))
    elif state["mode"] == "jog":
        (mm, deg), (v, w) = STEPS[jog["step"]], SPEEDS[jog["speed"]]
        detail = Text("step ", style=MAUVE) + gauge(jog["step"], STEPS) + Text(
            " {} mm / {}°   ".format(mm, deg), style="bold " + gauge_colour(jog["step"], STEPS))
        detail += Text("speed ", style=MAUVE) + gauge(jog["speed"], SPEEDS) + Text(
            " {} mm/s   ".format(v), style="bold " + gauge_colour(jog["speed"], SPEEDS))
    if state["mode"] == "jog" and not motor_keys:  # driving: the gauges, then what's going on
        detail += Text(state["status"], style=CREAM)
    elif motor_keys or state["arrived"]:
        if not motor_keys:
            detail = Text()
        for port in ("D", "C") if motor_keys else ("C", "D"):  # motor keys: laid out like ← left  right →
            on = jog["motors"][port]
            label = {1: "▶ fwd", -1: "◀ back", 0: "off"}[on]
            if motor_keys:  # the picked motor stands out, with what's on it
                tag = " ← {} ".format(PORT[port]) if port == "D" else " {} → ".format(PORT[port])
                detail += Text(tag, style="bold {} on {}".format(PLUM, TEAL) if port == jog["motor"] else "bold " + MAUVE)
                a = attach[port]
                detail += Text(" {} {} ".format(a["name"], "{:g}:1".format(round(ratio(a), 1))) if a else " no gears ",
                               style=CREAM if a else MAUVE)
                label = label if on else ""
            else:
                detail += Text("motor {} ".format(PORT[port]), style=MAUVE)
            detail += Text(label + "   ", style="bold " + (LIME if on else MAUVE))
        detail += Text(("\n" if motor_keys else "") + state["status"], style=CREAM)
    row.add_row(word, spinner if spins else Text(" "), detail)
    return Panel(row, box=box.ROUNDED, border_style=LIME if flashing else colour, padding=(0, 1))


def key_bar():
    chips = []
    if state["typing"]:
        chips = [("Enter", "save"), ("⌫", "delete"), ("Esc", "cancel")]
    elif state["mode"] == "jog" and jog["keys"] == "motor":
        chips = [("m", "drive keys"), ("← →", "pick motor"), ("↑↓", "turn it"), ("[ ]", "step"), ("- +", "speed"),
                 ("g", "gears"), ("a", "add attachment"), ("#", "note"), ("u", "undo"), ("Enter", "done"),
                 ("x", "stop"), ("q", "quit")]
    elif state["mode"] == "jog":
        chips = [("m", "motor keys"), ("↑↓←→", "drive"), ("[ ]", "step"), ("- +", "speed"), ("p", "mark spot"),
                 ("#", "note"), ("u", "undo"), ("Enter", "done"), ("x", "stop"), ("q", "quit")]
    else:
        if not state["connected"]:
            chips.append(("c", "connect"))
        if state["arrived"]:
            chips += [("c v", "motor C"), ("d f", "motor D")]
        if state["running"]:
            chips.append(("x", "stop"))
        letter = attempts[selected]["letter"] if selected is not None else ""
        if code["steps"]:
            chips.append(("s", "run {} steps ×{}".format(letter, runs["steps"])))
        if code["arc"]:
            chips.append(("a", "run {} arc ×{}".format(letter, runs["arc"])))
        if code[last]:
            chips.append(("Enter", "again"))
        if len(attempts) > 1:
            chips.append(("Tab", "pick attempt"))
        if code["steps"]:
            chips.append(("1", "copy steps"))
        if code["arc"]:
            chips.append(("2", "copy arc"))
        chips.append(("n", "new attempt"))
        if attempts:
            chips.append(("⌫", "clear all"))
        chips.append(("q", "quit"))
    if sum(len(k) + len(label) + 5 for k, label in chips) > console.size.width:  # one-word labels so more keys fit
        chips = [(k, label.split(" ", 1)[1] if label.startswith(("run ", "copy ")) else label.split()[0])
                 for k, label in chips]
    # Like vim's -- INSERT --: while jogging, the bottom row starts with the mode, and each
    # mode has its own colour (m shows the other mode's colour, as a preview).
    bar = Text(no_wrap=True, overflow="crop")
    colour = KEYS_COLOURS[jog["keys"]] if state["mode"] == "jog" and not state["typing"] else TEAL
    if state["mode"] == "jog" and not state["typing"]:
        bar.append(" ── {} ── ".format(jog["keys"].upper()), style="bold reverse " + colour)
        bar.append("  ")
    for key, label in chips:
        other = KEYS_COLOURS["drive" if jog["keys"] == "motor" else "motor"]
        chip = other if key == "m" and state["mode"] == "jog" else colour
        bar.append(" {} ".format(key), style="bold {} on {}".format(PLUM, chip))
        bar.append(" {}  ".format(label), style=CREAM)
    return bar


KEYS_COLOURS = dict(drive=TEAL, motor=AMBER)  # the two key sets, so you can tell at a glance


def simulate(lines):
    # Where code would drive the robot: follow straight / turn / arc from (0, 0).
    x = y = h = 0.0
    path = [(x, y)]
    for line in lines:
        m = re.match(r"robot\.(straight|turn|arc)\((.*)\)", line.split("#")[0].strip())
        if not m:
            continue
        verb, args = m.groups()
        nums = [float(n) for n in re.findall(r"-?\d+(?:\.\d+)?", args)]
        if verb == "turn":
            h = nums[0] if "absolute=True" in args else h + nums[0]
        elif verb == "straight":
            x, y = x + nums[0] * cos(radians(h)), y + nums[0] * sin(radians(h))
            path.append((x, y))
        elif len(nums) >= 2:
            radius, angle = nums[0], nums[1]
            side = 1 if radius > 0 else -1  # + radius curves right
            n = int(abs(angle) / 3) + 1
            for _ in range(n):
                step = angle / n  # - angle = backing up: the chord points backwards
                chord = 2 * abs(radius) * sin(radians(step / 2))
                x, y = x + chord * cos(radians(h + side * step / 2)), y + chord * sin(radians(h + side * step / 2))
                h += side * step
                path.append((x, y))
    return path, h


ARROW = "↑↗→↘↓↙←↖"  # heading 0 = the way the robot faced at the start = up the map


class MiniMap:
    # The path in braille dots: 2 x 4 dots per character, so lines look smooth.
    # layers: (style, path, dotted) drawn in order, later on top.
    def __init__(self, layers, corners, robot):
        self.layers, self.corners, self.robot = layers, corners, robot

    def __rich_console__(self, console, options):
        w, h = max(10, options.max_width - 2), max(4, (options.height or 14) - 3)
        pts = [p for _, path, _ in self.layers for p in path] + [(0.0, 0.0)]
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        span_x, span_y = max(xs) - min(xs), max(ys) - min(ys)
        # mm per dot: fit the path (at least 600 mm across) with a margin
        scale = max(span_y / (2 * w - 4), span_x / (4 * h - 4), 600 / (2 * w))
        cy, cx = (max(ys) + min(ys)) / 2, (max(xs) + min(xs)) / 2
        dots, colour, chars = {}, {}, {}

        def cell(x, y):
            px = int(round((y - cy) / scale + w))  # right on the mat = right on screen
            py = int(round((cx - x) / scale + 2 * h))  # forward = up
            return px, py

        # a faint dot every 200 mm, like squares on the mat
        g0x, g0y = int(min(xs) // 200) - 3, int(min(ys) // 200) - 3
        for gx in range(g0x, g0x + int(span_x // 200) + 8):
            for gy in range(g0y, g0y + int(span_y // 200) + 8):
                px, py = cell(gx * 200, gy * 200)
                if 0 <= px < 2 * w and 0 <= py < 4 * h:
                    chars[(px // 2, py // 4)] = ("·", DIM)
        for style, path, dotted in self.layers:
            for (x0, y0), (x1, y1) in zip(path, path[1:]):
                (a, b), (c, d) = cell(x0, y0), cell(x1, y1)
                n = max(abs(c - a), abs(d - b), 1)
                # Solid lines are 2 dots thick (one dot looked faint): a mostly-sideways
                # line gets the dot below too, a mostly-up-and-down one the dot beside.
                thick = [(0, 0)] if dotted else [(0, 0), (0, 1) if abs(c - a) >= abs(d - b) else (1, 0)]
                for i, (ox, oy) in ((i, o) for i in range(n + 1) for o in thick):
                    px, py = a + (c - a) * i // n + ox, b + (d - b) * i // n + oy
                    if dotted and (px + py) % 2:
                        continue  # "driven" is a dotted trail, so the code lines stand out on top
                    if 0 <= px < 2 * w and 0 <= py < 4 * h:
                        key = (px // 2, py // 4)
                        bit = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]][py % 4][px % 2]
                        if colour.get(key) != style:
                            dots[key] = 0  # a new colour takes the whole cell: no mixed-colour smudges
                        dots[key] = dots.get(key, 0) | bit
                        colour[key] = style
        for label, (x, y), style in self.corners:
            px, py = cell(x, y)
            chars[(px // 2, py // 4)] = (label, style)
        if self.robot:
            x, y, hd = self.robot
            px, py = cell(x, y)
            chars[(px // 2, py // 4)] = (ARROW[int(((hd % 360) + 22.5) // 45) % 8], "bold " + AMBER)
        out = Text()
        for row in range(h):
            for col in range(w):
                if (col, row) in chars and (chars[(col, row)][0] != "·" or not dots.get((col, row))):
                    ch, st = chars[(col, row)]
                    out.append(ch, style=st)
                elif dots.get((col, row)):
                    out.append(chr(0x2800 + dots[(col, row)]), style=colour[(col, row)])
                else:
                    out.append(" ")
            out.append("\n")
        bar = max(1, int(200 / scale / 2))
        out.append("├" + "─" * max(0, bar - 2) + "┤", style=CREAM)
        out.append(" 200 mm  ", style=MAUVE)
        out.append("┄ driven ", style=CREAM)
        out.append("━ steps ", style="bold " + TEAL)
        out.append("━ arc  ", style="bold " + PINK)
        if len(attempts) > (0 if state["mode"] == "jog" else 1):
            out.append("┄ other attempts", style=GHOST_LINE)
        yield out


def mini_map():
    corners = [("S", (0.0, 0.0), "bold reverse " + LIME)]
    layers = []
    jogging = state["mode"] == "jog"
    current = None if jogging or selected is None else attempts[selected]
    for i, a in enumerate(attempts):  # earlier / other attempts: dim ghosts, letter at the end
        if a is current:
            continue
        layers.append((GHOST_LINE, simulate(a["code"]["steps"])[0], True))
        corners.append((a["letter"], a["pose"][:2], "bold " + GHOST_LINE))
    robot = None
    if jogging:
        trail, marks, robot = jog["trail"], spots(jog["moves"]), tuple(jog["pose"])
    elif current:
        trail, marks, robot = current["trail"], current["marks"], current["pose"]
    else:
        trail, marks = [], []
    # Bottom to top: ghosts, driven, arc, steps. A higher layer takes over a character
    # completely (only its own dots), and nothing is bold: bold braille draws as
    # chunky blocks in a lot of fonts.
    layers.append((CREAM, trail, True))  # driven: light dotted trail, under the code lines
    if current:
        layers.append((PINK, simulate(current["code"]["arc"])[0], False))
        layers.append((TEAL, simulate(current["code"]["steps"])[0], False))
    for i, ((x, y, _), _) in enumerate(marks):
        corners.append((str(i + 1), (x, y), "bold reverse " + AMBER))
    title = "[b]🗺  the path[/b] (forward is up)"
    if current:
        title += "  attempt [b]{}[/b]".format(current["letter"])
    return Panel(MiniMap(layers, corners, robot), title=title, title_align="left", border_style=MAUVE, box=box.ROUNDED)


def marks_table():
    marks = spots(jog["moves"]) if state["mode"] == "jog" else (
        attempts[selected]["marks"] if selected is not None else [])
    table = Table("#", "name", "x mm", "y mm", "heading", box=box.SIMPLE_HEAD, header_style="bold " + TEAL,
                  title="📍 must-hit spots", title_style="bold " + CREAM, title_justify="left", expand=True)
    for i, ((x, y, h), name) in enumerate(marks):
        table.add_row(str(i + 1), name, "{:.0f}".format(x), "{:.0f}".format(y), "{:.1f}".format(h))
    if not marks:
        if state["mode"] != "jog" and selected is None:
            return None
        return Text("📍 no must-hit spots: press p while jogging to mark one", style=MAUVE)
    return table


def code_panel(name, attempt):
    title, colour = {"steps": ("▶ step by step", TEAL), "arc": ("◠ smooth arcs", PINK)}[name]
    ran = "  ran ×{}".format(attempt["runs"][name]) if attempt["runs"][name] else ""
    return Panel(Syntax("\n".join(attempt["code"][name]), "python", theme="monokai", background_color="default"),
                 title="[b]{} {}[/b]{}".format(attempt["letter"], title, ran), title_align="left",
                 border_style=colour, box=box.ROUNDED)


def compare_panel():
    # The attempt to compare with: the latest one if you've picked an older one,
    # otherwise the one before.
    if selected is None or len(attempts) < 2:
        return None
    other = attempts[-1] if selected != len(attempts) - 1 else attempts[selected - 1]
    grid = Table(box=box.SIMPLE, expand=True, show_edge=False, padding=(0, 1),
                 header_style="bold " + GHOST)
    grid.add_column("steps", ratio=1, overflow="ellipsis", no_wrap=True)
    grid.add_column("arcs", ratio=1, overflow="ellipsis", no_wrap=True)
    def short(line):  # compact enough for half a panel: arc(radius=767, angle=48.88) -> arc 767 ↻48.9°
        line = line.split("  #")[0].replace("robot.", "").replace(", absolute=True", " abs")
        m = re.match(r"arc\(radius=(-?\d+), angle=(-?[\d.]+)\)", line)
        if m:
            return "arc {} {}{:.1f}°{}".format(abs(int(m[1])), "↻" if int(m[1]) > 0 else "↺", abs(float(m[2])),
                                               " back" if float(m[2]) < 0 else "")
        for port, side in SIDES.items():  # left_arm.run_angle(200, 137) -> motor right 137°
            m = re.match(re.escape(ATTACH_NAMES[port]) + r"\.run_angle\(\d+, (-?\d+)\)", line)
            if m:
                return "motor {} {}°".format(side, m[1])
        return line
    s, a = [short(l) for l in other["code"]["steps"]], [short(l) for l in other["code"]["arc"]]
    for i in range(max(len(s), len(a))):
        grid.add_row(s[i] if i < len(s) else "", a[i] if i < len(a) else "")
    return Panel(grid, title="[b]compare: attempt {}[/b]  (Tab picks it)".format(other["letter"]),
                 title_align="left", border_style=GHOST, box=box.ROUNDED, style=MAUVE)


def side_panels():
    parts = []
    if state["mode"] == "jog" and jog["keys"] == "motor":
        parts.append(Panel(Text("Motor keys: ← → pick the left (D) or right (C) attachment motor, ↑ ↓ turn it "
                                "one step. Put the attachment's gears on it with g (a adds a new one), and "
                                "steps and speeds count at the ARM, like run_C.py. m goes back to driving.",
                                style=MAUVE),
                           title="[b]attempt {}[/b]  motor keys".format(next_letter()), title_align="left",
                           border_style=CREAM, box=box.ROUNDED))
    elif state["mode"] == "jog":
        parts.append(Panel(Text("Drive it to the mission spot. Mark spots it must go through with p, and "
                                "add a note about where it is with #. Motor moves go in the code too. "
                                "m switches the keys to the attachment motors. "
                                "The code shows up here when you press Enter.", style=MAUVE),
                           title="[b]attempt {}[/b]".format(next_letter()), title_align="left",
                           border_style=TEAL, box=box.ROUNDED))
    elif selected is not None:
        current = attempts[selected]
        parts += [code_panel(name, current) for name in ("steps", "arc") if current["code"][name]]
    else:
        parts.append(Panel(Text("No attempts yet. Press n to drive the robot with the arrow keys.", style=MAUVE),
                           border_style=MAUVE, box=box.ROUNDED))
    for extra in (marks_table(), compare_panel() if state["mode"] != "jog" else None):
        if extra is not None:
            parts.append(extra)
    if len(attempts) > 1:
        picker = Text("attempts: ", style=MAUVE)
        for i, a in enumerate(attempts):
            style = "bold {} on {}".format(PLUM, TEAL) if i == selected else GHOST
            picker.append(" {} ".format(a["letter"]), style=style)
            picker.append(" ")
        parts.append(picker)
    if errors:
        parts.append(Panel(Text("\n".join(errors), style=CREAM), title="⚠ messages", border_style=PINK))
    return parts


def screen():
    width, height = console.size
    # The pixel header needs room: the sprite, then the team name (wider than the title).
    small = height < 36 or width < len(TEAM_ART.split("\n")[0]) + 45
    show_map = (width >= 100 and height >= 24) or height >= 40
    layout = Layout()
    parts = [Layout(header(small), name="header", size=1 if small else HEADER_ROWS + 2)]
    side = side_panels()
    main = Layout(name="main")
    if show_map and width >= 100:
        main.split_row(Layout(mini_map(), ratio=3), Layout(Group(*side), ratio=2))
    elif show_map:
        main.split_column(Layout(mini_map(), ratio=1), Layout(Group(*side), ratio=1))
    else:
        main.update(Group(*side))  # small window: code first, the map can wait
    parts += [main, Layout(status_bar(), size=4), Layout(key_bar(), size=1)]  # 2 lines of status text
    layout.split_column(*parts)
    return layout


# ---------------------------------------------------------------- the hub


class FakeHub:
    # Stands in for the hub when testing: "runs" a program by printing it, and fakes
    # jog moves with a perfect robot.
    def __init__(self):
        self.stdout_observable, self.listeners, self.task = self, [], None
        self.d = self.h = 0.0
        self.motor, self.spinning = dict(C=0.0, D=0.0), {}  # spinning: port -> (deg/s, since when)
        # gear = motor turns per arm turn; zero = the motor angle where the arm angle reads 0
        self.gear, self.zero = dict(C=1.0, D=1.0), dict(C=0.0, D=0.0)

    def subscribe(self, fn):
        self.listeners.append(fn)

    async def connect(self):
        await asyncio.sleep(0.3)

    async def disconnect(self):
        pass

    async def stop_user_program(self):
        if self.task:
            self.task.cancel()

    async def run(self, path, wait=False, print_output=False, line_handler=False):
        jogging = path.endswith("run_jog.py")
        if jogging:
            self.d = self.h = 0.0
            self.gear = {p: ratio(attach[p]) for p in "CD"}  # the jog program puts these on
            data = b"PROGRAM " + path.encode() + b"\nCALIBRATING\nBAT 7900\nJOG READY\n"
        else:
            data = b"PROGRAM " + path.encode() + b"\nCALIBRATING\nDRIVING\nBAT 7700\nDONE\n"
        self.jogging = jogging
        self.task = asyncio.create_task(self.play(data, stay=True))  # both stay on: jog until Q, a run for motor keys

    async def play(self, data, stay=False):
        set_running(True)
        try:
            for line in data.splitlines(True):
                self.say(line)
                await asyncio.sleep(0.05)
            while stay:
                await asyncio.sleep(3600)
        except asyncio.CancelledError:
            pass
        finally:
            set_running(False)

    def say(self, line):
        for fn in self.listeners:
            fn(line)

    async def write_line(self, text):
        # Like the real hub: the write returns at once, the move finishes later.
        asyncio.get_running_loop().create_task(self.move(text.split()))

    async def move(self, cmd):
        await asyncio.sleep(0.1)  # the move takes a moment
        if cmd[0] == "Q":
            self.say(b"DONE\n")
            self.task.cancel()
            return
        if not self.jogging:
            return  # a finished run only takes motor commands, and says nothing back
        for port, (deg_s, since) in self.spinning.items():  # spinning motors kept turning
            self.motor[port] += deg_s * self.gear[port] * (time.time() - since)
            self.spinning[port] = (deg_s, time.time())
        if cmd[0] == "F":
            self.d += float(cmd[1])
        elif cmd[0] == "T":
            self.h += float(cmd[1]) * 1.013  # a real gyro never lands on whole degrees
        elif cmd[0] == "M" and int(cmd[2]):
            self.spinning[cmd[1]] = (int(cmd[2]), time.time())
        elif cmd[0] == "M":
            self.spinning.pop(cmd[1], None)
        elif cmd[0] == "A":
            self.motor[cmd[1]] += float(cmd[3]) * self.gear[cmd[1]]
        elif cmd[0] == "G":  # like a real Motor() made again: the angle jumps to somewhere new
            gears = [[int(n) for n in t.split(",")] for t in cmd[2].split("/")] if cmd[2] != "-" else None
            self.gear[cmd[1]] = ratio(gears and {"gears": gears})
            self.zero[cmd[1]] = self.motor[cmd[1]] - 77 * self.gear[cmd[1]]
        arm = {p: int((self.motor[p] - self.zero[p]) / self.gear[p]) for p in "CD"}
        self.say("AT {} {} {} {}\n".format(int(self.d), round(self.h, 2), arm["C"], arm["D"]).encode())


async def connect():
    say("SEARCHING", "Looking for {}... is the hub on and blinking blue?".format(hub_name))
    if replay:
        hub = FakeHub()
    else:
        from pybricksdev.ble import find_device
        from pybricksdev.ble.pybricks import StatusFlag
        from pybricksdev.connections import ConnectionState
        from pybricksdev.connections.pybricks import PybricksHubBLE

        try:
            hub = PybricksHubBLE(await find_device(hub_name, timeout=10))
        except asyncio.TimeoutError:
            say("LOST", "Couldn't find {}. Turn it on (blinking blue), then press c.".format(hub_name))
            return None
        hub.status_observable.subscribe(lambda s: set_running(bool(s & StatusFlag.USER_PROGRAM_RUNNING)))
        hub.connection_state_observable.subscribe(
            lambda c: dropped() if c == ConnectionState.DISCONNECTED and state["connected"] else None)
    try:
        await asyncio.wait_for(hub.connect(), 15)
    except asyncio.TimeoutError:
        say("LOST", "Found {} but couldn't connect. Turn it off and on, then press c.".format(hub_name))
        return None
    hub.stdout_observable.subscribe(on_stdout)
    state["connected"] = True
    say("READY", "Connected to {}.".format(hub_name))
    return hub


async def hub_call(aw, seconds):
    # A Bluetooth call to a hub that has gone away can wait forever, which froze the
    # whole app (even q). Give up after a few seconds and say the hub is lost instead.
    try:
        return await asyncio.wait_for(aw, seconds)
    except asyncio.TimeoutError:
        dropped()
        raise RuntimeError("the hub stopped answering") from None


async def start(hub, path, mode):
    # Stop whatever is running first, so a new program can replace it.
    if state["running"]:
        await hub_call(hub.stop_user_program(), 3)
        for _ in range(40):
            if not state["running"]:
                break
            await asyncio.sleep(0.05)
    # Only now switch modes. Switching first let the OLD program's "stopped" report
    # land in the new mode (jog then thought it had ended, and ignored "JOG READY").
    # Marking it stopped here also means a late report can't flip the new mode.
    state["running"] = state["arrived"] = False
    state["mode"] = mode
    stdout_buf.clear()
    with contextlib.redirect_stderr(io.StringIO()):  # hide pybricksdev's upload progress bar
        await hub_call(hub.run(path, wait=False, print_output=False, line_handler=False), 20)


async def start_jog(hub):
    jog_reset()
    path = os.path.join(tmp, "run_jog.py")
    with open(path, "w") as f:
        f.write(JOG_PROGRAM.format(speed=SPEEDS[jog["speed"]][0], rate=SPEEDS[jog["speed"]][1], gears=gears_args(attach)))
    say("UPLOADING", "Sending the jog program for attempt {}... then hands off until the light is green.".format(
        next_letter()))
    await start(hub, path, "jog")


ATTACH_KEYS = {"c": ("C", 1), "v": ("C", -1), "d": ("D", 1), "f": ("D", -1)}  # key: (port, direction)


async def toggle_motor(key):
    # After a test run arrives: tap to spin an attachment motor, tap again to stop, at the
    # motor-keys speed, to try the attachment at the mission spot. Not saved in the code
    # (while jogging, the motor keys do that).
    port, direction = ATTACH_KEYS[key]
    jog["motors"][port] = 0 if jog["motors"][port] == direction else direction
    await hub_call(the_hub.write_line("M {} {}".format(port, MOTOR_SPEEDS[jog["mspeed"]] * jog["motors"][port])), 3)


MOTOR_KEYS = ("UP", "DOWN", "LEFT", "RIGHT", "[", "]", "-", "+", "=", "g", "a")  # what m changes


async def motor_key(key):
    # The motor keys: the same arrows and [ ] - + as driving, for the picked attachment motor.
    port = jog["motor"]
    if key == "m":
        jog["keys"] = "motor" if jog["keys"] == "drive" else "drive"
        say("JOG", "Motor keys: ← → pick a motor, ↑ ↓ turn it a step, g puts an attachment's gears on it."
            if jog["keys"] == "motor" else "Drive keys: the arrows drive the robot again.")
    elif key in ("LEFT", "RIGHT"):
        jog["motor"] = "D" if key == "LEFT" else "C"
        say("JOG", "Motor {} ({} attachment) picked: ↑ ↓ turn it.".format(PORT[jog["motor"]], SIDES[jog["motor"]]))
    elif key in ("UP", "DOWN"):
        step = MOTOR_STEPS[jog["mstep"]]  # one run_angle() per press; holding keeps at most one waiting
        await jog_send("A", port, MOTOR_SPEEDS[jog["mspeed"]], step if key == "UP" else -step)
    elif key in ("[", "]"):
        jog["mstep"] = max(0, min(len(MOTOR_STEPS) - 1, jog["mstep"] + (1 if key == "]" else -1)))
    elif key in ("-", "+", "="):
        jog["mspeed"] = max(0, min(len(MOTOR_SPEEDS) - 1, jog["mspeed"] + (-1 if key == "-" else 1)))
    elif key == "g" and not gears_blocked(port):  # no gears -> each saved attachment -> no gears
        options = [None] + attachments
        if not attachments:
            say("JOG", "No saved attachments yet{}: a adds one.".format(
                "" if os.path.exists(ATTACHMENTS_FILE) else " (no attachments.json)"))
        else:
            put_on(port, options[(options.index(attach[port]) + 1) % len(options) if attach[port] in options else 1])
    elif key == "a" and not gears_blocked(port):
        ask("NAME IT", "Name the attachment on motor {} ({}), like \"lift arm\":".format(PORT[port], SIDES[port]),
            lambda name: name_attachment(port, name))


def gears_blocked(port):
    # Changing gears rebuilds the motor on the hub: never while the robot is still doing
    # something (that move would be saved with the new gears).
    if jog["busy"] or jog["queue"]:
        say("JOG", "Wait for the robot to finish that move, then change the gears.")
    else:
        return False
    return True


def put_on(port, attachment):
    # Say which attachment is on the motor; the hub puts its gears on (G C 12,28/12,20).
    # Busy right now (gears_blocked() made sure it wasn't), so a key pressed straight after
    # waits for the new gears instead of slipping in ahead of them with the old ones.
    attach[port] = attachment
    wire = "/".join(",".join(str(n) for n in train) for train in trains(attachment["gears"])) if attachment else "-"
    jog["busy"], jog["sent"] = "G", ("G", port, wire)
    asyncio.get_running_loop().create_task(hub_call(the_hub.write_line("G {} {}".format(port, wire)), 3))
    if attachment:
        say("JOG", "Motor {} has {} on: {:g} motor turns per arm turn, so steps and speeds are at the arm now."
            .format(PORT[port], attachment["name"], round(ratio(attachment), 1)))
    else:
        say("JOG", "Motor {} has no gears: steps and speeds are motor degrees.".format(PORT[port]))


def name_attachment(port, name):
    if not name:
        say("JOG", "No name, so no new attachment.")
        return
    ask("GEARS", "Gears for {}, motor gear first, like set_gears(): [12, 36] or [[12, 28], [12, 20]]"
        .format(name), lambda text: add_attachment(port, name, text))


def add_attachment(port, name, text):
    # Check the gears, save the attachment to attachments.json and put it on the motor.
    if text is None:
        say("JOG", "No new attachment.")
        return
    try:
        gears = ast.literal_eval(text)
    except Exception:
        gears = None
    if not gears_ok(gears):
        say("JOG", "\"{}\" isn't gears: type a list like [12, 36] or [[12, 28], [12, 20]]. Nothing saved."
            .format(text))
        return
    new = {"name": name, "gears": gears}
    attachments[:] = [a for a in attachments if a["name"] != name] + [new]  # same name = fixing it
    try:
        saved = save_attachments()
    except OSError as e:
        saved = False
        errors.append("Couldn't save attachments.json: {}".format(e))
    if gears_blocked(port):
        state["status"] += " {} is saved: g puts it on.".format(name)
        return
    put_on(port, new)
    if not saved:
        state["status"] += " (Only for now: it isn't saved.)"


async def jog_key(key):
    # Two separate key sets, like vim's modes: m swaps them. Motor keys have no marking
    # (the robot isn't going anywhere); both have # notes, u undo and Enter.
    if key == "m" or (jog["keys"] == "motor" and key in MOTOR_KEYS):
        return await motor_key(key)
    if jog["keys"] == "motor" and key not in ("#", "u", "\n", "\r"):
        return
    (mm, deg) = STEPS[jog["step"]]
    moves = {"UP": ("F", mm), "DOWN": ("F", -mm), "LEFT": ("T", -deg), "RIGHT": ("T", deg)}
    if key in moves:
        await jog_send(*moves[key])
    elif key in ("[", "]"):
        jog["step"] = max(0, min(len(STEPS) - 1, jog["step"] + (1 if key == "]" else -1)))
    elif key in ("-", "+", "="):
        jog["speed"] = max(0, min(len(SPEEDS) - 1, jog["speed"] + (-1 if key == "-" else 1)))
        await jog_send("S", *SPEEDS[jog["speed"]])
    elif key == "u":
        await jog_undo()
    elif key in ("p", " "):
        number = len(spots(jog["moves"])) + 1
        ask("NAME IT", "Name must-hit spot {} for the code, like \"by the drone\" (Enter = no name):".format(number),
            lambda name: mark_spot(number, name))
    elif key == "#":
        ask("NOTE", "A note for the code about where the robot is now:", add_note)
    elif key in ("\n", "\r"):
        for _ in range(100):  # let the last move or motor stop land first, so it's in the code
            if not (jog["busy"] or jog["queue"]):
                break
            await asyncio.sleep(0.05)
        attempt = jog_finish()
        state["mode"] = "jogged"
        say("READY", "Attempt {} saved: {} moves, {} must-hit spots. Put the robot on the launch spot and pick a key."
            .format(attempt["letter"], len(jog["moves"]), len(attempt["marks"])))
        await hub_call(the_hub.write_line("Q"), 3)


def mark_spot(number, name):
    # The spot is where the robot is when you press Enter on its name.
    if name is None:
        say("JOG", "Not marked.")
        return
    jog["moves"].append(("P", tuple(jog["pose"]), name))
    say("JOG", "Marked must-hit spot {}{}.".format(number, ": " + name if name else ""))


def add_note(text):
    if text:
        jog["moves"].append(("#", text))
        say("JOG", "Note added: # {}".format(text))
    else:
        say("JOG", "No note added.")


def ask(callout, prompt, done):
    # Open the text box: keys type into it (main() sends them to type_key) until
    # Enter calls done(text), or Esc calls done(None).
    state["typing"] = dict(callout=callout, prompt=prompt, done=done, text="")


def type_key(key):
    typing = state["typing"]
    if key in ("\n", "\r", "\x1b"):
        state["typing"] = None
        typing["done"](typing["text"].strip() if key != "\x1b" else None)
    elif key in ("\x7f", "\x08"):
        typing["text"] = typing["text"][:-1]
    elif len(key) == 1 and key.isprintable():
        typing["text"] += key


async def drive(hub, name):
    runs[name] += 1
    letter = attempts[selected]["letter"]
    path = os.path.join(tmp, "run_{}.py".format(name))
    with open(path, "w") as f:
        tune, notes = song()
        state["song"] = tune
        # Inside drive() every robot call is awaited, so the tune can play alongside it.
        # Gears go on BEFORE that starts: the hub can't make a motor once multitasking
        # has begun (RuntimeError). So the first set_gears() line
        # moves up front, and a later one (gears changed mid-path) can't run here.
        gears = [line for line in code[name] if line.startswith(NAMES["gears"] + "(")]
        body = [("# (test run can't change gears mid-drive) " + line) if line in gears[1:] else line
                for line in code[name] if line != (gears[0] if gears else None)]
        f.write(PROGRAM.format(gears=gears[0] if gears else "",
                               code="\n".join("    " + ("await " if line.startswith(("robot.", ATTACH_NAMES["C"] + ".", ATTACH_NAMES["D"] + ".")) else "")
                                              + line for line in body), **notes))
        if len(gears) > 1:
            errors.append("Attempt {} changes gears mid-path: the test run keeps the first gears.".format(letter))
    # No countdown: the robot is already on the launch spot, so it goes as soon as the gyro is ready.
    say("UPLOADING", "Sending attempt {} {} code...".format(letter, name))
    await start(hub, path, name)


def copy_code(name):
    # Selecting text in a full-screen app grabs the borders too: put just the code
    # on the clipboard instead, ready to paste into a run file.
    if not code[name]:
        return
    import pyperclip
    try:
        pyperclip.copy("\n".join(code[name]) + "\n")
    except pyperclip.PyperclipException:
        say("READY", "Couldn't reach the clipboard here: every attempt's code is printed when you quit (q).")
        return
    say("READY", "Copied attempt {} {} code ({} lines). Paste it into your run file with {}+V.".format(
        attempts[selected]["letter"], name, len(code[name]), "Cmd" if sys.platform == "darwin" else "Ctrl"))


def pick(step):
    # Tab / > = next attempt, Shift+Tab / < = previous.
    if attempts:
        select(((selected if selected is not None else 0) + step) % len(attempts))
        say("READY", "Picked attempt {}: s / a / Enter / 1 / 2 use it now.".format(attempts[selected]["letter"]))


def clear_all():
    # Backspace asks first, so one stray key can't throw away every attempt.
    if time.time() - state["confirm_clear"] < 5:
        attempts.clear()
        select(None)
        state["confirm_clear"] = 0.0
        say("READY", "Cleared every attempt. Press n to start again at A.")
    else:
        state["confirm_clear"] = time.time()
        say("CLEAR ALL?", "Press Backspace again to throw away all {} attempts. Any other key keeps them.".format(
            len(attempts)))


async def main():
    global last, the_hub
    keys = asyncio.Queue()
    keyboard.start(keys)  # every keypress, by name; Ctrl+C = quit cleanly
    # screen=True takes over the whole window like vim, and gives it back on exit.
    with Live(console=console, refresh_per_second=10, get_renderable=screen, screen=True):
        # What the last key started runs alongside the key loop, so q and x always answer.
        action = asyncio.create_task(act("startup"))
        while True:
            key = await keys.get()
            if key == "QUIT":
                break
            if state["typing"]:  # the text box is open: keys are letters, not commands
                type_key(key)
                continue
            key = key if len(key) > 1 else key.lower()
            if key == "q":
                break
            jogging = state["mode"] == "jog" and state["running"]
            if action and not action.done() and not jogging:
                if key == "x":  # still uploading: cancel it
                    action.cancel()
                    say("STOPPED", "Cancelled.")
                continue  # one thing at a time; other keys wait until it's finished
            action = asyncio.create_task(act(key))
        if action and not action.done():
            action.cancel()
        if the_hub and state["connected"]:
            with contextlib.suppress(Exception):
                if state["running"]:
                    await hub_call(the_hub.stop_user_program(), 3)  # don't leave the robot driving
                await asyncio.wait_for(the_hub.disconnect(), 3)


async def act(key):
    global last, the_hub
    hub = the_hub
    jogging = state["mode"] == "jog" and state["running"]
    if key not in ("\x7f", "\x08"):
        if state["callout"] == "CLEAR ALL?":
            say("READY", "Kept all the attempts.")
        state["confirm_clear"] = 0.0  # any other key cancels "clear all?"
    try:
        if key == "startup":
            the_hub = await connect()
            if the_hub:
                await start_jog(the_hub)  # straight into driving: jogging is the only way in
        elif jogging:
            if key == "x":
                say("STOPPED", "Stopping...")
                await hub_call(hub.stop_user_program(), 3)
            else:
                await jog_key(key)
        elif key in ("1", "2"):
            copy_code("steps" if key == "1" else "arc")
        elif key in ("\t", ">", "."):
            pick(1)
        elif key in ("BACKTAB", "<", ","):
            pick(-1)
        elif key in ("\x7f", "\x08"):
            if attempts:
                clear_all()
        elif key == "c" and not state["connected"]:
            the_hub = await connect()
        elif not (hub and state["connected"]):
            return
        elif key == "x" and state["running"]:
            say("STOPPED", "Stopping...")
            await hub_call(hub.stop_user_program(), 3)
        elif key in ATTACH_KEYS and state["arrived"]:
            await toggle_motor(key)
        elif key in ("n", "j"):  # n = new attempt (j still works, from before)
            await start_jog(hub)
        elif key in ("s", "a") and code["steps" if key == "s" else "arc"]:
            last = "steps" if key == "s" else "arc"
            await drive(hub, last)
        elif key in ("\n", "\r", " ") and code[last]:
            await drive(hub, last)
    except Exception as e:  # a failed upload shouldn't end the session
        errors.append("{}: {}".format(type(e).__name__, e))
        del errors[:-15]


def run():
    if not sys.stdin.isatty():
        # The key menu reads single keypresses, which needs a real terminal window.
        sys.exit("Run this in a terminal window (Windows Terminal, Terminal, or VS Code's terminal): "
                 "it needs the keyboard.")
    with keyboard.raw_keys():  # one keypress at a time, no Enter needed
        asyncio.run(main())
    # Plain copy of every attempt's code, in the normal screen so it's there to copy.
    for a in attempts:
        for name in ("steps", "arc"):
            if a["code"][name]:
                print("\n# attempt {}: {}".format(a["letter"], "step by step" if name == "steps" else "smooth arcs"))
                print("\n".join(a["code"][name]))


if __name__ == "__main__":
    run()
