import {safeResource, sourceUrl} from './platforms.mjs';
import {openNativeMedia} from './native-media.mjs';

export const TYPES = {text: '文案', images: '图片', videos: '视频', audio: '音频'};
const LABELS = {...TYPES, text: 'MD'};
const MAX_IMAGES = 30;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_REMOTE_MEDIA = 256 * 1024 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

export function safeImageUrl(value) {
  return safeResource(value, 'xianyu', 'images');
}

export function folderName(title, now = new Date(), types = ['text', 'images']) {
  const formatter = new Intl.DateTimeFormat('en', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'});
  const date = Object.fromEntries(formatter.formatToParts(now).map(({type, value}) => [type, value]));
  const trimmed = title.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  const encoder = new TextEncoder();
  let name = '';
  for (const character of trimmed) {
    if (encoder.encode(name + character).length > 150) break;
    name += character;
  }
  return `${name.trimEnd() || '未命名素材'}_${types.map((type) => LABELS[type]).join('+')}_${date.year}-${date.month}-${date.day}`;
}

async function uniqueDirectory(parent, base) {
  return navigator.locks.request('xianyu-archive-folder', async () => {
    for (let index = 1; index <= 999; index++) {
      const name = index === 1 ? base : `${base}（${index}）`;
      try {
        await parent.getDirectoryHandle(name);
      } catch (error) {
        if (error.name === 'TypeMismatchError') continue;
        if (error.name !== 'NotFoundError') throw error;
        return parent.getDirectoryHandle(name, {create: true});
      }
    }
    throw new Error('同名归档太多，请选择另一个保存目录。');
  });
}

export function imageExtension(bytes) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 20));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes[0] === 0x89 && head.slice(1, 8) === 'PNG\r\n\x1a\n') return 'png';
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp';
  if (head.slice(4, 8) === 'ftyp' && ['avif', 'avis'].includes(head.slice(8, 12))) return 'avif';
  throw new Error('响应不是支持的图片文件。');
}

