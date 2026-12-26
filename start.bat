@echo off
chcp 65001 >nul
title CardPulse 卡脈 - 台灣信用卡即時優惠程式
cd /d "%~dp0"
echo 正在啟動 CardPulse 卡脈即時更新伺服器...
where python >nul 2>nul
if %errorlevel%==0 (
  python server.py
  goto :end
)
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 server.py
  goto :end
)
echo [錯誤] 找不到 Python 3，請先至 https://www.python.org/downloads/ 安裝 Python 3 後再重試。
:end
pause
