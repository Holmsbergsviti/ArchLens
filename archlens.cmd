@echo off
rem ArchLens helper: archlens start ^| stop ^| restart ^| status ^| logs ^| autostart ^| no-autostart ^| <folder...>
rem Forwards everything to archlens.ps1 and keeps its exit code (status exits with 1 when the server is down).
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0archlens.ps1" %*
exit /b %ERRORLEVEL%
