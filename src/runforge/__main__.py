# `runforge`, `python -m runforge` and runforge.exe all start here.

import os
import sys


def double_clicked():
    # A runforge.exe opened from Explorer gets a console window of its own, which
    # closes the moment the program ends: the attempts' code and any error would flash
    # past unread. Its console holds only this program (PyInstaller's launcher and the
    # app: 2 processes); started from a terminal, the shell is there too.
    if os.name != "nt" or not getattr(sys, "frozen", False):
        return False
    import ctypes
    return ctypes.windll.kernel32.GetConsoleProcessList((ctypes.c_uint * 4)(), 4) <= 2


def main():
    code = 0
    try:
        from runforge import app  # reads robot.toml (or runs init / starter / where) as it loads
        app.run()
    except SystemExit as e:
        if isinstance(e.code, str):
            print(e.code)
            code = 1
        else:
            code = e.code or 0
    except KeyboardInterrupt:
        code = 130
    if double_clicked():
        input("\nPress Enter to close this window.")
    return code


if __name__ == "__main__":
    sys.exit(main())
