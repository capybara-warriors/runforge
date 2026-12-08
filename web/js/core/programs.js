// The MicroPython programs the app sends to the hub, and the code a team copies out.
// Every one of them is compiled by the tests, so a typo here fails a test instead of a
// robot.
//
// Hub programs (each starts with a marker comment, so the pretend hub knows which it got):
//   # runforge:debug  drives the robot one command at a time: a code line or an arrow key
//   # runforge:setup  the first-run setup: find the motors, wiggle them, calibrate
// Copy outputs:
//   movesText()       just the moves, for pasting into a team's own program
//   completeProgram() one file that runs as pasted into Pybricks Code
//   starterKit()      bot.py + main.py + run_A.py: a hub-button menu of runs

import { INTERNAL_NAMES } from "./codegen.js";
import { songLines, tones } from "./songs.js";

// The arrow keys drive at one calm speed, fast enough not to be boring and slow enough
// to stop where you want. Code lines drive at mission speed, the way a real run does.
export const JOG_SPEED = Object.freeze({ mm: 150, deg: 90 });
// How close the arrow keys' moves must land before the hub says they are done: much
// tighter than the drive base's own "done" (about 13 mm and 13 degrees on SPIKE
// motors; see "Arrow-key moves land where they were asked" in web/DESIGN.md). The app
// writes the number that was asked for when the robot landed within this of it.
export const NUDGE_TOLERANCE = Object.freeze({ mm: 2, deg: 1, mmPerS: 10, degPerS: 10 });
// The longest an arrow-key move waits to land inside that tolerance, in ms. A robot
// pushing against something never gets there: then the hub reports where it is.
export const NUDGE_WAIT_MS = 3000;
export const RUN_SETTINGS =
  "robot.settings(straight_speed=350, straight_acceleration=700, turn_rate=350, turn_acceleration=700)";

// The names the starter kit's run files use: everything hangs off `bot`.
export const STARTER_NAMES = Object.freeze({ robot: "robot", C: "bot.right_arm", D: "bot.left_arm", gears: "bot.set_gears" });

const dir = (direction) => (direction === "counterclockwise" ? "COUNTERCLOCKWISE" : "CLOCKWISE");

// Python's "{:g}": 56.0 -> 56, 55.3 -> 55.3 (six significant digits at most).
const num = (x) => String(Number(Number(x).toPrecision(6)));

const motorArgs = (m) => `Port.${m.port}, Direction.${dir(m.direction)}`;

// A note can't break the program: one line, whatever was typed.
const oneLine = (text) => String(text).replace(/[\r\n]+/g, " ");

// The red-then-green gyro wait every program that drives starts with. robot.reset() at
// the green light makes heading 0 the way the robot faces RIGHT NOW, on the launch spot:
// every turn(..., absolute=True) is measured from there.
const GYRO_WAIT = `print("CALIBRATING")
while not hub.imu.ready():
    hub.light.on(Color.RED)
    wait(10)
wait(200)  # hands off, then heading 0 = the way the robot faces right now
robot.reset()
hub.light.on(Color.GREEN)
print("BAT", hub.battery.voltage())  # the app shows it as a battery meter
`;

// ---------------------------------------------------------------- the robot, for hub programs

