#!/usr/bin/env python3
"""Register the download host for the current macOS user and Google Chrome."""

import argparse
import fcntl
import json
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile

from media_host import DownloadError, HOST, runtime_files

SOURCE = Path(__file__).resolve().parent
SOURCES = ('media_host.py', 'protocol.py')
TOOLS = {'downloader': 'yt-dlp', 'ffmpeg': 'ffmpeg', 'ffprobe': 'ffprobe', 'node': 'node'}
RUNTIME_FOLDER = HOST + '.runtime'


def check_install_path(path):
    allowed = ('Documents', 'Desktop', 'Downloads')
    if any(path.is_relative_to(Path.home() / folder) for folder in allowed):
        raise DownloadError(f'Move executable out of macOS-protected Desktop, Documents or Downloads folders: {path.name}')


def write_registration(registration, data):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=registration.parent, delete=False) as handle:
        staged = Path(handle.name)
        try:
            json.dump(data, handle, indent=2)
            handle.write('\n')
            handle.close()
            staged.replace(registration)
        finally:
            staged.unlink(missing_ok=True)


def install(directory, extension_id, runtime, python, replace=False):
    if not re.fullmatch(r'[a-p]{32}', extension_id):
        raise DownloadError('Use the 32-letter extension ID from chrome://extensions.')
    if directory.is_symlink():
        raise DownloadError('The native messaging directory must be a regular directory.')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    runtime_root = directory / RUNTIME_FOLDER
    registration = directory / f'{HOST}.json'
    origins = [f'chrome-extension://{extension_id}/']
    with (directory / (HOST + '.lock')).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if registration.is_symlink() or runtime_root.is_symlink():
            raise DownloadError('Refusing to use a symbolic link for the registration or runtime folder.')
        if registration.exists():
            try:
                current = json.loads(registration.read_text(encoding='utf-8'))
                launcher = Path(current['path'])
                current_run = launcher.parent
                owned = (current['name'] == HOST and launcher.name == 'launch.command' and
                         current_run.parent == runtime_root and not current_run.is_symlink())
                if owned and current.get('allowed_origins') == origins:
                    same = ((current_run / 'runtime.json').is_file() and
                            json.loads((current_run / 'runtime.json').read_text(encoding='utf-8')) == runtime and
                            launcher.is_file() and shlex.quote(python) in launcher.read_text(encoding='utf-8') and
                            all((current_run / name).is_file() and (current_run / name).read_bytes() ==
                                (SOURCE / name).read_bytes() for name in SOURCES))
                    if same:
                        return registration
                elif not replace:
                    raise DownloadError('A different registration already exists. Verify it before running with --replace.')
            except (KeyError, ValueError, TypeError) as error:
                if not replace:
                    raise DownloadError('The existing registration could not be read. It was left in place.') from error
        runtime_root.mkdir(exist_ok=True, mode=0o700)
        run = Path(tempfile.mkdtemp(prefix='install-', dir=runtime_root))
        try:
            for name in SOURCES:
                shutil.copyfile(SOURCE / name, run / name)
            config = run / 'runtime.json'
            config.write_text(json.dumps(runtime) + '\n', encoding='utf-8')
            launcher = run / 'launch.command'
            command = [python, '-B', str(run / 'media_host.py'), '--serve', str(config)]
            launcher.write_text('#!/bin/sh\nexec ' + shlex.join(command) + ' "$@"\n', encoding='utf-8')
            launcher.chmod(0o700)
            write_registration(registration, {'name': HOST, 'description': 'Multi-Platform Archive media host',
                                               'path': str(launcher), 'type': 'stdio', 'allowed_origins': origins})
        except (OSError, ValueError):
            shutil.rmtree(run)
            raise
    return registration


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--extension-id', required=True)
    parser.add_argument('--replace', action='store_true', help='Replace a registration for a different extension or installation.')
    for key, program in TOOLS.items():
        parser.add_argument('--' + key, default=shutil.which(program), help=f'Absolute path to {program}')
    args = parser.parse_args()
    if sys.platform != 'darwin':
        parser.error('The native installer currently supports macOS only.')
    try:
        runtime = runtime_files(vars(args))
        runtime = {key: str(Path(value).resolve()) for key, value in runtime.items()}
        python = Path(sys.executable).resolve()
        for executable in (*runtime.values(), python):
            check_install_path(Path(executable))
        version = subprocess.check_output([runtime['node'], '--version'], text=True, timeout=5)
        if not re.match(r'v\d+\.', version) or int(version[1:].split('.')[0]) < 22:
            raise DownloadError('Node.js 22 or later is required.')
        directory = Path.home() / 'Library' / 'Application Support' / 'Google' / 'Chrome' / 'NativeMessagingHosts'
        registration = install(directory, args.extension_id, runtime, str(python), args.replace)
    except (DownloadError, OSError, subprocess.SubprocessError) as error:
        parser.error(str(error))
    print(f'Registered {registration}')


if __name__ == '__main__':
    main()
