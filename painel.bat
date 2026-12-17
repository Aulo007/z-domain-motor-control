@echo off
rem Painel da bancada (Windows). Duplo clique abre o painel.
rem   painel.bat           abre o painel
rem   painel.bat --upload  grava o firmware e abre o painel
cd /d "%~dp0"
if /i "%~1"=="--upload" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0painel.ps1" -Upload
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0painel.ps1"
)
if errorlevel 1 pause
