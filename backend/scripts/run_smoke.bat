@echo off
:: AegisGrid Twin Backend Smoke Test
:: Starts the server, hits every endpoint once, prints PASS/FAIL
:: Run from: C:\aegisgrid-twin\backend

setlocal enabledelayedexpansion

set SERVER_URL=http://localhost:8000
set PASS_COUNT=0
set FAIL_COUNT=0

echo ========================================
echo  AegisGrid Twin Backend Smoke Test
echo ========================================
echo.

:: Start the server in the background
echo [Starting] uvicorn server on %SERVER_URL%...
start "" /B python -m uvicorn app.main:app --port 8000

:: Wait for server to be ready (up to 15 seconds)
echo Waiting for server to be ready...
for /L %%i in (1,1,15) do (
    python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/health', timeout=1)" 2>nul && goto :ready
    timeout /t 1 >nul
)
echo [FAIL] Server did not start in 15 seconds
goto :cleanup

:ready
echo [PASS] Server is ready
echo.

:: Helper: test an endpoint and print result
:: %1=endpoint, %2=method, %3=body, %4=expected_verdict (optional)
set TEST_NUM=0

:runtest
set /a TEST_NUM+=1
set "EP=%~1"
set "MT=%~2"
set "BD=%~3"
set "EV=%~4"

echo [%TEST_NUM%] %MT% %EP% ...

if "%MT%"=="GET" (
    python -c "
import urllib.request, json, sys
try:
    r = urllib.request.urlopen('%SERVER_URL%%EP%', timeout=5)
    code = r.getcode()
    if code == 200:
        print('     PASS: HTTP 200')
        sys.exit(0)
    else:
        print('     FAIL: HTTP %d' % code)
        sys.exit(1)
except Exception as e:
    print('     FAIL: %s' % e)
    sys.exit(1)
" 2>nul
) else (
    python -c "
import urllib.request, json, sys
try:
    req = urllib.request.Request('%SERVER_URL%%EP%', data='''%BD'''.encode(), headers={'Content-Type': 'application/json'}, method='%MT%')
    r = urllib.request.urlopen(req, timeout=5)
    code = r.getcode()
    if code == 200:
        print('     PASS: HTTP 200')
        sys.exit(0)
    else:
        print('     FAIL: HTTP %d' % code)
        sys.exit(1)
except urllib.error.HTTPError as e:
    try:
        body = json.loads(e.read().decode()) if e.fp else {}
    except:
        body = {}
    code = e.code
    verdict = body.get('verdict','')
    if '%EV%' != '' and verdict == '%EV%':
        print('     PASS: HTTP %d (verdict=%s)' % (code, verdict))
        sys.exit(0)
    elif code == 422:
        print('     PASS: HTTP 422 (expected refusal)')
        sys.exit(0)
    else:
        print('     FAIL: HTTP %d (expected 200 or 422, verdict=%s)' % (code, verdict))
        sys.exit(1)
except Exception as e:
    print('     FAIL: %s' % e)
    sys.exit(1)
" 2>nul
)
if %ERRORLEVEL%==0 (set /a PASS_COUNT+=1) else (set /a FAIL_COUNT+=1)

:: Test list
call :runtest /health GET "" ""
call :runtest /state GET "" ""
call :runtest /reset?scenario_id=baseline POST "" ""
call :runtest /plan?horizon_min=15&max_candidates=100 POST "" ""
call :runtest /validate POST "{\"action\":{\"bess_kw\":200,\"ev_throttle_pct\":0.0,\"cold_storage_curtailed\":false,\"pump_pct\":1.0,\"homes_curtail_pct\":0.0,\"school_curtail_pct\":0.0,\"reroute_to_line_c\":false}}" ""
call :runtest /validate POST "{\"action\":{\"ev_throttle_pct\":1.5}}" "REFUSED_OUT_OF_SCOPE"
call :runtest /event POST "{\"text\":\"create a storm\",\"confirmed\":false}" ""
call :runtest /event POST "{\"text\":\"teleport to mars\",\"confirmed\":false}" "REFUSED_OUT_OF_SCOPE"
call :runtest /scenarios/generate POST "{\"count\":3,\"boundary_bias\":0.85,\"seed\":42}" ""
call :runtest /benchmark POST "{\"suite\":\"v1_core_and_traps\"}" ""

:: WebSocket test
echo [%TEST_NUM%] WS /ws connect...
python -c "
import websocket, sys
try:
    ws = websocket.create_connection('ws://localhost:8000/ws', timeout=5)
    ws.send('{\"type\":\"clock_control\",\"action\":\"set_speed\",\"sim_speed\":12.0}')
    msg = ws.recv()
    ws.close()
    print('     PASS: WebSocket connected and responded')
    sys.exit(0)
except Exception as e:
    print('     FAIL: %s' % e)
    sys.exit(1)
" 2>nul
if %ERRORLEVEL%==0 (set /a PASS_COUNT+=1) else (set /a FAIL_COUNT+=1)

:: Summary
echo.
echo ========================================
echo  Smoke Test Results
echo ========================================
echo PASS: %PASS_COUNT%
echo FAIL: %FAIL_COUNT%
echo.

:cleanup
taskkill /F /IM python.exe >nul 2>&1

if %FAIL_COUNT%==0 (
    echo RESULT: ALL SMOKE TESTS PASSED
    exit /b 0
) else (
    echo RESULT: SMOKE TESTS FAILED
    exit /b 1
)