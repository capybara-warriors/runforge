from runforge import path_math


def test_normalize():
    assert path_math.normalize(270) == -90
    assert path_math.normalize(-190) == 170


def test_a_straight_jog_has_no_bend():
    points = [(0, 0), (100, 0), (200, 0)]
    assert path_math.bend(points, (0, 0), (200, 0)) < 1
