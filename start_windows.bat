@echo off
cd /d "%~dp0server"
if not exist "package.json" (
  echo ERROR: server\package.json not found.
  pause
  exit /b 1
)
if not exist "node_modules" call npm install
if errorlevel 1 pause & exit /b 1
call npm start
pause
