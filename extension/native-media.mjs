import {sourceUrl} from './platforms.mjs';

const HOST = 'com.content_archive.media';
const SETUP = '本机下载组件未连接。请完成 yt-dlp 和 Chrome 本地组件配置，再重新读取。';
const LIMIT = 256 * 1024 * 1024;

function localConnection() {
  const port = chrome.runtime.connectNative(HOST);
  let pending = null;
  let closed = false;

  function finish(error, result) {
    if (!pending) return;
    const {resolve, reject, timer} = pending;
    pending = null;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve(result);
  }

  port.onMessage.addListener((message) => {
    if (message?.ok === true) finish(null, message);
    else finish(new Error(message?.error || '本机组件返回了无效结果。'));
  });
  port.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message || '';
    closed = true;
    finish(new Error(/host.*not found|access.*forbidden/i.test(reason) ? SETUP : '本机组件已断开，媒体下载未完成。'));
  });

  function close() {
    if (closed) return;
    closed = true;
    finish(new Error('下载连接已关闭。'));
    port.disconnect();
  }

  function request(message, timeout) {
    if (closed || pending) return Promise.reject(new Error('本机下载连接不可用。'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        finish(new Error('本机下载组件响应超时。'));
        close();
      }, timeout);
      pending = {resolve, reject, timer};
      try {
        port.postMessage(message);
      } catch {
        finish(new Error(SETUP));
        close();
      }
    });
  }

  return {request, close};
}

export async function nativeStatus() {
  let connection;
  try {
    connection = localConnection();
    await connection.request({action: 'probe'}, 2500);
    return {ready: true, message: '本机视频下载已连接。'};
  } catch (error) {
    return {ready: false, message: error.message || SETUP};
  } finally {
    connection?.close();
  }
}

export function nativeCandidate(item, type) {
  if (!item || !['videos', 'audio'].includes(type)) return null;
  if (item.platform !== 'youtube' && !(item.platform === 'x' && item.hasVideo)) return null;
  const url = sourceUrl(item);
  return url ? {kind: 'native', url, type} : null;
}

export async function openNativeMedia({url, type}) {
  const connection = localConnection();
  try {
    const {bytes, extension} = await connection.request({action: 'download', url, kind: type}, 450000);
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > LIMIT ||
        extension !== (type === 'audio' ? 'm4a' : 'mp4')) {
      throw new Error('本机组件返回了无效的媒体大小或格式。');
    }
    let received = 0;
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const result = await connection.request({action: 'read'}, 15000);
          if (result.done === true) {
            if (received !== bytes) throw new Error('下载文件传输不完整。');
            controller.close();
            connection.close();
            return;
          }
          if (typeof result.data !== 'string' || result.data.length > 256 * 1024) throw new Error('媒体传输数据无效。');
          const chunk = Uint8Array.from(atob(result.data), (character) => character.charCodeAt(0));
          received += chunk.length;
          if (!chunk.length || received > bytes) throw new Error('媒体传输数据无效。');
          controller.enqueue(chunk);
        } catch (error) {
          connection.close();
          controller.error(error);
        }
      },
      cancel() {
        connection.close();
      },
    });
    return {body, length: bytes, hint: extension};
  } catch (error) {
    connection.close();
    throw error;
  }
}