// The Pybricks lines that build the robot, with RunForge's own names (robot, right_arm,
// left_arm, set_gears) whatever the team calls them: the code on screen is renamed, the
// code on the hub never is. Port of setup_code(cfg, for_runforge=True) from config.py
// plus the jog helpers, made to cope with a robot that has one attachment motor or none.
export function setupCode(config) {
  const { drive, attachments } = config;
  const arm = (m) => (m ? `(${motorArgs(m)})` : "None");
  return `from pybricks.hubs import PrimeHub
from pybricks.parameters import Color, Direction, Port
from pybricks.pupdevices import Motor
from pybricks.robotics import DriveBase
from pybricks.tools import wait, read_input_byte

hub = PrimeHub()
robot = DriveBase(Motor(${motorArgs(drive.left)}), Motor(${motorArgs(drive.right)}), ${num(drive.wheelDiameter)}, ${num(drive.axleTrack)})
robot.use_gyro(True)

# The right (C) and left (D) attachment motors: which port, which way is "up".
# None = this robot has no motor on that side.
PORTS = dict(C=${arm(attachments.right)}, D=${arm(attachments.left)})


def attach(port, gears=None):
    # With gears, angles and speeds count ARM degrees. A side with no motor, or an
    # empty port, gives None instead of stopping the program.
    if PORTS[port] is None:
        return None
    try:
        return Motor(*PORTS[port], gears=gears)
    except OSError:
        return None


motors = dict(C=attach("C"), D=attach("D"))


def name_motors():
    # The code calls the motors right_arm and left_arm: point those names at the
    # current motors (gears make a new Motor, so this runs again then).
    global right_arm, left_arm
    right_arm = motors["C"]
    left_arm = motors["D"]


def gear(port, gears):
    # Put gears on one motor: close it and make it again.
    if motors[port]:
        motors[port].close()
    motors[port] = attach(port, gears)
    name_motors()


def _set_gears(left=None, right=None):
    # Both motors are made again, so a side left out has no gears.
    gear("C", right)
    gear("D", left)


set_gears = _set_gears
name_motors()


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
    # The app sends one command per line: hand them out as lists of words.
    line = ""
    while True:
        b = read_input_byte()
        if b is None:
            idle()
        elif b != 10:
            line += chr(b)
        else:
            cmd, line = line.split(), ""
            if cmd:
                yield cmd
`;
}

// ---------------------------------------------------------------- the debugger

// The one program that drives the robot. The app reads each code line (lines.js) and
// sends it as a command when it is that line's turn; an arrow key is a command too. The
// hub does it and answers AT (distance, heading, the two attachment motors' angles).
// The hub never holds the code, so stepping, a breakpoint, a changed number and driving
// in the middle of a run are all just "the next command". robot.reset() runs once, at
// the green light, and this program keeps running through every pause, so
// turn(..., absolute=True) counts from the launch heading all the way through.
//   F 200 = robot.straight(200)      T 90 = robot.turn(90)     H 90 = robot.turn(90, absolute=True)
//   R 150 45 = robot.arc(radius=150, angle=45)                 A C 200 -90 = right_arm.run_angle(200, -90)
//   GG 12,36 - = set_gears(left=[12, 36])  (left, then right)  W 500 = wait(500)
//   S 350 350 = speeds (run speed for code lines, a calmer one for the arrow keys)
//   S 150 90 1 = the arrow keys' speed with their tight landing (NUDGE_TOLERANCE): the
//                hub waits until the robot has settled before it answers
//   X = let go of the wheels     G C 12,36 = gears on one motor     Q = quit
//   N = start the song (just for fun). song = { notes, tempo } or null; it is built
//   into the program, so N is one short command. While it plays, a drive move is
//   started without waiting and the notes are played until robot.done(): the same
//   move, with the same hold at the end (Pybricks' own wait is that same loop). With
//   no song playing, every move is the plain blocking call.
// A command that fails prints ERR and the reason, then AT as usual, so one bad line
// doesn't end the program.
export const RUN_SPEED = Object.freeze({ mm: 350, deg: 350 }); // the same numbers as RUN_SETTINGS

