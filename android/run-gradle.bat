@echo off
REM Launches the Capacitor debug APK build under JDK 21.
set "JAVA_HOME=C:\Users\Ian\AppData\Local\JDownloader 2\jre"
set "ANDROID_HOME=C:\Users\Ian\AppData\Local\Android\Sdk"
set "ANDROID_SDK_ROOT=C:\Users\Ian\AppData\Local\Android\Sdk"
cd /d "c:\Users\Ian\OneDrive\Desktop\Gem alerts\android"
call gradlew.bat assembleDebug --console=plain --stacktrace
echo GRADLE_EXITCODE=%ERRORLEVEL%
