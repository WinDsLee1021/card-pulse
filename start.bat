@echo off
chcp 65001 >nul
title CardPulse 卡脈 - 台灣信用卡即時優惠程式
cd /d "%~dp0"
echo 正在啟動 CardPulse 卡脈即時更新伺服器...
python server.py
pause
