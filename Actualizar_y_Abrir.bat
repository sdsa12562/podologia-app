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
  echo [ERROR] Git no esta instalado en esta PC.
  echo Descargalo aqui: https://git-scm.com/downloads/win
  echo Despues de instalarlo, vuelve a hacer doble clic en este archivo.
  pause
  exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js no esta instalado en esta PC.
  echo Descarga la version LTS aqui: https://nodejs.org/
  echo Despues de instalarlo, vuelve a hacer doble clic en este archivo.
  pause
  exit /b 1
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
if not exist "node_modules" set "NEED_INSTALL=1"
if not "%OLD_HEAD%"=="%NEW_HEAD%" (
  git diff --name-only %OLD_HEAD% %NEW_HEAD% | findstr /i "package" >nul 2>&1
  if not errorlevel 1 set "NEED_INSTALL=1"
)

if "%NEED_INSTALL%"=="1" (
  echo.
  echo [2/3] Instalando dependencias ^(solo la primera vez o cuando hay cambios^)...
  call npm install
  if errorlevel 1 (
    echo.
    echo [ERROR] Fallo la instalacion de dependencias.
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
