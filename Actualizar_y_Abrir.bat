@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ==================================================
echo   Podologia Clinica - Actualizar y Abrir
echo ==================================================
echo.

where git >nul 2>&1
if errorlevel 1 (
  if exist "%ProgramFiles%\Git\cmd\git.exe" set "PATH=%ProgramFiles%\Git\cmd;%PATH%"
)
where git >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Git no esta instalado en esta PC.
  echo Descargalo aqui: https://git-scm.com/downloads/win
  echo Despues de instalarlo, vuelve a hacer doble clic en este archivo.
  pause
  exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
)
where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js no esta instalado en esta PC.
  echo Descarga la version LTS aqui: https://nodejs.org/
  echo Despues de instalarlo, vuelve a hacer doble clic en este archivo.
  pause
  exit /b 1
)

echo "%CD%" | findstr /i "OneDrive" >nul 2>&1
if not errorlevel 1 (
  echo [AVISO] Esta carpeta esta dentro de OneDrive.
  echo Si ves un error EPERM durante la instalacion, mueve podologia-app a C:\Users\%USERNAME%\podologia-app
  echo y crea un acceso directo de este archivo en tu Escritorio.
  echo.
)

set "OLD_HEAD="
for /f "delims=" %%i in ('git rev-parse HEAD 2^>nul') do set "OLD_HEAD=%%i"

echo [1/3] Buscando actualizaciones en GitHub...
git pull --ff-only origin main
if errorlevel 1 (
  echo.
  echo [AVISO] No se pudo actualizar desde GitHub. Se abrira tu version local.
)

set "NEW_HEAD="
for /f "delims=" %%i in ('git rev-parse HEAD 2^>nul') do set "NEW_HEAD=%%i"

set "NEED_INSTALL=0"
if not exist "node_modules\.bin\concurrently.cmd" set "NEED_INSTALL=1"
if not exist "node_modules\electron\dist\electron.exe" set "NEED_INSTALL=1"
if not exist "node_modules\electron\path.txt" set "NEED_INSTALL=1"
if not exist "node_modules\better-sqlite3\build\Release\better_sqlite3.node" set "NEED_INSTALL=1"

if not "%OLD_HEAD%"=="%NEW_HEAD%" (
  git diff --name-only %OLD_HEAD% %NEW_HEAD% | findstr /i "package prebuild ensure-electron" >nul 2>&1
  if not errorlevel 1 set "NEED_INSTALL=1"
)

if "%NEED_INSTALL%"=="1" (
  echo.
  echo [2/3] Instalando dependencias para Electron 34 ^(sin compilar C++^)...
  call npm install
  if errorlevel 1 (
    echo.
    echo [ERROR] Fallo la instalacion de dependencias.
    echo Si esta carpeta esta dentro de OneDrive, muevela a C:\Users\%USERNAME%\podologia-app y vuelve a intentarlo.
    pause
    exit /b 1
  )
) else (
  echo [2/3] Dependencias al dia.
)

echo.
echo [3/3] Abriendo Podologia Clinica...
call npm run dev
if errorlevel 1 (
  echo.
  echo [ERROR] La aplicacion se cerro con un error.
  pause
  exit /b 1
)