function fileExtension(prefix, type, hint) {
  if (type === 'images') return imageExtension(prefix);
  const head = new TextDecoder('latin1').decode(prefix);
  const brand = head.slice(8, 12);
  if (head.slice(4, 8) === 'ftyp' && !['avif', 'avis', 'heic', 'heix', 'mif1'].includes(brand)) {
    if (type === 'audio' && (hint === 'm4a' || brand === 'M4A ')) return 'm4a';
    if (type === 'videos' && brand !== 'M4A ') return hint === 'mov' ? 'mov' : 'mp4';
  }
  if (type === 'videos' && prefix[0] === 0x1a && prefix[1] === 0x45 && prefix[2] === 0xdf && prefix[3] === 0xa3) return 'webm';
  if (type === 'audio') {
    if (head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE') return 'wav';
    if (head.startsWith('OggS')) return 'ogg';
    if (head.startsWith('fLaC')) return 'flac';
    if (head.startsWith('#!AMR\n')) return 'amr';
    if (prefix[0] === 0xff && (prefix[1] & 0xf6) === 0xf0) return 'aac';
    if (head.startsWith('ID3') || (prefix[0] === 0xff && (prefix[1] & 0xe0) === 0xe0)) return 'mp3';
  }
  throw new Error(`无法识别${TYPES[type]}文件格式。`);
}

async function openAsset(asset, platform, type) {
  if (asset?.kind === 'native') return openNativeMedia(asset);
  if (asset instanceof Blob) {
    return {body: asset.stream(), length: asset.size, hint: asset.name?.split('.').pop()?.toLowerCase()};
  }
  const url = safeResource(asset, platform, type);
  if (!url) throw new Error('媒体没有可直接保存的文件地址。');
  const response = await fetch(url, {
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    signal: AbortSignal.timeout(type === 'images' ? 20000 : 180000),
  });
  if (platform === 'xianyu' && type === 'videos' && [401, 403, 410].includes(response.status)) {
    throw new Error('闲鱼视频地址已失效或暂不可用。请刷新商品页，再点击「重新读取」。');
  }
  if (response.status !== 200 || !response.body) throw new Error(`服务器未返回完整文件（HTTP ${response.status}）。`);
  const length = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding');
  return {body: response.body, length: (!encoding || encoding === 'identity') && /^\d+$/.test(length || '') ? Number(length) : null,
    hint: new URL(url).pathname.split('.').pop()?.toLowerCase()};
}

async function saveAsset(directory, index, asset, platform, type, limit, seenImages) {
  const {body, length, hint} = await openAsset(asset, platform, type);
  if (length !== null && length > limit) {
    await body.cancel();
    throw new Error('文件超过本次可保存的大小。');
  }
  const reader = body.getReader();
  const pending = [];
  const imageChunks = type === 'images' ? [] : null;
  const prefix = new Uint8Array(24);
  let writer, name, complete = false, size = 0, prefixSize = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (!chunk.done) {
        const data = chunk.value;
        size += data.byteLength;
        if (size > limit) throw new Error('文件超过本次可保存的大小。');
        imageChunks?.push(data);
        if (writer) {
          await writer.write(data);
          continue;
        }
        pending.push(data);
        const head = data.subarray(0, prefix.length - prefixSize);
        prefix.set(head, prefixSize);
        prefixSize += head.byteLength;
      }
      if (!writer && (prefixSize === prefix.length || chunk.done)) {
        if (!prefixSize) throw new Error('没有收到文件数据。');
        const extension = fileExtension(prefix.subarray(0, prefixSize), type, hint);
        name = `${String(index).padStart(2, '0')}.${extension}`;
        const file = await directory.getFileHandle(name, {create: true});
        writer = await file.createWritable();
        for (const data of pending) await writer.write(data);
        pending.length = 0;
      }
      if (chunk.done) break;
    }
    if (length !== null && size !== length) throw new Error('保存的数据长度与完整文件不符。');
    const hash = imageChunks && await crypto.subtle.digest('SHA-256', await new Blob(imageChunks).arrayBuffer());
    const fingerprint = hash && Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (seenImages?.has(fingerprint)) return null;
    await writer.close();
    complete = true;
    const saved = {path: `${TYPES[type]}/${name}`, bytes: size,
      source: asset instanceof Blob ? 'local' : asset?.kind === 'native' ? 'downloader' : 'page'};
    if (fingerprint) {
      saved.sha256 = fingerprint;
      seenImages?.add(fingerprint);
    }
    return saved;
  } finally {
    if (!complete) {
      await reader.cancel().catch(() => {});
      if (writer) await writer.abort().catch(() => {});
      if (name) await directory.removeEntry(name).catch(() => {});
    }
    reader.releaseLock();
  }
}

async function writeFile(directory, name, contents) {
  const file = await directory.getFileHandle(name, {create: true});
  const writer = await file.createWritable();
  try {
    await writer.write(contents);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

function escapeMarkdown(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_\[\]]/g, '\\$&');
}

export function selectedAssets(item, type, added = {}) {
  return [...new Set([...(item[type] || []), ...(added[type] || [])])];
}

async function destinationGroups(base, selected, overrides) {
  const groups = [];
  for (const type of Object.keys(TYPES).filter((key) => selected.includes(key))) {
    const handle = overrides[type] || base;
    if (!handle) throw new Error(`请为${TYPES[type]}选择保存目录。`);
    let group;
    for (const candidate of groups) {
      if (candidate.handle === handle || await candidate.handle.isSameEntry(handle)) {
        group = candidate;
        break;
      }
    }
    if (!group) {
      group = {handle, types: []};
      groups.push(group);
    }
    group.types.push(type);
  }
  return groups;
}

