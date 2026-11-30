#!/usr/bin/env python3
"""On-demand Chrome host for one public YouTube or X media download."""
import base64
import json
import math
import os
from pathlib import Path
import queue
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
from protocol import read_request, respond

HOST = 'com.content_archive.media'
LIMIT = 256 * 1024 * 1024
CHUNK = 192 * 1024
ORIGIN = r'chrome-extension://[a-p]{32}/?'


class DownloadError(Exception):
    pass


def public_url(value):
    if not isinstance(value, str) or len(value) > 180:
        raise DownloadError('链接格式无效。')
    if re.fullmatch(r'https://www\.youtube\.com/watch\?v=[\w-]{11}', value, flags=re.ASCII):
        return value
    if re.fullmatch(r'https://x\.com/(?:[\w]{1,32}|i/web)/status/[0-9]{1,24}', value, flags=re.ASCII):
        return value
    raise DownloadError('仅支持当前 YouTube 视频或 X 推文的原文链接。')


def runtime_files(data):
    result = {}
    for name in ('downloader', 'ffmpeg', 'ffprobe', 'node'):
        value = data.get(name)
        path = Path(value) if isinstance(value, str) and value else None
        if not path or not path.is_absolute() or not path.is_file() or not os.access(path, os.X_OK):
            raise DownloadError(f'本机下载组件缺少 {name}，请完成组件配置。')
        result[name] = str(path)
    return result


def make_command(runtime, url, kind):
    command = [runtime['downloader'], '--ignore-config', '--no-playlist', '--playlist-items', '1',
               '--no-cache-dir', '--no-progress', '--no-mtime', '--no-simulate',
               '--socket-timeout', '25', '--retries', '1', '--fragment-retries', '1',
               '--max-filesize', '256M',
               '--no-remote-components', '--no-js-runtimes', '--js-runtimes', f"node:{runtime['node']}",
               '--ffmpeg-location', runtime['ffmpeg'], '--output', 'asset.%(ext)s']
    if kind == 'audio':
        command += ['-f', 'ba/b', '--extract-audio', '--audio-format', 'm4a']
    else:
        command += ['-f', 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/bv*[height<=1080]+ba/b[height<=1080]/b',
                    '--merge-output-format', 'mp4', '--remux-video', 'mp4']
    return [*command, '--', url]


def kill_task(process):
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(3)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
    except ProcessLookupError:
        process.wait()


def explain_failure(stderr):
    error = stderr.lower()
    if any(s in error for s in ('sign in', 'log in', 'login', 'private video', 'not a bot', 'captcha', 'protected')):
        return '平台要求登录或验证，当前本机下载无法取得该媒体。'
    if any(s in error for s in ('timed out', 'network', 'proxy', 'unable to download webpage', 'connection')):
        return '无法连接平台或媒体服务器，请检查网络后重试。'
    if any(s in error for s in ('not available', 'unavailable', 'no video', 'no media', 'no formats', 'requested format')):
        return '平台未提供可下载的媒体，或该条内容已不可用。'
    if any(s in error for s in ('filesystem', 'no space', 'permission denied')):
        return '本机下载目录无法写入或空间不足。'
    return '本机下载器未完成媒体文件。可能是平台限制、格式不可用或文件超过 256 MiB。'


