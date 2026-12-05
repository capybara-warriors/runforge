# robot.toml: everything RunForge needs to know about one team's robot. The app reads it
# at start-up; `runforge init` writes a commented one to fill in. Kept free of the app's
# screen and Bluetooth code so it can be tested on its own.

import argparse
import os
import re
import sys
import tomllib

CONFIG_NAME = "robot.toml"

TEMPLATE = """\
# RunForge settings for one robot. Edit the values to match yours, then run runforge.
# Ports are the letters printed on the hub (A-F). A direction is "clockwise" or
# "counterclockwise": the way the motor turns when the robot drives FORWARD
# (drive motors), or when the arm moves the way you call "up" (attachment motors).

team = "{team}"      # shown at the top of the screen
hub = "{hub}"        # the hub's Bluetooth name, as set in Pybricks Code

[drive]
left_port = "{left_port}"
left_direction = "{left_direction}"
right_port = "{right_port}"
right_direction = "{right_direction}"
wheel_diameter = {wheel_diameter}   # mm. Calibrate it: drive 500 mm, measure, scale
axle_track = {axle_track}       # mm, wheel centre to wheel centre. Calibrate: turn 4 x 360, scale

# The two attachment motors (leave a port empty on the robot if you have only one).
[attachments]
left_port = "{a_left_port}"
left_direction = "{a_left_direction}"
right_port = "{a_right_port}"
right_direction = "{a_right_direction}"

# The names the copied code uses, so it pastes straight into your own program.
# `runforge starter` prints a program header that defines them.
[code]
left_motor = "{left_motor}"           # left_motor.run_angle(speed, degrees)
right_motor = "{right_motor}"
set_gears = "{set_gears}"   # set_gears(left=[12, 36], right=None): angles count at the arm
"""

DEFAULTS = {
    "team": "My Team", "hub": "Pybricks Hub",
    "left_port": "A", "left_direction": "counterclockwise", "right_port": "B", "right_direction": "clockwise",
    "wheel_diameter": 56, "axle_track": 112,
    "a_left_port": "D", "a_left_direction": "clockwise", "a_right_port": "C", "a_right_direction": "counterclockwise",
    "left_motor": "left_arm", "right_motor": "right_arm", "set_gears": "set_gears",
}

NAME = re.compile(r"^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$")  # a variable, or object.attribute
RESERVED = {"robot", "hub", "motors", "attach", "gear", "spin", "turned", "commands", "speed", "drive", "music",
            "multitask", "run_task", "wait", "Motor", "Port", "Direction", "Color", "DriveBase", "PrimeHub"}


class ConfigError(Exception):
    pass


def default_dir():
    # Where robot.toml lives when there's none in the current folder: the per-user
    # settings folder, so a double-clicked runforge.exe finds the same file every time.
    if os.name == "nt":
        return os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), "RunForge")
    return os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "runforge")


def find(explicit=None):
    # --config wins, then ./robot.toml, then the per-user one.
    if explicit:
        return os.path.abspath(explicit)
    here = os.path.abspath(CONFIG_NAME)
    return here if os.path.exists(here) else os.path.join(default_dir(), CONFIG_NAME)


def write_template(path, **values):
    if os.path.exists(path):
        raise ConfigError("{} already exists: edit it, or delete it to start again.".format(path))
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(TEMPLATE.format(**{**DEFAULTS, **values}))


def _port(table, key, where):
    value = str(table.get(key, "")).strip().upper()
    if value not in tuple("ABCDEF"):
        raise ConfigError("{}.{} must be a hub port letter A-F, not {!r}.".format(where, key, table.get(key)))
    return value


def _direction(table, key, where):
    value = str(table.get(key, "")).strip().lower().replace("-", "").replace("_", "").replace(" ", "")
    if value not in ("clockwise", "counterclockwise"):
        raise ConfigError('{}.{} must be "clockwise" or "counterclockwise", not {!r}.'.format(
            where, key, table.get(key)))
    return "COUNTERCLOCKWISE" if value == "counterclockwise" else "CLOCKWISE"


def _number(table, key, where):
    value = table.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 10 <= value <= 1000:
        raise ConfigError("{}.{} must be a size in mm, like 56, not {!r}.".format(where, key, value))
    return float(value)


def _name(table, key, default):
    value = str(table.get(key, default)).strip()
    if not NAME.match(value) or value.split(".")[0] in RESERVED:
        raise ConfigError("code.{} must be a Python name like left_arm or bot.left_arm (and not one RunForge "
                          "uses itself, like robot or hub), not {!r}.".format(key, value))
    return value


