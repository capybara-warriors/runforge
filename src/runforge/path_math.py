# The path maths for runforge.py: turn a jogged path into code that goes exactly through
# every marked spot, as one straight line where the robot drove one and as a smooth
# arc() where it swerved. Headings are clockwise-positive like turn(); x = forward,
# y = right, in mm, measured from the launch spot.
#
# Every number in the code is a whole mm or degree: the hub reads the arguments of
# straight(), turn() and arc() with pb_obj_get_int(), which truncates a float
# (28.9 becomes 28, -2.55 becomes -2), so a decimal in the code is a lie. Each leg is
# computed from where the previous leg's whole numbers really end, so rounding never
# piles up from one spot to the next.

from math import atan2, cos, degrees, hypot, radians, sin

# A leg whose jog never strayed further than this from the straight line between its two
# spots is driven as that line. Gyro wobble and a nudge or two to stay on course are a
# few mm; a swerve round a mission model is 50 mm or more.
STRAIGHT_MM = 30


def normalize(angle):
    # Shortest way round: -180..180
    while angle > 180:
        angle -= 360
    while angle < -180:
        angle += 360
    return angle


def bend(points, start, end):
    """How far the jog strayed from the straight line through start and end, in mm: the
    biggest distance of any point from that line. Turning in place and then driving
    straight scores ~0, and so does overshooting the spot and backing up to it; a swerve
    round a model scores how wide it went."""
    (ax, ay), (bx, by) = start[:2], end[:2]
    dx, dy = bx - ax, by - ay
    length = hypot(dx, dy)
    if length < 1:  # the spots are on top of each other: how far did it wander?
        return max([hypot(px - ax, py - ay) for px, py in points] or [0.0])
    return max([abs((px - ax) * dy - (py - ay) * dx) / length for px, py in points] or [0.0])


def _aim(pose, spot, reverse):
    # Where the spot is off the leading end of the robot, in degrees (+ = clockwise), and
    # how far away. Backing up, the leading end is the tail.
    x, y, h = pose
    sx, sy = spot[0], spot[1]
    back = 180 if reverse else 0
    return normalize(degrees(atan2(sy - y, sx - x)) - back - h), hypot(sx - x, sy - y)


def straight_leg(pose, spot, reverse=False):
    """Code lines that turn in place to point the leading end at spot and drive straight
    to it, and the pose they really end at. The plain leg for a spot the robot drove to in
    a straight line (it turned first, like the jog did)."""
    x, y, h = pose
    lines = []
    alpha, dist = _aim(pose, spot, reverse)
    if dist < 5:
        return lines, pose  # marked twice in the same spot
    if round(h + alpha) != round(h):
        h = round(h + alpha)
        lines.append("robot.turn({}, absolute=True)".format(h))
    dist = round(dist) * (-1 if reverse else 1)
    lines.append("robot.straight({})".format(dist))
    return lines, (x + dist * cos(radians(h)), y + dist * sin(radians(h)), h)


def _arc_end(x, y, h, radius, angle):
    # Where arc(radius, angle) ends: + radius curves right, angle is degrees driven, and
    # a - angle drives the same circle backwards (the hub: the heading changes by angle
    # when radius and angle have the same sign, by -angle when they don't).
    side = 1 if radius > 0 else -1
    sweep = side * angle
    chord = 2 * abs(radius) * sin(radians(angle / 2))
    mid = radians(h + sweep / 2)  # a chord points halfway between the start and end headings
    return x + chord * cos(mid), y + chord * sin(mid), h + sweep


def arc_leg(pose, spot, reverse=False):
    """Code lines that drive from pose = (x, y, heading) through spot = (x, y, ...) on
    one smooth arc, and the pose they really end at. Start each leg where the last one
    ended and the whole path is one swoop through every spot.

    The leg is the circle that leaves the robot's current heading and passes through
    the spot: if the spot is alpha degrees off the nose, the arc turns 2 x alpha
    (it crosses its chord at the same angle at both ends) with radius
    distance / (2 sin alpha). The sweep is a whole number of degrees and the radius is
    solved from it, so the arc still lands on the spot.

    reverse=True backs up to the spot on the same circle, tail first: alpha is
    measured off the tail, and arc() with a negative angle drives backwards. Without
    it, a spot behind the robot means spinning round to face it, driving forwards, and
    spinning back.
    """
    x, y, h = pose
    lines = []
    alpha, dist = _aim(pose, spot, reverse)
    if dist < 5:
        return lines, pose  # marked twice in the same spot
    if abs(alpha) > 80:
        # An arc this tight loops past a semicircle: point at the spot first.
        h = round(h + alpha)  # turning by alpha points the leading end at it
        lines.append("robot.turn({}, absolute=True)  # sharp corner: {} the next spot first".format(
            h, "back up to" if reverse else "face"))
        alpha, dist = _aim((x, y, h), spot, reverse)  # what rounding left: under half a degree
    sweep = round(2 * abs(alpha))
    if sweep < 2:
        # Nearly straight ahead (or behind): a 1-degree arc on a 400 mm chord would need
        # a 23 m radius, so aim and drive straight instead.
        more, pose = straight_leg((x, y, h), spot, reverse)
        return lines + more, pose
    # The circle's centre is on the spot's side of the robot. Backing up, the tail's
    # right is the robot's left, so the side flips.
    way = -1 if reverse else 1
    radius = round(way * (1 if alpha > 0 else -1) * dist / (2 * sin(radians(sweep / 2))))
    angle = way * sweep
    lines.append("robot.arc(radius={}, angle={})".format(radius, angle))
    # The next leg starts from where the ROUNDED numbers really end, so rounding
    # never piles up from one spot to the next.
    return lines, _arc_end(x, y, h, radius, angle)


def face(pose, heading):
    """Turn to heading (a whole degree) where a leg arrived, unless it's already there,
    and the pose after the turn."""
    x, y, h = pose
    final = round(h + normalize(heading - h))
    if final == round(h):
        return [], pose
    note = "  # big turn here: maybe mark a spot before it" if abs(final - h) > 45 else ""
    return ["robot.turn({}, absolute=True){}".format(final, note)], (x, y, final)
