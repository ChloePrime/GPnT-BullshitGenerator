@echo off
setlocal
title 狗屁不通 API 服务（关闭本窗口即停止服务）
rem ============================================
rem  狗屁不通文章生成器 - OpenAI 兼容 API 服务
rem  双击启动，默认端口 8377
rem  换端口: 右键编辑本脚本，或先执行 set BULLSHIT_PORT=9000
rem
rem  node 以阻塞方式运行在本窗口前台（非 detached）：
rem    关闭窗口(X/任务栏关闭) => node 随窗口一起终止
rem    Ctrl+C               => node 退出，窗口保留显示退出信息
rem  启动前若端口被旧实例占用，自动 taskkill 旧实例。
rem ============================================
cd /d "%~dp0"

rem ---- 解析目标端口（与 server.js 一致: --port > BULLSHIT_PORT > 8377）----
set PORT=8377
if not "%BULLSHIT_PORT%"=="" set PORT=%BULLSHIT_PORT%
if /i "%~1"=="--port" if not "%~2"=="" set PORT=%~2
if not defined PORT set PORT=8377

rem ---- 清理占用端口的旧实例（桌面环境 netstat 可用；不可用时静默跳过）----
for /f "tokens=5" %%p in ('netstat -ano ^| findstr LISTENING ^| findstr ":%PORT%"') do (
    echo [清理] 端口 %PORT% 被 PID %%p 占用，结束旧服务实例...
    taskkill /F /PID %%p >nul 2>nul
)

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 未找到 node 命令，请先安装 Node.js: https://nodejs.org/
    pause
    exit /b 1
)
echo 正在启动狗屁不通文章生成器 API 服务（端口 %PORT%）...
echo 关闭本窗口即可停止服务（node 阻塞运行于本窗口，不会残留后台进程）
echo.
node server.js %*
set EXITCODE=%ERRORLEVEL%
echo.
if not "%EXITCODE%"=="0" (
    echo [提示] node 已退出，退出码 %EXITCODE%。
    echo 若上方提示"端口已被占用"：自动清理未生效（netstat 不可用），
    echo 请打开任务管理器结束对应的 node 进程后，再重新双击本脚本。
)
pause
endlocal
