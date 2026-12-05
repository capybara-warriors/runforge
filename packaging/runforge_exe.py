# PyInstaller's entry point for runforge.exe (a plain script: it can't start inside the package).
import sys

# pybricksdev runs a helper as `sys.executable -m pybricksdev._vendored.mpy_tool_v6_3 ...`
# before every upload. In the exe, sys.executable is runforge.exe itself, so act like
# `python -m` for that call instead of starting RunForge (which exited 2: bad arguments).
if len(sys.argv) > 2 and sys.argv[1] == "-m":
    import runpy

    module = sys.argv[2]
    sys.argv = [module] + sys.argv[3:]
    runpy.run_module(module, run_name="__main__", alter_sys=True)
    sys.exit(0)

from runforge.__main__ import main  # noqa: E402

sys.exit(main())