export function debugProgram(config, song = null) {
  const notes = song ? tones(song.notes, song.tempo).map((t) => `(${t.join(", ")})`).join(", ") : "";
  return `# runforge:debug
${setupCode(config)}

from pybricks.tools import StopWatch

SONG = [${notes}]  # (hz, ms sounding, ms silent) for each note; hz 0 = a rest
song = []  # the notes still to play


def idle():
    # Nothing to do for a moment: play the next note of the song, if one is playing.
    if song:
        hz, on, off = song.pop(0)
        if hz:
            hub.speaker.beep(hz, on)
        else:
            wait(on)
        wait(off)
    else:
        wait(5)


# The drive base calls a move done while it is still up to about 13 mm or 13 degrees
# from where it was asked to go (then=HOLD pulls it the rest of the way). For the code
# lines of a run that is right: it is what the copied code does. The arrow keys ask for
# a tight landing instead (S ... 1), so the hub reports where the robot really stopped.
DONE = (robot.distance_control.target_tolerances(), robot.heading_control.target_tolerances())
precise = False


def settle(ms):
    # Until the drive base is done, or (ms not None) at most ms.
    clock = StopWatch()
    while not robot.done() and (ms is None or clock.time() < ms):
        idle()


def drive(start):
    # start(wait) begins a drive move. While the song plays, don't wait inside it:
    # keep the notes coming until the move is done. An arrow-key move waits for its
    # tight landing, but never for ever (a robot pushing on a wall never gets there).
    if song or precise:
        start(False)
        settle(${NUDGE_WAIT_MS} if precise else None)
    else:
        start(True)


def landing(tight):
    # The tolerances the drive base calls a move done within: tight for the arrow keys.
    global precise
    precise = tight
    if tight:
        robot.distance_control.target_tolerances(speed=${NUDGE_TOLERANCE.mmPerS}, position=${NUDGE_TOLERANCE.mm})
        robot.heading_control.target_tolerances(speed=${NUDGE_TOLERANCE.degPerS}, position=${NUDGE_TOLERANCE.deg})
        settle(1000)  # the line before may still be pulling in: let it land first
    else:
        robot.distance_control.target_tolerances(*DONE[0])
        robot.heading_control.target_tolerances(*DONE[1])


${GYRO_WAIT}speed(${RUN_SPEED.mm}, ${RUN_SPEED.deg})


def gears_from(text):
    # 12,28/12,20 = [[12, 28], [12, 20]], 12,36 = [12, 36], - = no gears
    if text == "-":
        return None
    trains = [[int(n) for n in train.split(",")] for train in text.split("/")]
    return trains if len(trains) > 1 else trains[0]


def do(cmd):
    if cmd[0] == "F":
        drive(lambda w: robot.straight(float(cmd[1]), wait=w))
    elif cmd[0] == "T":
        drive(lambda w: robot.turn(float(cmd[1]), wait=w))
    elif cmd[0] == "H":
        drive(lambda w: robot.turn(int(cmd[1]), absolute=True, wait=w))
    elif cmd[0] == "R":
        drive(lambda w: robot.arc(radius=int(cmd[1]), angle=int(cmd[2]), wait=w))
    elif cmd[0] == "N":
        song[:] = SONG
    elif cmd[0] == "A":
        spin(cmd[1], int(cmd[2]), float(cmd[3]))
    elif cmd[0] == "GG":
        _set_gears(gears_from(cmd[1]), gears_from(cmd[2]))
    elif cmd[0] == "G":
        gear(cmd[1], gears_from(cmd[2]))
    elif cmd[0] == "W":
        wait(int(cmd[1]))
    elif cmd[0] == "S":
        speed(int(cmd[1]), int(cmd[2]))
        landing(len(cmd) > 3 and cmd[3] == "1")
    elif cmd[0] == "X":
        robot.stop()  # coast, so the wheels don't fight you when you pick it up


print("DEBUG READY")
for cmd in commands():
    if cmd[0] == "Q":
        break
    try:
        do(cmd)
    except Exception as e:
        print("ERR", e)
    print("AT", robot.distance(), robot.angle(), turned("C"), turned("D"))
    print("BAT", hub.battery.voltage())
robot.stop()
print("DONE")
`;
}

// ---------------------------------------------------------------- the first-run setup