def prepare_file(runtime, url, kind, directory, closed):
    with (directory / 'diagnostic').open('w+b') as log:
        with subprocess.Popen(make_command(runtime, url, kind), cwd=directory,
                              stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                              start_new_session=True) as process:
            deadline = time.monotonic() + 420
            try:
                while process.poll() is None:
                    if closed.wait(0.25):
                        raise BrokenPipeError()
                    if time.monotonic() >= deadline:
                        raise DownloadError('媒体下载超过 7 分钟，已停止。')
                    if sum(entry.stat().st_size for entry in directory.glob('asset.*') if entry.exists()) > LIMIT * 3:
                        raise DownloadError('媒体数据超过本次可处理的大小。')
            finally:
                kill_task(process)
            output = directory / ('asset.m4a' if kind == 'audio' else 'asset.mp4')
            if process.returncode or not output.is_file():
                log.seek(max(0, log.tell() - 32768))
                raise DownloadError(explain_failure(log.read(32768).decode(errors='replace')))
            size = output.stat().st_size
            if not 0 < size <= LIMIT:
                raise DownloadError('媒体文件为空或超过 256 MiB。')

    probe = subprocess.run([runtime['ffprobe'], '-v', 'error', '-show_entries', 'stream=codec_type:format=duration',
                            '-of', 'json', str(output)], capture_output=True, check=False, timeout=20)
    try:
        if probe.returncode:
            raise ValueError()
        metadata = json.loads(probe.stdout)
        expected = 'audio' if kind == 'audio' else 'video'
        duration = float(metadata['format']['duration'])
        if not math.isfinite(duration) or duration <= 0 or not any(s.get('codec_type') == expected for s in metadata['streams']):
            raise ValueError()
    except (ValueError, KeyError, TypeError):
        raise DownloadError('下载结果未通过媒体格式和时长检查。') from None
    return output, size


class NativeInput:
    def read(self, length):
        data = bytearray()
        while len(data) < length:
            chunk = os.read(0, length - len(data))
            if not chunk:
                break
            data.extend(chunk)
        return bytes(data)


def read_messages(messages, closed):
    stream = NativeInput()
    try:
        while not closed.is_set():
            messages.put_nowait(read_request(stream))
    except (ValueError, OSError, queue.Full):
        closed.set()


def receive(messages, closed):
    while True:
        try:
            return messages.get(timeout=0.25)
        except queue.Empty:
            if closed.is_set():
                raise BrokenPipeError() from None


def serve(runtime_path):
    messages = queue.Queue(maxsize=4)
    closed = threading.Event()
    threading.Thread(target=read_messages, args=(messages, closed), daemon=True).start()
    try:
        request = receive(messages, closed)
        if not isinstance(request, dict) or request.get('action') not in ('probe', 'download'):
            raise DownloadError('下载请求格式无效。')
        runtime = runtime_files(json.loads(runtime_path.read_text(encoding='utf-8')))
        if request['action'] == 'probe':
            respond(sys.stdout.buffer, {'ok': True})
            closed.wait(3)
            return
        url = public_url(request.get('url'))
        kind = request.get('kind')
        if kind not in ('videos', 'audio'):
            raise DownloadError('媒体类型无效。')
        with tempfile.TemporaryDirectory(prefix='chrome-media-', dir=runtime_path.parent) as run:
            path, size = prepare_file(runtime, url, kind, Path(run), closed)
            respond(sys.stdout.buffer, {'ok': True, 'bytes': size, 'extension': path.suffix[1:]})
            with path.open('rb') as media:
                while receive(messages, closed) == {'action': 'read'}:
                    chunk = media.read(CHUNK)
                    if not chunk:
                        respond(sys.stdout.buffer, {'ok': True, 'done': True})
                        return
                    respond(sys.stdout.buffer, {'ok': True, 'data': base64.b64encode(chunk).decode('ascii')})
    except BrokenPipeError:
        pass
    except (OSError, ValueError, subprocess.TimeoutExpired, DownloadError) as error:
        message = str(error) if isinstance(error, DownloadError) else '本机组件读取或处理媒体失败，请检查配置。'
        try:
            respond(sys.stdout.buffer, {'ok': False, 'error': message})
        except BrokenPipeError:
            pass


if __name__ == '__main__':
    if len(sys.argv) >= 4 and sys.argv[1] == '--serve' and re.fullmatch(ORIGIN, sys.argv[3]):
        def stop(_signum, _frame):
            raise SystemExit()
        signal.signal(signal.SIGTERM, stop)
        serve(Path(sys.argv[2]))