def parse(data):
    # The checked settings as one flat dict, or ConfigError saying what to fix.
    drive, arms, code = data.get("drive", {}), data.get("attachments", {}), data.get("code", {})
    cfg = {
        "team": str(data.get("team", DEFAULTS["team"]))[:40],
        "hub": str(data.get("hub", "")).strip(),
        "drive_left": (_port(drive, "left_port", "drive"), _direction(drive, "left_direction", "drive")),
        "drive_right": (_port(drive, "right_port", "drive"), _direction(drive, "right_direction", "drive")),
        "wheel_diameter": _number(drive, "wheel_diameter", "drive"),
        "axle_track": _number(drive, "axle_track", "drive"),
        # Inside the app the right attachment motor is "C" and the left one "D", whatever
        # ports they are really on (the keys c v / d f spin them): these say which ports.
        "arm_ports": {"C": (_port(arms, "right_port", "attachments"), _direction(arms, "right_direction", "attachments")),
                      "D": (_port(arms, "left_port", "attachments"), _direction(arms, "left_direction", "attachments"))},
        "names": {"C": _name(code, "right_motor", DEFAULTS["right_motor"]),
                  "D": _name(code, "left_motor", DEFAULTS["left_motor"]),
                  "gears": _name(code, "set_gears", DEFAULTS["set_gears"])},
    }
    if not cfg["hub"]:
        raise ConfigError("hub must be the hub's Bluetooth name, like \"capy\".")
    used = [cfg["drive_left"][0], cfg["drive_right"][0], cfg["arm_ports"]["C"][0], cfg["arm_ports"]["D"][0]]
    if len(set(used)) < 4:
        raise ConfigError("Two motors share a port: drive {} / {}, attachments {} / {}.".format(*used))
    if len({cfg["names"]["C"], cfg["names"]["D"], cfg["names"]["gears"]}) < 3:
        raise ConfigError("code.left_motor, code.right_motor and code.set_gears need three different names.")
    return cfg


def load(path):
    try:
        with open(path, "rb") as f:
            return parse(tomllib.load(f))
    except tomllib.TOMLDecodeError as e:
        raise ConfigError("{} isn't valid TOML: {}".format(path, e)) from None


def setup_code(cfg, for_runforge=True):
    """The Pybricks lines that build the robot. for_runforge=False is the header a team
    pastes into its own program (`runforge starter`): the same robot and the names the
    copied code uses, without RunForge's jog plumbing."""
    (lp, ld), (rp, rd) = cfg["drive_left"], cfg["drive_right"]
    ports = cfg["arm_ports"]
    names = cfg["names"]
    lines = [
        "from pybricks.hubs import PrimeHub",
        "from pybricks.parameters import Color, Direction, Port",
        "from pybricks.pupdevices import Motor",
        "from pybricks.robotics import DriveBase",
        "from pybricks.tools import wait" + (", read_input_byte" if for_runforge else ""),
        "",
        "hub = PrimeHub()",
        "robot = DriveBase(Motor(Port.{}, Direction.{}), Motor(Port.{}, Direction.{}), {:g}, {:g})".format(
            lp, ld, rp, rd, cfg["wheel_diameter"], cfg["axle_track"]),
        "robot.use_gyro(True)",
        "",
        "PORTS = dict(C=(Port.{}, Direction.{}), D=(Port.{}, Direction.{}))  # right, left attachment motor".format(
            *ports["C"], *ports["D"]),
        "",
        "",
        "def attach(port, gears=None):",
        "    # With gears, angles and speeds count ARM degrees. An empty port is fine.",
        "    try:",
        "        return Motor(*PORTS[port], gears=gears)",
        "    except OSError:",
        "        return None",
        "",
        "",
        "motors = dict(C=attach(\"C\"), D=attach(\"D\"))",
        "",
    ]
    # Objects for dotted names (bot.left_arm needs a bot), then a function that points
    # every name at the current motors: gears make a new Motor, so it runs again then.
    roots = sorted({n.split(".")[0] for n in names.values() if "." in n})
    if roots:
        lines += ["", "class Names:", "    pass", ""] + ["{} = Names()".format(r) for r in roots] + [""]
    bare = [n for k, n in names.items() if k != "gears" and "." not in n]
    lines += ["", "def name_motors():"]
    if bare:
        lines.append("    global " + ", ".join(bare))
    lines += ["    {} = motors[\"C\"]".format(names["C"]), "    {} = motors[\"D\"]".format(names["D"]), "", ""]
    lines += [
        "def gear(port, gears):",
        "    # Put gears on one motor: close it and make it again.",
        "    if motors[port]:",
        "        motors[port].close()",
        "    motors[port] = attach(port, gears)",
        "    name_motors()",
        "",
        "",
        "def _set_gears(left=None, right=None):",
        "    # Both motors are made again, so a side left out has no gears. Call it before",
        "    # anything moves: a motor can't be made once multitask has started.",
        "    gear(\"C\", right)",
        "    gear(\"D\", left)",
        "",
        "",
        "{} = _set_gears".format(names["gears"]),
        "name_motors()",
    ]
    return "\n".join(lines) + "\n"


