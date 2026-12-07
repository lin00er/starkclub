@echo off
if not exist "%~dp0.venv\Scripts\python.exe" (
  echo Python environment missing. Follow README first.
  pause
  exit /b 1
)
"%~dp0.venv\Scripts\python.exe" "%~dp0start.py" %*
if errorlevel 1 (
  pause
  exit /b 1
)
