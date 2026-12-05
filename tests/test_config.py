import tomllib

import pytest

from runforge import config, keys

CAPY = """
team = "Capybara Warriors"
hub = "capy"
[drive]
left_port = "F"
left_direction = "counterclockwise"
right_port = "B"
right_direction = "clockwise"
wheel_diameter = 55.3
axle_track = 128.3
[attachments]
left_port = "D"
left_direction = "clockwise"
right_port = "C"
right_direction = "counterclockwise"
[code]
left_motor = "bot.front_left_attach"
right_motor = "bot.front_right_attach"
set_gears = "bot.set_attach_gears"
"""


def template(**values):
    return tomllib.loads(config.TEMPLATE.format(**{**config.DEFAULTS, **values}))


def test_template_parses_with_defaults():
    cfg = config.parse(template())
    assert cfg["drive_left"] == ("A", "COUNTERCLOCKWISE")
    assert cfg["names"] == {"C": "right_arm", "D": "left_arm", "gears": "set_gears"}


@pytest.mark.parametrize("for_runforge", [True, False])
@pytest.mark.parametrize("data", [template(), tomllib.loads(CAPY)])
def test_setup_code_is_valid_python(data, for_runforge):
    # MicroPython on the hub is stricter than this, but a syntax slip shows up here.
    compile(config.setup_code(config.parse(data), for_runforge), "setup", "exec")


def test_dotted_names_get_an_object_and_bare_names_are_global():
    capy = config.setup_code(config.parse(tomllib.loads(CAPY)))
    assert "bot = Names()" in capy and "bot.set_attach_gears = _set_gears" in capy
    plain = config.setup_code(config.parse(template()))
    assert "global right_arm, left_arm" in plain and "set_gears = _set_gears" in plain


@pytest.mark.parametrize("change, message", [
    ({"left_port": "G"}, "port letter"),
    ({"right_direction": "sideways"}, "clockwise"),
    ({"wheel_diameter": 0}, "size in mm"),
    ({"a_left_port": "A"}, "share a port"),
    ({"left_motor": "robot"}, "Python name"),
    ({"left_motor": "x", "right_motor": "x"}, "three different names"),
    ({"hub": ""}, "Bluetooth name"),
])
def test_mistakes_say_what_to_fix(change, message):
    with pytest.raises(config.ConfigError, match=message):
        config.parse(template(**change))


def test_init_refuses_to_overwrite(tmp_path):
    path = tmp_path / "robot.toml"
    config.write_template(str(path), hub="capy")
    assert config.load(str(path))["hub"] == "capy"
    with pytest.raises(config.ConfigError, match="already exists"):
        config.write_template(str(path))


def test_bare_hub_name_still_works():
    args = config.parse_args(["capy", "--demo"])
    assert (args.command, args.hub, args.demo) == ("run", "capy", True)


def test_key_names():
    assert keys.split("\x1b[Aab\x1b[Z\x03") == ["UP", "a", "b", "BACKTAB", "QUIT"]
