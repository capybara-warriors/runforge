# Golden fixtures for the web app's core: run the REAL Python functions on a few hundred
# paths and save what they return, so the JavaScript ports can be checked against them
# line for line. Run from the repo root:
#
#     uv run python tests/web/make_fixtures.py
#
# It writes tests/web/fixtures/path_math.json and tests/web/fixtures/codegen.json.
# The paths are seeded, so running it again gives the same files.

import json
import os
import random
import sys
import tempfile
from math import cos, radians, sin

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "fixtures")
sys.path.insert(0, os.path.join(HERE, "..", "..", "src"))

# Importing runforge.app starts the app's set-up: it reads the command line and needs a
# robot.toml in the current folder. Give it a default one in a temporary folder and the
# pretend-hub flag, so it loads without a robot or a screen.
from runforge import config  # noqa: E402

work = tempfile.mkdtemp(prefix="runforge_fixtures_")
config.write_template(os.path.join(work, "robot.toml"))
os.chdir(work)
sys.argv = ["runforge", "--replay"]
from runforge import app, path_math  # noqa: E402

# The default names are the ones the web app's hub programs use.
assert app.NAMES == {"C": "right_arm", "D": "left_arm", "gears": "set_gears"}, app.NAMES

rng = random.Random(20261205)

ARMS = [
    {"name": "lift arm", "gears": [12, 36]},
    {"name": "crane", "gears": [[12, 28], [12, 20]]},
    {"name": "flipper", "gears": [8, 24]},
]


def plain(value):
    # tuples -> lists, all the way down, so JSON holds them the way JS will build them
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    return value


class Jog:
    """A pretend jog: builds moves exactly the way app.jog_line() does from AT replies,
    with a gyro that never lands on whole degrees."""

    def __init__(self):
        self.pose = [0.0, 0.0, 0.0]
        self.d = 0.0
        self.moves = []
        self.attach = {"C": None, "D": None}

    def at(self, kind, d, h, sent=None):
        # the body of app.jog_line() for one AT reply
        if kind in ("F", "U"):
            moved = d - self.d
            self.pose[0] += moved * cos(radians(h))
            self.pose[1] += moved * sin(radians(h))
        if kind == "F":
            self.moves.append(("F", moved, tuple(self.pose)))
        elif kind == "T":
            self.moves.append(("T", h, self.pose[2]))
        elif kind == "A":
            self.moves.append(("M", sent[1], sent[3], tuple(self.pose), sent[2], dict(self.attach)))
        self.d, self.pose[2] = d, h

    def forward(self, mm, drift=0.0):
        self.at("F", self.d + mm, self.pose[2] + drift)

    def turn(self, deg, exact=False):
        self.at("T", self.d, self.pose[2] + (deg if exact else round(deg * 1.013, 2)))

    def turn_to(self, h):
        self.at("T", self.d, h)

    def motor(self, port, deg, speed=200):
        self.at("A", self.d, self.pose[2], ("A", port, speed, deg))

    def mark(self, name=""):
        self.moves.append(("P", tuple(self.pose), name))

    def note(self, text):
        self.moves.append(("#", text))

    def gears(self, port, attachment):
        self.attach[port] = attachment


