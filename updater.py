"""Single-asset GitHub Releases updates for the Windows one-file build."""
import ctypes
import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil
import struct
import subprocess
import sys
import threading
import time

import requests
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

VERSION = 'V1.0.3'
REPO = 'chenmo02/moyu-yuedu'
ASSET = 'MoyuReader.exe'
TRAILER = struct.Struct('<8s32s64s')
MAGIC = b'MOYUSIG1'


def version(tag):
    match = re.fullmatch(r'[vV]?\.?(\d{1,5})\.(\d{1,5})(?:\.(\d{1,5}))?', tag)
    if not match:
        raise ValueError('无法识别发布版本')
    return tuple(map(int, match.groups('0')))


def latest():
    url = 'https://api.github.com/repos/' + REPO + '/releases/latest'
    with requests.get(url, timeout=5) as response:
        response.raise_for_status()
        release = response.json()
    tag = release['tag_name']
    if release.get('draft') or release.get('prerelease') or version(tag) <= version(VERSION):
        return None
    url = f'https://github.com/{REPO}/releases/download/{tag}/{ASSET}'
    for item in release['assets']:
        if item['name'] == ASSET and item['browser_download_url'] == url:
            if not (0 < item['size'] <= 512 * 1024 * 1024):
                raise ValueError('更新包大小异常')
            if not re.fullmatch(r'sha256:[a-f0-9]{64}', item.get('digest') or ''):
                raise ValueError('发布文件缺少 SHA-256 校验值')
            return dict(url=url, size=item['size'], digest=item['digest'][7:],
                        tag='V' + '.'.join(map(str, version(tag))))
    raise ValueError('该版本缺少 MoyuReader.exe')


def signed_message(tag, content):
    return MAGIC + tag.encode('ascii') + hashlib.sha256(content).digest()


def verify(candidate, tag, installed):
    # The trusted key comes from the installed build, never from the release API.
    with installed.open('rb') as src:
        src.seek(-TRAILER.size, 2)
        magic, trusted, _ = TRAILER.unpack(src.read())
    data = candidate.read_bytes()
    marker, key, signature = TRAILER.unpack(data[-TRAILER.size:])
    if magic != MAGIC or marker != MAGIC or key != trusted or version(tag) <= version(VERSION):
        raise InvalidSignature
    Ed25519PublicKey.from_public_bytes(trusted).verify(
        signature, signed_message(tag, memoryview(data)[:-TRAILER.size]))


