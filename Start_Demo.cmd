@echo off
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
    python web_demo.py --demo --browser
) else (
    py -3 web_demo.py --demo --browser
)
if errorlevel 1 pause
