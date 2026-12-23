@echo off
setlocal
cd /d "%~dp0"

set PORT=8080
set URL=http://localhost:%PORT%/

rem Preferred: Python with no console window. tools\serve.py opens the
rem browser and stops by itself once every tab of the app is closed.
where pyw >nul 2>&1
if %ERRORLEVEL%==0 (
  start "" pyw "tools\serve.py" %PORT%
  goto :eof
)

where pythonw >nul 2>&1
if %ERRORLEVEL%==0 (
  start "" pythonw "tools\serve.py" %PORT%
  goto :eof
)

rem Python without the windowless launcher: same server, minimized window.
where py >nul 2>&1
if %ERRORLEVEL%==0 (
  start "Adonis Engine server" /min py "tools\serve.py" %PORT%
  goto :eof
)

where python >nul 2>&1
if %ERRORLEVEL%==0 (
  start "Adonis Engine server" /min python "tools\serve.py" %PORT%
  goto :eof
)

rem Node only: plain static server in a minimized window. It cannot tell
rem when the browser closes, so close that window to stop it.
where npx >nul 2>&1
if %ERRORLEVEL%==0 (
  start "" "%URL%"
  start "Adonis Engine server (close to stop)" /min cmd /c npx --yes serve -p %PORT%
  goto :eof
)

echo Could not find Python or Node.js.
echo Install Python 3 from https://www.python.org/downloads/
echo (check "Add python.exe to PATH") then run this again.
pause
