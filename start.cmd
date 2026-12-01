@echo off
rem Personal assistant daemon. Keep ASCII only in this file: cmd.exe codepage.
cd /d "%~dp0"
if not exist ".local\logs" mkdir ".local\logs"
node src\feishu\bot.mjs >> ".local\logs\console.log" 2>&1
