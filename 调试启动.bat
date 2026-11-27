@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Sneak Peek - 调试启动（会显示日志，关掉本窗口即退出）
echo.
"node_modules\electron\dist\electron.exe" .
echo.
echo 程序已退出，退出码 %errorlevel%
pause