def hand_cases():
    cases = {}

    j = Jog()
    for _ in range(5):
        j.forward(100)
    cases["straight run of steps"] = j

    j = Jog()
    j.forward(200)
    j.turn(90)
    j.forward(150)
    j.mark("by the wall")
    j.turn(-45)
    j.forward(300)
    cases["square corner then spot"] = j

    for side in (1, -1):
        j = Jog()
        for _ in range(6):
            j.forward(50)
            j.turn(15 * side)
        j.mark("round the model")
        j.forward(100)
        cases["swerve " + ("right" if side > 0 else "left")] = j

    j = Jog()
    j.forward(300)
    j.mark("out")
    j.turn(30)
    j.forward(-100)
    j.turn(30)
    j.forward(-100)
    j.turn(30)
    j.forward(-100)
    j.mark("backed round")
    cases["reverse arc leg"] = j

    j = Jog()
    j.forward(300)
    j.mark()
    j.forward(-250)
    j.mark()
    cases["reverse straight leg"] = j

    j = Jog()
    j.forward(200)
    j.mark("a")
    j.turn(120)
    j.forward(50)
    j.turn(-20)
    j.forward(50)
    j.turn(20)
    j.forward(50)
    j.mark("sharp")
    cases["sharp corner over 80"] = j

    j = Jog()
    j.forward(100)
    j.turn(-20)
    j.forward(30)
    j.turn(40)
    j.forward(30)
    j.turn(-20, exact=True)
    j.forward(400, drift=0.2)
    j.mark("almost straight")
    cases["sweep under 2"] = j

    j = Jog()
    j.forward(250)
    j.mark("one")
    j.mark("one again")
    j.forward(2)
    j.mark("one more")
    cases["duplicate spots"] = j

    j = Jog()
    j.forward(100)
    j.turn(170)
    j.forward(100)
    cases["big turn at the end"] = j

    j = Jog()
    j.forward(100)
    j.mark()
    j.turn(-100)
    cases["big turn after a spot"] = j

    j = Jog()
    j.forward(150)
    j.motor("C", 45)
    j.motor("C", 45)
    j.motor("C", -15)
    j.motor("D", 90)
    j.motor("D", -90)
    j.forward(50)
    cases["motor moves no gears"] = j

    j = Jog()
    j.gears("C", ARMS[0])
    j.forward(100)
    j.motor("C", 90)
    j.gears("D", ARMS[1])
    j.motor("D", -45)
    j.motor("C", 15)
    j.gears("C", None)
    j.motor("C", 5)
    j.turn(30)
    j.forward(80)
    j.motor("D", 15)
    cases["gear changes"] = j

    j = Jog()
    j.gears("C", ARMS[2])
    j.motor("C", 90, speed=200)
    j.motor("C", 90, speed=100)
    j.motor("C", 5)
    j.motor("C", -5)
    cases["motor speeds and cancelling"] = j

    j = Jog()
    j.note("start: wheels on the line")
    j.forward(100)
    j.note("past the bridge")
    j.mark("bridge")
    j.note("before turning")
    j.turn(45)
    j.forward(100)
    j.note("at the end")
    cases["notes before and after driving"] = j

    j = Jog()
    j.at("F", 0.5, 0.0)
    j.at("F", 3.0, 2.5)
    j.at("T", 3.0, -3.5)
    j.at("F", 103.5, -3.5)
    j.at("T", 103.5, 0.5)
    j.at("T", 103.5, 1.5)
    j.at("F", 104.5, 1.5)
    j.motor("C", 2.5)
    j.mark("half")
    j.at("F", 205.0, 1.5)
    cases["half-way rounding"] = j

    j = Jog()
    j.forward(0.4)
    j.forward(0.4)
    j.turn(0.2, exact=True)
    cases["tiny moves leave nothing"] = j

    j = Jog()
    cases["no moves"] = j

    j = Jog()
    j.forward(500)
    j.turn(90)
    j.forward(400)
    j.turn(90)
    j.forward(500)
    j.turn(90)
    j.forward(400)
    j.mark("home")
    j.turn(90)
    cases["round and back to the start"] = j

    return cases


def random_jog(arcs):
    j = Jog()
    steps = [(5, 1), (10, 5), (25, 5), (50, 15), (100, 30)]
    for _ in range(rng.randint(1, 20)):
        mm, deg = rng.choice(steps)
        r = rng.random()
        if r < 0.42:
            sign = 1 if rng.random() < 0.8 else -1
            j.forward(sign * mm + rng.choice([0, 0, 0, -1, 1, 0.5, -0.5]), drift=rng.choice([0, 0, 0.3, -0.2, 1.1]))
        elif r < 0.72:
            j.turn(deg * rng.choice([1, -1]))
        elif r < 0.82:
            j.motor(rng.choice("CD"), rng.choice([1, 5, 15, 45, 90]) * rng.choice([1, -1]))
        elif r < 0.86:
            j.gears(rng.choice("CD"), rng.choice([None] + ARMS))
        elif r < 0.94:
            if arcs:
                j.mark(rng.choice(["", "", "spot", "by the tree"]))
        else:
            j.note(rng.choice(["check here", "slow bit", "arm down"]))
    return j


