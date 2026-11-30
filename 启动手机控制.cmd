@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if not defined DSH_MOBILE_NODE_EXE set "DSH_MOBILE_NODE_EXE=node"
title DSH Mobile Control
"%DSH_MOBILE_NODE_EXE%" "%~dp0server.mjs" --show-code
pause

