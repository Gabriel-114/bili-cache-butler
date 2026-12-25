@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   缓存管家 · 本地预览
echo   ----------------------------------------
echo   电脑访问： http://localhost:8080
echo   手机访问： http://本机局域网IP:8080  （需同一 Wi-Fi）
echo   按 Ctrl+C 停止
echo.
start "" http://localhost:8080/index.html
python -m http.server 8080