// Used before the app knows anything about the robot. It finds which ports have a
// motor, turns one when asked (so the team can say which wheel or arm moved), and
// builds a drive base to check directions and calibrate the wheel and axle sizes.
//                                          hub -> app
//                                          PORTS ABDF     the ports with a motor
//                                          SETUP READY
//   W A 180       turn port A's motor      OK  (ERR text if it couldn't)
//   D A ccw B cw 56 112   drive base       OK  (ERR text if it couldn't)
//   F 500         drive straight           AT distance angle
//   T 1440        turn                     AT distance angle
//   Q                                      DONE
export function setupProbeProgram() {
  return `# runforge:setup
from pybricks.hubs import PrimeHub
from pybricks.parameters import Direction, Port
from pybricks.pupdevices import Motor
from pybricks.robotics import DriveBase
from pybricks.tools import wait, read_input_byte

hub = PrimeHub()
LETTERS = "ABCDEF"
DIRECTIONS = dict(cw=Direction.CLOCKWISE, ccw=Direction.COUNTERCLOCKWISE)
motors = {}  # port letter -> Motor, for every port with a motor plugged in
robot = None


def port_of(letter):
    # Port.E and Port.F only exist on hubs that have them.
    return getattr(Port, letter, None)


for letter in LETTERS:
    if port_of(letter) is not None:
        try:
            motors[letter] = Motor(port_of(letter))
        except Exception:
            pass  # nothing plugged in there, or a sensor


def commands():
    # The app sends one command per line: hand them out as lists of words.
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


def wiggle(letter, deg):
    # One clockwise turn, so the team can see what moved and which way.
    if letter not in motors:
        print("ERR no motor on port", letter)
        return
    motors[letter].run_angle(300, deg)
    print("OK")


def build(left, left_dir, right, right_dir, wheel, axle):
    # The drive motors are made again with the directions the team found, then the
    # drive base. The gyro stays OFF: calibrating the axle track means seeing how far
    # the wheels alone turn the robot, and the gyro would correct that away.
    global robot
    robot = None
    for letter in (left, right):
        if letter in motors:
            motors[letter].close()
            del motors[letter]
    motors[left] = Motor(port_of(left), DIRECTIONS[left_dir])
    motors[right] = Motor(port_of(right), DIRECTIONS[right_dir])
    robot = DriveBase(motors[left], motors[right], wheel, axle)
    robot.use_gyro(False)
    robot.settings(straight_speed=${JOG_SPEED.mm}, straight_acceleration=${2 * JOG_SPEED.mm}, turn_rate=${JOG_SPEED.deg}, turn_acceleration=${2 * JOG_SPEED.deg})


print("PORTS", "".join(letter for letter in LETTERS if letter in motors))
print("SETUP READY")
for cmd in commands():
    try:
        if cmd[0] == "W":
            wiggle(cmd[1], int(cmd[2]))
        elif cmd[0] == "D":
            build(cmd[1], cmd[2], cmd[3], cmd[4], float(cmd[5]), float(cmd[6]))
            print("OK")
        elif cmd[0] in ("F", "T"):
            if robot is None:
                print("ERR no drive base yet")
                continue
            robot.reset()
            if cmd[0] == "F":
                robot.straight(int(cmd[1]))
            else:
                robot.turn(int(cmd[1]))
            robot.stop()
            print("AT", robot.distance(), robot.angle())
        elif cmd[0] == "Q":
            break
    except Exception as e:
        print("ERR", e)
print("DONE")
`;
}

// ---------------------------------------------------------------- copy outputs

// Just the moves, for pasting into a program that already sets the robot up. lines are
// rendered with the setup's own names.
// song = { name, notes, tempo } to put the song in front of the moves, or null.
export function movesText(lines, song = null) {
  const all = [...(song ? [...songLines(song, "hub"), ""] : []), ...lines];
  return all.length ? all.join("\n") + "\n" : "";
}

// Which attachment motors a program needs: the configured ones, plus any the moves use
// that the setup doesn't have (those get a spare port and a comment saying to fix it).
function armsFor(config, lines, names) {
  const taken = new Set([config.drive.left.port, config.drive.right.port]);
  for (const side of ["left", "right"]) if (config.attachments[side]) taken.add(config.attachments[side].port);
  const arms = [];
  for (const [side, key, usual] of [["right", "C", "C"], ["left", "D", "D"]]) {
    const configured = config.attachments[side];
    const used = lines.some((line) => line.startsWith(names[key] + "."));
    if (configured) {
      arms.push({ side, key, motor: configured, missing: false });
    } else if (used) {
      const port = [usual, ..."ABCDEF"].find((p) => !taken.has(p)) || usual;
      taken.add(port);
      arms.push({ side, key, motor: { port, direction: "clockwise" }, missing: true });
    }
  }
  return arms;
}