def parse_args(argv):
    p = argparse.ArgumentParser(
        prog="runforge",
        description="Drive a Pybricks robot to a mission spot from the keyboard, and get the code to do it again.")
    p.add_argument("command", nargs="?", choices=["run", "init", "starter", "where", "check"], default="run",
                   help="run (default) | init: write robot.toml | starter: print a program header for your "
                        "robot | where: say which robot.toml is used | check: test robot.toml and the hub-code compiler")
    p.add_argument("hub", nargs="?", help="the hub's Bluetooth name (overrides robot.toml)")
    p.add_argument("--config", help="path to robot.toml (default: ./robot.toml, then " +
                   os.path.join(default_dir(), CONFIG_NAME) + ")")
    p.add_argument("--demo", action="store_true", help="bigger steps and faster speeds, for showing off")
    p.add_argument("--replay", action="store_true", help="no robot: drive a pretend one (also RUNFORGE_REPLAY=1)")
    # Old habit from the single-file version: `runforge capy` meant the hub name.
    if len(argv) >= 1 and argv[0] not in ("run", "init", "starter", "where", "check") and not argv[0].startswith("-"):
        argv = ["run"] + list(argv)
    return p.parse_args(argv)


def main_command(args):
    # init / starter / where: small jobs that don't open the full screen. Returns an
    # exit code, or None for "run the app".
    path = find(args.config)
    if args.command == "where":
        print(path, "(exists)" if os.path.exists(path) else "(not made yet: runforge init)")
        return 0
    if args.command == "init":
        target = os.path.abspath(args.config or CONFIG_NAME)
        try:
            write_template(target, **({"hub": args.hub} if args.hub else {}))
        except ConfigError as e:
            print(e)
            return 1
        print("Wrote {}. Open it, set your ports and wheel sizes, then run runforge.".format(target))
        return 0
    if args.command == "check":
        try:
            cfg = load(path)
        except (OSError, ConfigError) as e:
            print("Problem in {}:\n  {}".format(path, e))
            return 1
        # The same compile pybricksdev does before every upload, helpers and all (it runs
        # mpy-cross, then this program again as `-m mpy_tool`: see __main__.py).
        import asyncio
        import subprocess
        import tempfile
        from pybricksdev.compile import compile_multi_file
        with tempfile.TemporaryDirectory() as tmp:
            script = os.path.join(tmp, "setup_check.py")
            with open(script, "w", encoding="utf-8") as f:
                f.write(setup_code(cfg))
            try:
                asyncio.run(compile_multi_file(script, (6, 1)))
            except subprocess.CalledProcessError as e:
                print("The robot setup didn't compile for the hub ({}):\n{}".format(
                    e, (e.stderr or b"").decode(errors="replace")))
                return 1
        print("{} is fine: hub {!r}, and the hub code compiles.".format(path, cfg["hub"]))
        return 0
    if args.command == "starter":
        try:
            cfg = load(path)
        except (OSError, ConfigError) as e:
            print("Can't read {}: {}".format(path, e))
            return 1
        print("# Robot setup for {} from {}: paste at the top of your program.\n".format(cfg["team"], path))
        print(setup_code(cfg, for_runforge=False))
        return 0
    return None


def load_for_run(args):
    # The settings for the app, making robot.toml first if there's none anywhere. Exits
    # with a message a kid can act on when the file has a mistake.
    path = find(args.config)
    if not os.path.exists(path):
        try:
            write_template(path, **({"hub": args.hub} if args.hub else {}))
        except (OSError, ConfigError) as e:
            raise SystemExit("No robot.toml, and couldn't make one at {}: {}".format(path, e))
        raise SystemExit("First run: made {}\nOpen it, set your hub name, ports and wheel sizes, then start RunForge "
                         "again.".format(path))
    try:
        cfg = load(path)
    except (OSError, ConfigError) as e:
        raise SystemExit("Problem in {}:\n  {}".format(path, e))
    if args.hub:
        cfg["hub"] = args.hub
    cfg["path"] = path
    return cfg


if __name__ == "__main__":
    sys.exit(main_command(parse_args(sys.argv[1:])) or 0)
