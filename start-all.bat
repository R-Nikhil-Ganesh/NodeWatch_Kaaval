@echo off
setlocal
REM ============================================================================
REM  Kaaval / NodeWatch - start everything
REM    1. Docker infrastructure  (PostgreSQL + MinIO)
REM    2. Local AI               (Ollama + gemma4:e4b + nomic-embed-text)
REM    3. Unified backend        (port 4000 - web, mobile and legal APIs)
REM    4. Web portal             (Vite, port 5173)
REM    5. Mobile app             (Expo - scan the QR code in Expo Go)
REM  Run from anywhere; it works relative to this file's folder.
REM ============================================================================

cd /d "%~dp0"

echo ========================================
echo     Kaaval Digital Custody - Start All
echo ========================================
echo.

if not exist "backend" (
    echo Error: backend folder not found next to this script.
    pause
    exit /b 1
)

REM ---- Node version check (Expo SDK 58 needs Node 22.13+ / 24 LTS, not odd releases)
for /f "tokens=1 delims=." %%v in ('node -v') do set NODEVER=%%v
set NODEMAJOR=%NODEVER:v=%
set /a ODD=%NODEMAJOR% %% 2
if "%ODD%"=="1" (
    echo [warn] Node %NODEVER% is an odd-numbered release. Expo SDK 58 supports Node 22.13+ or 24 LTS.
    echo        Run "nvm use 24" in a new terminal if the mobile app misbehaves.
    echo.
)

REM ============================================================================
echo [1/5] Docker infrastructure - PostgreSQL and MinIO
docker info >nul 2>&1
if errorlevel 1 (
    echo Error: Docker is not running. Start Docker Desktop and run this script again.
    pause
    exit /b 1
)
docker compose up -d
if errorlevel 1 (
    echo Error: "docker compose up" failed - see the message above.
    pause
    exit /b 1
)

echo Waiting for PostgreSQL to become healthy...
set /a TRIES=0
:wait_pg
for /f %%s in ('docker inspect -f "{{.State.Health.Status}}" kaaval-postgres 2^>nul') do set PGSTATUS=%%s
if "%PGSTATUS%"=="healthy" goto pg_ok
set /a TRIES+=1
if %TRIES% GEQ 30 (
    echo Error: PostgreSQL did not become healthy in 60 seconds.
    pause
    exit /b 1
)
timeout /t 2 /nobreak >nul
goto wait_pg
:pg_ok
echo PostgreSQL is healthy.
echo.

REM ============================================================================
echo [2/5] Local AI - Ollama
where ollama >nul 2>&1
if errorlevel 1 (
    echo [warn] Ollama is not installed - AI features are skipped. Install from https://ollama.com
    goto ai_done
)

curl -s -m 3 http://127.0.0.1:11434/api/tags >nul 2>&1
if not errorlevel 1 goto ollama_up
echo Starting Ollama server...
start "Kaaval AI - Ollama" /min cmd /c "ollama serve"
set /a TRIES=0
:wait_ollama
timeout /t 2 /nobreak >nul
curl -s -m 3 http://127.0.0.1:11434/api/tags >nul 2>&1
if not errorlevel 1 goto ollama_up
set /a TRIES+=1
if %TRIES% GEQ 15 (
    echo [warn] Ollama did not respond - AI features will stay queued until it is running.
    goto ai_done
)
goto wait_ollama

:ollama_up
echo Ollama is running.

REM Pull the models only if they are missing (one small multimodal model + embeddings).
ollama list | findstr /i /c:"gemma4:e4b" >nul 2>&1
if errorlevel 1 (
    echo Pulling gemma4:e4b - first time only, this is a large download...
    ollama pull gemma4:e4b
)
ollama list | findstr /i /c:"nomic-embed-text" >nul 2>&1
if errorlevel 1 (
    echo Pulling nomic-embed-text...
    ollama pull nomic-embed-text
)

REM Warm the model in the background so the first OCR/Q&A request is not a cold load.
>"%TEMP%\kaaval_warm.json" echo {"model":"gemma4:e4b","keep_alive":"30m"}
start "" /b curl -s -m 600 -d "@%TEMP%\kaaval_warm.json" http://127.0.0.1:11434/api/generate >nul 2>&1
:ai_done
echo.

REM ============================================================================
echo [3/5] Unified backend - applying DB migrations, then starting on port 4000
pushd backend
call npm run db:migrate
popd
start "Kaaval Backend" cmd /k "cd backend && set PORT=4000&& node src/server.js"

echo Waiting for the backend...
set /a TRIES=0
:wait_backend
timeout /t 2 /nobreak >nul
curl -s -m 3 http://127.0.0.1:4000/health >nul 2>&1
if not errorlevel 1 goto backend_ok
set /a TRIES+=1
if %TRIES% GEQ 20 (
    echo [warn] Backend did not answer on /health yet - check its window.
    goto backend_done
)
goto wait_backend
:backend_ok
echo Backend is up.
:backend_done
echo.

REM ============================================================================
echo [4/5] Web portal - Vite
if exist "frontend_web" (
    start "Kaaval Web" cmd /k "cd frontend_web && npm run dev"
) else (
    echo [warn] frontend_web folder not found - skipped.
)
echo.

REM ============================================================================
echo [5/5] Mobile app - Expo
if exist "frontend_mobile" (
    start "Kaaval Mobile Expo" cmd /k "cd frontend_mobile && npx expo start -c"
) else (
    echo [warn] frontend_mobile folder not found - skipped.
)

echo.
echo ========================================
echo  Everything is starting:
echo.
echo   PostgreSQL / MinIO : docker compose (ports 5433 / 9000)
echo   Local AI (Ollama)  : http://127.0.0.1:11434
echo   Backend            : http://localhost:4000  (web + mobile + legal APIs)
echo   Web portal         : http://localhost:5173
echo   Mobile             : scan the QR code in the Expo window with Expo Go
echo                        (phone must be on the same Wi-Fi as this PC)
echo.
echo  Keep all the opened terminal windows running.
echo  Not started here: the Hyperledger Fabric network (see
echo  docs/DEPLOYMENT_AND_RUNBOOK.md and deploy-chaincode-with-policy.bat).
echo ========================================
echo.
endlocal
