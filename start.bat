@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo 正在启动 dev-cowork 本地 Web 控制面...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\start_web.ps1" -OpenBrowser %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [错误] dev-cowork 启动异常（退出码：%EXIT_CODE%），请查看上方报错信息。
    pause
)

exit /b %EXIT_CODE%
