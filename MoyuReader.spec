# -*- mode: python ; coding: utf-8 -*-
import sys
sys.path.insert(0, SPECPATH)
from PyInstaller.utils.win32.versioninfo import VSVersionInfo, FixedFileInfo, StringFileInfo, StringTable, StringStruct, VarFileInfo, VarStruct
from release import sign
from updater import VERSION, version

number = version(VERSION) + (0,)
metadata = VSVersionInfo(
    ffi=FixedFileInfo(filevers=number, prodvers=number),
    kids=[StringFileInfo([StringTable('040904B0', [
        StringStruct('FileVersion', VERSION),
        StringStruct('ProductVersion', VERSION),
        StringStruct('ProductName', 'MoyuReader'),
        StringStruct('OriginalFilename', 'MoyuReader.exe'),
    ])]), VarFileInfo([VarStruct('Translation', [1033, 1200])])])


a = Analysis(
    ['app.py'],
    pathex=[],
    binaries=[],
    datas=[('index.html', '.'), ('update.html', '.'), ('moyu-256.png', '.'), ('chatid.txt', '.'), ('cert/site.pem', 'cert'), ('cert/site.key', 'cert'), ('cert/ca.crt', 'cert')],
    hiddenimports=[],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='MoyuReader',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=['moyu.ico'],
    version=metadata,
)
sign(exe.name)
