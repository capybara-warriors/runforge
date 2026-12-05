# Build a one-file runforge executable for the computer this runs on (PyInstaller can't
# cross-compile: the Windows .exe is built on Windows, by .github/workflows/release.yml).
#   uv run python packaging/build_exe.py   ->  dist/runforge(.exe)
import os

import PyInstaller.__main__

HERE = os.path.dirname(os.path.abspath(__file__))

PyInstaller.__main__.run([
    os.path.join(HERE, "runforge_exe.py"),
    "--name", "runforge",
    "--onefile",
    "--console",  # a keyboard app: it lives in a terminal window
    "--noconfirm",
    "--clean",
    # Loaded by name at run time, so PyInstaller's import scan can't see them:
    "--collect-all", "mpy_cross_v6",  # the MicroPython compiler binary that pybricksdev runs
    "--collect-submodules", "bleak",  # the Bluetooth backend for this OS
    "--collect-submodules", "winrt",  # Windows Bluetooth (no-op elsewhere)
    "--collect-submodules", "rich",   # rich's unicode width tables
    "--collect-submodules", "pybricksdev",
    "--collect-submodules", "runforge",
])
