@echo off
setlocal
for %%I in (node.exe) do set "INBOX_NODE=%%~$PATH:I"
if not defined INBOX_NODE (
  echo Install Node.js 24 or later, then reopen this file.
  pause
  exit /b 1
)
if /i not "%~dp0"=="%USERPROFILE%\.agent-inbox\" (
  echo Extract the helper files to the .agent-inbox folder in your user profile first.
  pause
  exit /b 1
)
if exist "%~dp0codex.pair" if exist "%~dp0claude.pair" (
  echo Both agents already have local pairing files. Check Agent Inbox settings before replacing them.
  pause
  exit /b 0
)
"%INBOX_NODE%" "%~dp0agent-inbox.cjs" pair both
if errorlevel 1 pause
