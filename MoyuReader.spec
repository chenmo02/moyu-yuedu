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
    hiddenimports=['_cffi_backend'],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        # Signing uses cryptography only at build time. The reader verifies with PyNaCl.
        'cryptography', 'setuptools', 'pkg_resources',
        'unittest', 'doctest', 'pdb', 'pydoc', '_pyrepl', 'multiprocessing', 'asyncio',
        '_pydecimal', '_pydatetime', 'bz2', 'lzma', 'compression.zstd', 'tarfile',
        # The default lxml hook collects all extensions, including unused XML tools.
        'lxml.objectify', 'lxml.builder', 'lxml.isoschematron', 'lxml.sax',
        'lxml.html.diff', 'lxml.html._difflib', 'lxml.html.builder', 'lxml.doctestcompare',
    ],
    noarchive=False,
    optimize=2,
)
# Windows 10 and 11 provide the Universal CRT. Keep the VC runtime DLLs.
a.binaries = [item for item in a.binaries if not item[0].lower().startswith(('api-ms-win-crt-', 'ucrtbase.dll'))]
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