def codegen_case(name, j, full=True):
    pose = tuple(j.pose)
    steps = app.steps_code(j.moves)
    merged = app.merge_motors(j.moves)
    arc = app.arc_code(merged, pose)
    case = {"name": name, "moves": plain(j.moves), "pose": list(pose),
            # merge_motors() output only where it changed something, to keep the file small
            "merged": plain(merged) if plain(merged) != plain(j.moves) else None, "steps": steps, "arc": arc}
    if full:
        # simulate() of the arc code makes a point every 3 degrees of arc: only some
        # cases carry it, to keep the fixtures small.
        for kind, lines in (("steps", steps), ("arc", arc)):
            path, heading = app.simulate(lines)
            case["sim_" + kind] = {"path": plain(path), "heading": heading}
    return case


def path_math_cases():
    out = {"normalize": [], "bend": [], "straight_leg": [], "arc_leg": [], "face": []}
    for a in [0, 180, -180, 181, -181, 270, -190, 540, -540, 359.5, 12.25]:
        out["normalize"].append([a, path_math.normalize(a)])
    for _ in range(60):
        pts = [(round(rng.uniform(-500, 500), 1), round(rng.uniform(-500, 500), 1)) for _ in range(rng.randint(0, 6))]
        start = (round(rng.uniform(-300, 300), 1), round(rng.uniform(-300, 300), 1))
        end = start if rng.random() < 0.15 else (round(rng.uniform(-300, 300), 1), round(rng.uniform(-300, 300), 1))
        out["bend"].append([plain(pts), list(start), list(end), path_math.bend(pts, start, end)])
    poses = [(0.0, 0.0, 0.0), (0.0, 0.0, 90), (10.0, -5.0, 33.3)]
    spots = [(100.5, 0.0), (101.5, 0.0), (0.0, 100.0), (-100.0, 0.0), (2.0, 2.0), (300.0, 30.0), (300.0, -30.0),
             (50.0, 200.0), (-50.0, -200.0), (400.0, 4.0), (400.0, -3.0)]
    pairs = [(p, s) for p in poses for s in spots]
    for _ in range(70):
        pairs.append((tuple(round(rng.uniform(-a, a), 1) for a in (600, 600, 400)),
                      tuple(round(rng.uniform(-a, a), 1) for a in (600, 600, 180))))
    for pose, spot in pairs:
        for reverse in (False, True):
            lines, end = path_math.straight_leg(pose, spot, reverse)
            out["straight_leg"].append([list(pose), list(spot), reverse, lines, list(end)])
            lines, end = path_math.arc_leg(pose, spot, reverse)
            out["arc_leg"].append([list(pose), list(spot), reverse, lines, list(end)])
    for pose, heading in [((0.0, 0.0, 0.0), 2.5), ((0.0, 0.0, 0.0), 3.5), ((0.0, 0.0, 0.4), 0.0),
                          ((1.0, 2.0, 10.0), 60.0), ((1.0, 2.0, 10.0), 54.0), ((0.0, 0.0, 170.0), -170.0),
                          ((0.0, 0.0, -10.6), 350.0), ((0.0, 0.0, 400.0), 10.0)]:
        lines, end = path_math.face(pose, heading)
        out["face"].append([list(pose), heading, lines, list(end)])
    for _ in range(80):
        pose = tuple(round(rng.uniform(-a, a), 1) for a in (600, 600, 400))
        heading = rng.choice([round(rng.uniform(-200, 200)), round(rng.uniform(-200, 200), 1)])
        lines, end = path_math.face(pose, heading)
        out["face"].append([list(pose), heading, lines, list(end)])
    return out


def main():
    os.makedirs(OUT, exist_ok=True)
    cases = [codegen_case(name, j) for name, j in hand_cases().items()]
    for i in range(130):
        cases.append(codegen_case("random {}".format(i), random_jog(arcs=i % 4 != 0), full=i < 25))
    with open(os.path.join(OUT, "codegen.json"), "w", encoding="utf-8") as f:
        json.dump({"arms": ARMS, "cases": cases}, f, separators=(",", ":"))
    with open(os.path.join(OUT, "path_math.json"), "w", encoding="utf-8") as f:
        json.dump(path_math_cases(), f, separators=(",", ":"))
    for name in ("codegen.json", "path_math.json"):
        print(name, os.path.getsize(os.path.join(OUT, name)), "bytes")


main()