const missingNote = (side, port, indent = "") =>
  `${indent}# The moves use the ${side} attachment motor, but the setup doesn't have one.\n` +
  `${indent}# Change Port.${port} to the port it is plugged into (and CLOCKWISE if it turns the wrong way).\n`;

// One file that runs as pasted into Pybricks Code: the robot from the setup, the gyro
// wait, the moves, then letting go of the motors. lines are rendered with INTERNAL_NAMES.
export function completeProgram(config, lines, song = null) {
  const names = INTERNAL_NAMES;
  const arms = armsFor(config, lines, names);
  const { drive } = config;
  const usesGears = lines.some((line) => line.startsWith(names.gears + "("));
  let out = `# Made with RunForge. Paste it into a new program in Pybricks Code and press Run.
from pybricks.hubs import PrimeHub
from pybricks.parameters import Color, Direction, Port
from pybricks.pupdevices import Motor
from pybricks.robotics import DriveBase
from pybricks.tools import wait

hub = PrimeHub()

# The wheels: which port each motor is on, which way it turns to drive forward,
# then the wheel diameter and the distance between the wheels, in mm.
left_wheel = Motor(${motorArgs(drive.left)})
right_wheel = Motor(${motorArgs(drive.right)})
robot = DriveBase(left_wheel, right_wheel, ${num(drive.wheelDiameter)}, ${num(drive.axleTrack)})
robot.use_gyro(True)  # the gyro keeps turns and straight lines true
${RUN_SETTINGS}
`;
  if (arms.length) {
    out += "\n# The attachment motors.\n";
    for (const a of arms) {
      if (a.missing) out += missingNote(a.side, a.motor.port);
      out += `${names[a.key]} = Motor(${motorArgs(a.motor)})\n`;
    }
  }
  if (usesGears) {
    const globals = arms.map((a) => names[a.key]);
    out += `

def ${names.gears}(left=None, right=None):
    # Gears change what one motor degree means: the motors are made again with the
    # gears on, and after that run_angle() counts degrees at the ARM. A side left out
    # has no gears.
`;
    if (globals.length) out += `    global ${globals.join(", ")}\n`;
    for (const a of arms) {
      out += `    ${names[a.key]}.close()\n`;
      out += `    ${names[a.key]} = Motor(${motorArgs(a.motor)}, gears=${a.side})\n`;
    }
    if (!globals.length) out += "    pass  # this robot has no attachment motors\n";
    out += "\n";
  }
  out += `
# Wait for the gyro: the light is red while it gets ready. Keep the robot still.
while not hub.imu.ready():
    hub.light.on(Color.RED)
    wait(10)
wait(200)
robot.reset()  # heading 0 = the way the robot faces now, on the launch spot
hub.light.on(Color.GREEN)

`;
  if (song) out += songLines(song, "hub").join("\n") + "\n\n";
  out += lines.map(oneLine).join("\n") + (lines.length ? "\n" : "");
  out += "\n# Done: let go of the motors.\nrobot.stop()\n";
  for (const a of arms) out += `${names[a.key]}.stop()\n`;
  return out;
}

