@echo off
cd /d "%~dp0"
if defined PANTRY_PYTHON (
    "%PANTRY_PYTHON%" run_app.py --browser
    goto done
)
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" run_app.py --browser
    goto done
)
where py >nul 2>nul
if not errorlevel 1 (
    py -3.12 -c "import sys" >nul 2>nul
    if not errorlevel 1 (
        py -3.12 run_app.py --browser
        goto done
    )
)
if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe" (
    "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe" run_app.py --browser
    goto done
)
echo Python 3.12 is required. Install the project requirements in .venv, then try again.
pause
exit /b 1
:done
if errorlevel 1 pause
