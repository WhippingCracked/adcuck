@echo off
setlocal enabledelayedexpansion
REM ===========================================================
REM  AdCuck - find out what is breaking a video
REM
REM  Opens the same video three times, turning off a different
REM  part of AdCuck each time, and writes down what happened.
REM
REM  Whichever try works tells us what is at fault.
REM
REM  Just double-click this file.
REM ===========================================================

cd /d "%~dp0"
title AdCuck - what is wrong

echo.
echo  ============================================
echo   Finding out what is breaking your video
echo  ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo  [X] Node is not installed.
  echo.
  echo      Get it from https://nodejs.org - take the LTS
  echo      button, click through with the defaults, then
  echo      run this file again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\playwright" (
  echo  It needs to download a browser first. This takes a
  echo  few minutes and only happens once.
  echo.
  call npm run setup
  if errorlevel 1 (
    echo.
    echo  [X] The download failed. Check your internet.
    echo.
    pause
    exit /b 1
  )
  echo.
)

echo  Paste the link of a video that is NOT working.
echo  ^(or just press Enter to use the usual one^)
echo.
set "LINK="
set /p "LINK=  Link: "
echo.

echo  A browser will open and close three times.
echo  Leave it alone. This takes about two minutes.
echo.

if defined LINK (
  call node tools/diagnose.mjs "%LINK%"
) else (
  call node tools/diagnose.mjs
)

if errorlevel 1 (
  echo.
  echo  [X] Something went wrong. The message above says what.
  echo.
  pause
  exit /b 1
)

echo.
echo  ============================================
echo   Done
echo  ============================================
echo.
echo  The report is saved here:
echo.
echo      feed\diagnosis.txt
echo.
echo  Send that whole file to Claude.
echo.

if exist "feed\diagnosis.txt" (
  choice /c YN /n /m "  Open it now so you can copy it? [Y/N] "
  if not errorlevel 2 start "" notepad "feed\diagnosis.txt"
)

echo.
pause