// A small multi-file program: bot.py holds the hardware, main.py is a menu on the hub's
// buttons, run_A.py is one run. lines are rendered with STARTER_NAMES.
export function starterKit(config, lines, song = null) {
  const arms = armsFor(config, lines, STARTER_NAMES);
  const { drive } = config;
  const armConst = (side) => (side === "left" ? "LEFT_ARM" : "RIGHT_ARM");
  const attr = (side) => (side === "left" ? "left_arm" : "right_arm");
  let consts = "";
  for (const side of ["left", "right"]) {
    const a = arms.find((x) => x.side === side);
    if (a && a.missing) consts += missingNote(side, a.motor.port);
    consts += `${armConst(side)} = ${a ? `(${motorArgs(a.motor)})` : "None  # no motor on this side"}\n`;
  }
  const bot = `# bot.py: the robot's hardware in one place. Every run file gets it as \`bot\`.
from pybricks.hubs import PrimeHub
from pybricks.parameters import Color, Direction, Port
from pybricks.pupdevices import Motor
from pybricks.robotics import DriveBase
from pybricks.tools import wait

# The wheels: port and the way each motor turns to drive forward.
LEFT_WHEEL = (${motorArgs(drive.left)})
RIGHT_WHEEL = (${motorArgs(drive.right)})
WHEEL_DIAMETER = ${num(drive.wheelDiameter)}  # mm
AXLE_TRACK = ${num(drive.axleTrack)}  # mm, wheel center to wheel center

# The attachment motors: port and the way that moves the arm "up".
${consts}

def make_arm(where, gears=None):
    # None when this robot has no motor on that side.
    return Motor(*where, gears=gears) if where else None


class Bot:
    def __init__(self):
        self.hub = PrimeHub()
        self.robot = DriveBase(Motor(*LEFT_WHEEL), Motor(*RIGHT_WHEEL), WHEEL_DIAMETER, AXLE_TRACK)
        self.robot.use_gyro(True)
        self.left_arm = make_arm(LEFT_ARM)
        self.right_arm = make_arm(RIGHT_ARM)
        self.reset_speed()

    def reset_speed(self):
        # Mission speed. A run that slows down for something careful calls this after.
        ${RUN_SETTINGS.replace("robot.", "self.robot.")}

    def wait_until_ready(self):
        # The light is red while the gyro gets ready: keep the robot still.
        while not self.hub.imu.ready():
            self.hub.light.on(Color.RED)
            wait(10)
        self.hub.light.on(Color.GREEN)

    def start_run(self):
        # Hands off, then heading 0 = the way the robot faces right now, on the launch
        # spot: every turn(..., absolute=True) in the run counts from here.
        wait(300)
        self.robot.reset()
        self.reset_speed()

    def end_run(self):
        # Let go of every motor, so the robot can be picked up.
        self.robot.stop()
        for arm in (self.left_arm, self.right_arm):
            if arm:
                arm.stop()

    def set_gears(self, left=None, right=None):
        # Gears change what one motor degree means: the motors are made again with the
        # gears on, and after that run_angle() counts degrees at the ARM. A side left
        # out has no gears.
        if self.left_arm:
            self.left_arm.close()
            self.left_arm = make_arm(LEFT_ARM, left)
        if self.right_arm:
            self.right_arm.close()
            self.right_arm = make_arm(RIGHT_ARM, right)
`;
  const main = `# main.py: pick a run with the hub's left and right buttons, start it with the middle one.
# After a run the menu comes back on the next letter, ready for the next mission.
#
# To add a run: copy run_A.py to run_B.py, rename its function to run_B, put the
# moves in, then add "from run_B import run_B" below and "B": run_B to RUNS.
from pybricks.tools import hub_menu

from bot import Bot
from run_A import run_A

RUNS = {"A": run_A}

bot = Bot()
bot.wait_until_ready()

letters = sorted(RUNS)
if len(letters) == 1:
    letters = letters * 2  # the menu needs at least two choices
next_up = 0
while True:
    choice = hub_menu(*(letters[next_up:] + letters[:next_up]))
    bot.start_run()
    RUNS[choice](bot)
    bot.end_run()
    next_up = (letters.index(choice) + 1) % len(letters)
`;
  const tune = song ? [...songLines(song, "bot.hub"), ""] : [];
  const body = lines.length || song ? [...tune, ...lines.map(oneLine)].map((line) => (line ? "    " + line : "")).join("\n") : "    pass  # the moves go here";
  const usesWait = lines.some((line) => /^wait\(/.test(line.trim()));
  const run = `# run_A.py: one run, made with RunForge. main.py calls run_A(bot) when you pick A.
# bot.robot drives, bot.left_arm and bot.right_arm are the attachment motors.
${usesWait ? "from pybricks.tools import wait\n" : ""}

def run_A(bot):
    robot = bot.robot
${body}
`;
  return { "bot.py": bot, "main.py": main, "run_A.py": run };
}