def download(release, dest, cancelled, progress):
    digest = hashlib.sha256()
    with requests.get(release['url'], stream=True, timeout=(5, 15)) as response:
        response.raise_for_status()
        if not response.url.startswith('https://'):
            raise ValueError('下载地址无效')
        with dest.open('xb') as file:
            for chunk in response.iter_content(128 * 1024):
                if cancelled.is_set():
                    return
                file.write(chunk)
                digest.update(chunk)
                if file.tell() > release['size']:
                    raise ValueError('下载文件过大')
                progress(file.tell() * 100 // release['size'])
            if file.tell() != release['size'] or digest.hexdigest() != release['digest']:
                raise ValueError('更新包不完整或校验失败')
    verify(dest, release['tag'], Path(sys.executable))


def launch(exe, *args):
    return subprocess.Popen([str(exe), *args], cwd=str(exe.parent),
                            env=dict(os.environ, PYINSTALLER_RESET_ENVIRONMENT='1'))


def workdir(exe):
    return exe.with_name('.' + exe.name + '.update')


def acquire_lock(exe, purpose, probe=False):
    # The OS releases this process-lifetime mutex even after a crash.
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateMutexW.restype = ctypes.c_void_p
    name = hashlib.sha256(os.fsencode(os.path.normcase(exe))).hexdigest()
    handle = kernel.CreateMutexW(None, False, 'Local\\MoyuReader-' + purpose + name)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    acquired = ctypes.get_last_error() != 183
    if probe:
        kernel.CloseHandle(ctypes.c_void_p(handle))
    return acquired


def clean(folder):
    # Only remove our own known files. Never recursively delete a user directory.
    for name in ('new.exe', 'Updater.exe', 'waiting', 'ready', 'moyu-stage'):
        (folder / name).unlink(missing_ok=True)
    folder.rmdir()


def start_helper(folder, release, args):
    helper = folder / 'Updater.exe'
    shutil.copyfile(sys.executable, helper)
    process = launch(helper, '--apply-update', str(os.getpid()), str(os.getppid()),
                     Path(sys.executable).name, release['tag'], *args)
    for _ in range(200):
        if process.poll() is not None:
            break
        if (folder / 'waiting').exists():
            return
        time.sleep(.1)
    raise OSError('更新器启动失败')


def replace(target, source, backup):
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    for _ in range(60):
        if kernel.ReplaceFileW(str(target), str(source), str(backup), 0, None, None):
            return
        error = ctypes.get_last_error()
        if error not in (5, 32, 33) or backup.exists() or not target.exists():
            break
        time.sleep(.5)
    raise ctypes.WinError(error)


def wait_for_exit(folder, pids):
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.restype = ctypes.c_void_p
    handles = []
    try:
        for pid in pids:
            handle = kernel.OpenProcess(0x100000, False, int(pid))  # SYNCHRONIZE
            if not handle:
                raise ctypes.WinError(ctypes.get_last_error())
            handles.append(ctypes.c_void_p(handle))
        (folder / 'waiting').touch()
        deadline = time.monotonic() + 30
        for handle in handles:
            if kernel.WaitForSingleObject(handle, max(0, int(1000 * (deadline - time.monotonic())))):
                raise OSError('旧程序尚未退出')
    finally:
        for handle in handles:
            kernel.CloseHandle(handle)


def apply_update(pid, parent, filename, tag, *args):
    helper = Path(sys.executable)
    folder = helper.parent
    target = folder.parent / filename
    if (helper.name != 'Updater.exe' or Path(filename).name != filename or
            folder != workdir(target) or target.is_symlink() or folder.is_symlink()):
        raise ValueError('无效的更新目录')
    if not acquire_lock(target, 'apply'):
        return
    candidate, backup = folder / 'new.exe', folder / 'previous.exe'
    if backup.exists() or target.read_bytes() != helper.read_bytes():
        raise ValueError('原文件已改变，请重新启动后再试')
    verify(candidate, tag, helper)
    wait_for_exit(folder, (pid, parent))
    try:
        verify(candidate, tag, helper)
        replace(target, candidate, backup)
        child = launch(target, '--no-open', '--updated', tag, *args)
        for _ in range(300):
            if child.poll() is not None:
                raise OSError('新版本启动失败')
            if (folder / 'ready').exists():
                return
            time.sleep(.1)
        # Do not kill unrelated processes or replace a still-running image.
        raise OSError('新版启动超时，请关闭阅读器后重试')
    except (OSError, InvalidSignature, ValueError, struct.error):
        if backup.exists() and backup.read_bytes() == helper.read_bytes():
            os.replace(backup, target)
        if target.exists() and target.read_bytes() == helper.read_bytes():
            launch(target, '--no-open', '--rolled-back', *args)
            return
        raise


def finish_startup(rolled_back):
    folder = workdir(Path(sys.executable))
    if not rolled_back:
        (folder / 'ready').touch()
    for _ in range(100):
        time.sleep(.3)
        try:
            (folder / 'Updater.exe').unlink(missing_ok=True)
            (folder / 'previous.exe').unlink(missing_ok=True)
            clean(folder)
            return
        except OSError:
            continue


class Updates:
    def __init__(self, settings, args, server):
        self.settings = Path(settings)
        self.args = args
        self.server = server
        self.lock = threading.RLock()
        self.cancelled = threading.Event()
        self.folder = workdir(Path(sys.executable))
        self.release = None
        self.status = dict(current=VERSION, state='idle', auto=not self.settings.exists(),
                           token=secrets.token_hex(24), progress=0, message='', tag='', size=0)

    def command(self, action):
        with self.lock:
            state = self.status['state']
            if action in ('enable', 'disable'):
                try:
                    if action == 'enable':
                        self.settings.unlink(missing_ok=True)
                    else:
                        self.settings.touch()
                    self.status['auto'] = action == 'enable'
                except OSError:
                    self.status.update(message='无法保存自动检查设置')
            elif action == 'check' and state in ('idle', 'available', 'latest', 'error'):
                self.start('checking', self.check)
            elif action == 'later' and state in ('available', 'error', 'latest'):
                self.status.update(state='idle', message='')
            elif action == 'download' and state == 'available':
                self.cancelled.clear()
                self.start('downloading', self.fetch)
            elif action == 'cancel' and state == 'downloading':
                self.cancelled.set()
            elif action == 'cancel' and state == 'ready':
                try:
                    clean(self.folder)
                    self.status.update(state='available')
                except OSError:
                    self.status.update(state='error', message='更新包被占用，请稍后再试。')
            elif action == 'install' and state == 'ready':
                self.start('installing', self.install)
            return self.status.copy()

    def start(self, state, task):
        self.status.update(state=state, message='', progress=0)
        threading.Thread(target=self.run, args=(task,), daemon=True).start()

    def run(self, task):
        try:
            task()
        except (InvalidSignature, struct.error):
            self.status.update(state='error', message='更新包签名不匹配，已停止安装。')
        except requests.RequestException:
            self.status.update(state='error', message='连接 GitHub 失败，请稍后重试。')
        except (ValueError, TypeError, KeyError, OSError) as exc:
            self.status.update(state='error', message=str(exc) if isinstance(exc, ValueError)
                               else '更新失败，请检查目录权限、剩余空间和文件占用。')

    def check(self):
        self.release = latest()
        if not self.release:
            self.status.update(state='latest')
        else:
            self.status.update(state='available', tag=self.release['tag'], size=self.release['size'])

    def fetch(self):
        self.folder.mkdir()
        try:
            (self.folder / 'moyu-stage').touch()
            download(self.release, self.folder / 'new.exe', self.cancelled,
                     lambda percent: self.status.update(progress=percent))
            with self.lock:
                if not self.cancelled.is_set():
                    self.status.update(state='ready')
                    return
                clean(self.folder)
                self.status.update(state='available')
        except Exception:
            clean(self.folder)
            raise

    def install(self):
        try:
            start_helper(self.folder, self.release, self.args)
        except OSError:
            clean(self.folder)
            raise
        self.server.shutdown()

