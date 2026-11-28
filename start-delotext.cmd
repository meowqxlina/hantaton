@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  py -3.11 -m venv .venv
  if errorlevel 1 goto setup_failed
)
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q -r requirements-core.txt
if errorlevel 1 goto setup_failed
".venv\Scripts\python.exe" serve_web.py --require-ai
if errorlevel 1 pause
exit /b

:setup_failed
echo Setup failed. Check that Python 3.11 and an internet connection are available.
pause
exit /b 1
