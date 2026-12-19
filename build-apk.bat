@echo off
rem PC Remote - Android APK build (Windows)
rem Result: apps\mobile\release\pc-remote.apk   Logs: logs\apk-*.log
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
if not exist logs mkdir logs
set "STATUS=logs\apk-status.txt"
echo start %date% %time%> "%STATUS%"

rem ---- stop a dev agent started from this folder (npm start) ----
powershell -NoProfile -Command "Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '%~dp0node_modules\electron\*' } | Stop-Process -Force" > nul 2>&1

rem ---- JDK 21+ ----
set "JDK="
rem Capacitor 9 needs JDK 21+. Prefer Android Studio's bundled JDK, then installed JDK 21+.
if exist "%ProgramFiles%\Android\Android Studio\jbr\bin\java.exe" set "JDK=%ProgramFiles%\Android\Android Studio\jbr"
if not defined JDK for /d %%D in ("%ProgramFiles%\Java\jdk-2*") do if exist "%%D\bin\java.exe" set "JDK=%%D"
if not defined JDK for /d %%D in ("%ProgramFiles%\Eclipse Adoptium\jdk-2*") do if exist "%%D\bin\java.exe" set "JDK=%%D"
if not defined JDK for /d %%D in ("%ProgramFiles%\Microsoft\jdk-2*") do if exist "%%D\bin\java.exe" set "JDK=%%D"
if not defined JDK for /d %%D in ("%ProgramFiles%\Amazon Corretto\jdk2*") do if exist "%%D\bin\java.exe" set "JDK=%%D"
if not defined JDK (
  echo FAIL no-jdk>> "%STATUS%"
  echo [X] JDK 21+ not found. Install Android Studio or JDK 21.
  goto end
)
set "JAVA_HOME=%JDK%"
set "PATH=%JDK%\bin;%PATH%"
echo jdk %JDK%>> "%STATUS%"
"%JDK%\bin\java.exe" -version > logs\apk-java.log 2>&1

rem ---- Android SDK ----
set "SDK="
if defined ANDROID_HOME if exist "%ANDROID_HOME%\platforms" set "SDK=%ANDROID_HOME%"
if not defined SDK if defined ANDROID_SDK_ROOT if exist "%ANDROID_SDK_ROOT%\platforms" set "SDK=%ANDROID_SDK_ROOT%"
if not defined SDK if exist "%LOCALAPPDATA%\Android\Sdk\platforms" set "SDK=%LOCALAPPDATA%\Android\Sdk"
if not defined SDK (
  echo FAIL no-sdk>> "%STATUS%"
  echo [X] Android SDK not found. Open Android Studio once to install the SDK.
  goto end
)
set "ANDROID_HOME=%SDK%"
echo sdk %SDK%>> "%STATUS%"
dir /b "%SDK%\platforms" > logs\apk-sdk.log 2>&1
dir /b "%SDK%\build-tools" >> logs\apk-sdk.log 2>&1
dir /b "%SDK%\licenses" >> logs\apk-sdk.log 2>&1

rem ---- npm install / client build / cap sync ----
echo [1/4] npm install
call npm install --no-audit --no-fund > logs\apk-npm.log 2>&1
if errorlevel 1 ( echo FAIL npm>> "%STATUS%" & goto fail )
echo [2/4] client build
call npm run build -w @pcremote/client > logs\apk-client.log 2>&1
if errorlevel 1 ( echo FAIL client>> "%STATUS%" & goto fail )
echo [3/4] capacitor sync
pushd apps\mobile
call node ..\..\node_modules\@capacitor\cli\bin\capacitor sync android > ..\..\logs\apk-sync.log 2>&1
set "RC=!errorlevel!"
popd
if not "!RC!"=="0" ( echo FAIL sync>> "%STATUS%" & goto fail )

rem local.properties: sdk.dir=C\:\\Users\\...
set "ESC=%SDK:\=\\%"
set "ESC=%ESC::=\:%"
> apps\mobile\android\local.properties echo sdk.dir=%ESC%

echo [4/4] gradle assembleDebug (first run downloads Gradle, takes a few minutes)
pushd apps\mobile\android
call gradlew.bat assembleDebug --no-daemon --console=plain > ..\..\..\logs\apk-gradle.log 2>&1
set "RC=!errorlevel!"
popd
if not "!RC!"=="0" ( echo FAIL gradle>> "%STATUS%" & goto fail )

if not exist apps\mobile\release mkdir apps\mobile\release
copy /y apps\mobile\android\app\build\outputs\apk\debug\app-debug.apk apps\mobile\release\pc-remote.apk > nul
if errorlevel 1 ( echo FAIL copy>> "%STATUS%" & goto fail )
echo OK %date% %time%>> "%STATUS%"
echo.
echo [OK] apps\mobile\release\pc-remote.apk
goto end

:fail
echo.
echo [X] Build failed. See logs\apk-*.log

:end
echo done>> "%STATUS%"
timeout /t 15
endlocal
