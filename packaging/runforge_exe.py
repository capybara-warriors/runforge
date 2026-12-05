# PyInstaller's entry point for runforge.exe (a plain script: it can't start inside the package).
import sys

from runforge.__main__ import main

sys.exit(main())