export async function archiveItem(parent, item, progress = () => {}, options = {}) {
  item = {...item, platform: item.platform || 'xianyu'};
  const source = sourceUrl(item);
  if (!source || !item.title?.trim()) throw new Error('没有识别到可归档的内容来源。');

  const types = options.types || ['text', 'images'];
  const added = options.added || {};
  const groups = await destinationGroups(parent, types, options.destinations || {});
  const warnings = [];
  const folders = [];
  let filesSaved = 0;
  let bytes = 0;
  const now = new Date();
  for (const {handle, types: groupTypes} of groups) {
    const entries = groupTypes.map((type) => ({type, assets: type === 'text' ? [] : selectedAssets(item, type, added)}));
    const hasText = groupTypes.includes('text') && Boolean(item.description?.trim());
    const issues = entries.filter(({type, assets}) => type !== 'text' && !assets.length)
      .map(({type}) => `页面没有可直接保存的${TYPES[type]}文件。`);
    if (groupTypes.includes('text') && !hasText) issues.push('没有读取到正文，请在原页面展开正文或简介后重新读取。');
    const available = entries.filter(({type, assets}) => type === 'text' ? hasText : assets.length);
    if (!available.length) {
      warnings.push(...issues);
      continue;
    }
    const folder = await uniqueDirectory(handle, folderName(item.title, now, available.map(({type}) => type)));
    const media = [];
    const counts = {};
    for (const {type, assets} of available) {
      if (type === 'text') continue;
      const directory = await folder.getDirectoryHandle(TYPES[type], {create: true});
      const seenImages = item.platform === 'xianyu' && type === 'images' ? new Set() : undefined;
      const cap = type === 'images' ? MAX_IMAGES : 20;
      counts[type] = {saved: 0, total: assets.length};
      if (assets.length > cap) issues.push(`${TYPES[type]}达到 ${cap} 个的处理上限。`);
      for (const [index, asset] of assets.slice(0, cap).entries()) {
        if (bytes >= MAX_TOTAL_BYTES) {
          issues.push('已达到单条归档 1 GiB 的总大小上限。');
          break;
        }
        progress(`${asset?.kind === 'native' ? '本机下载器正在提取并保存' : '正在保存'}${TYPES[type]} ${index + 1}/${Math.min(assets.length, cap)}…`);
        const perFile = type === 'images' ? MAX_IMAGE_BYTES : asset instanceof Blob ? MAX_TOTAL_BYTES : MAX_REMOTE_MEDIA;
        try {
          const saved = await saveAsset(directory, index + 1, asset, item.platform, type,
            Math.min(perFile, MAX_TOTAL_BYTES - bytes), seenImages);
          if (!saved) {
            counts[type].total--;
            continue;
          }
          counts[type].saved++;
          filesSaved++;
          bytes += saved.bytes;
          media.push({type, ...saved});
        } catch (error) {
          if (['NotAllowedError', 'QuotaExceededError', 'SecurityError'].includes(error.name)) throw error;
          issues.push(`${TYPES[type]} ${index + 1} 未保存。${error instanceof TypeError ? '无法取得完整文件。' : error.message}`);
        }
      }
    }
    if (hasText) {
      const description = item.description;
      await writeFile(folder, '文案.txt', `${item.title}\n\n${description}\n\n来源 ${source}\n`);
      const markdown = [`# ${escapeMarkdown(item.title)}`, `<${source}>`, escapeMarkdown(description),
        ...media.map(({path, type}) => `${type === 'images' ? '!' : ''}[${TYPES[type]}](<${path}>)`)];
      await writeFile(folder, item.platform === 'xianyu' ? '商品.md' : '内容.md', `${markdown.join('\n\n')}\n`);
      filesSaved++;
    }
    const report = {title: item.title, platform: item.platform, source_url: source, saved_at: now.toISOString(),
      status: !hasText && !media.length ? 'failed' : issues.length ? 'partial' : 'saved',
      counts, files: media, warnings: issues};
    if (item.platform === 'xianyu' && counts.images) {
      report.images_total = counts.images.total;
      report.images_saved = counts.images.saved;
      report.images = media.filter(({type}) => type === 'images');
    }
    await writeFile(folder, '提取记录.json', `${JSON.stringify(report, null, 2)}\n`);
    warnings.push(...issues);
    folders.push({parent: handle.name, folder: folder.name, counts, text: hasText});
  }
  return {folders, filesSaved, warnings};
}
