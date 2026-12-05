# One keypress at a time, on Windows, macOS and Linux. The app gets the same names
# everywhere: "UP" "DOWN" "LEFT" "RIGHT" "BACKTAB", "QUIT" for Ctrl+C, and otherwise the
# character itself ("\r" Enter, "\x7f" or "\x08" Backspace, "\x1b" Esc, "\t" Tab).

import asyncio
import contextlib
import os
import signal
import sys
import threading

if os.name == "nt":
    import msvcrt
else:
    import termios
    import tty

# Arrow keys arrive as escape codes on macOS and Linux...
ARROWS = {"\x1b[A": "UP", "\x1b[B": "DOWN", "\x1b[C": "RIGHT", "\x1b[D": "LEFT", "\x1b[Z": "BACKTAB",
          "\x1bOA": "UP", "\x1bOB": "DOWN", "\x1bOC": "RIGHT", "\x1bOD": "LEFT"}
# ...and on Windows as a prefix ("\xe0" or "\x00") then a scan code.
WIN_SCANS = {"H": "UP", "P": "DOWN", "M": "RIGHT", "K": "LEFT", "\x0f": "BACKTAB"}


def split(text):
    # A chunk read from the terminal can hold several keys: cut it into names.
    out = []
    while text:
        if text[:3] in ARROWS:
            out.append(ARROWS[text[:3]])
            text = text[3:]
        else:
            out.append("QUIT" if text[0] == "\x03" else text[0])
            text = text[1:]
    return out


@contextlib.contextmanager
def raw_keys():
    """Read keys one at a time (no Enter needed, nothing echoed) until the block ends."""
    if os.name == "nt":
        yield  # msvcrt reads the console one key at a time already
        return
    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    try:
        tty.setcbreak(fd)
        yield
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, saved)


def start(queue):
    """Feed key names into an asyncio.Queue from the running loop. Ctrl+C becomes QUIT."""
    loop = asyncio.get_running_loop()
    if os.name == "nt":
        # The Windows event loop can't watch the console, so a thread waits for keys.
        def reader():
            while True:
                ch = msvcrt.getwch()
                if ch in ("\x00", "\xe0"):
                    key = WIN_SCANS.get(msvcrt.getwch())
                    if not key:
                        continue  # F1-F12, Home, End...: not used
                elif ch == "\x03":
                    key = "QUIT"
                else:
                    key = ch
                loop.call_soon_threadsafe(queue.put_nowait, key)

        threading.Thread(target=reader, daemon=True, name="keys").start()
        # Ctrl+C usually arrives as a signal, not a key: quit cleanly either way (stop the
        # robot, disconnect) rather than dying mid-drive.
        signal.signal(signal.SIGINT, lambda *_: loop.call_soon_threadsafe(queue.put_nowait, "QUIT"))
        return
    fd = sys.stdin.fileno()

    def readable():
        for key in split(os.read(fd, 64).decode("utf-8", "replace")):
            queue.put_nowait(key)

    loop.add_reader(fd, readable)
    loop.add_signal_handler(signal.SIGINT, lambda: queue.put_nowait("QUIT"))
