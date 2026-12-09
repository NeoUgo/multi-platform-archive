import {readGoofishPage, readOtherPage} from './source.mjs';
import {archiveItem, selectedAssets, TYPES} from './archive.mjs';
import {CDN, PLATFORMS, safeResource, originPattern, goofishOriginals, goofishVideos} from './platforms.mjs';
import {nativeCandidate, nativeStatus} from './native-media.mjs';

const BATCH_LIMIT = 12;
const origin = 'https://www.goofish.com/*';
const byId = (id) => document.getElementById(id);
const sourceId = new URLSearchParams(location.search).get('from');
const tabId = /^\d+$/.test(sourceId || '') ? Number(sourceId) : null;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const feedback = {
  login: '闲鱼要求登录。请在原标签页登录并等商品图文显示，再重新读取。',
  verification: '闲鱼显示验证页面。请在闲鱼中处理提示并确认商品可见，再重新读取。',
  unavailable: '当前页面还没有显示可读取的正文。请在原标签页确认加载完成后重试。',
  unsupported: '请打开公众号文章、X 推文详情、YouTube 视频或闲鱼商品页，再点击 Chrome 工具栏里的扩展图标。',
  empty: '当前页面没有找到商品。请打开闲鱼收藏列表，等收藏商品显示后再重新读取。',
};

let source = null;
let destination = null;
const overrides = {};
const added = {videos: [], audio: []};
let busy = false;
let cancelled = false;
let reading = false;
let localReady = false;

async function capture(id) {
  const target = {tabId: id};
  const [first] = await chrome.scripting.executeScript({target, func: readGoofishPage});
  if (first?.result?.kind === 'item') {
    const {imageCandidates, videoCandidates, ...item} = first.result.item;
    const videos = goofishVideos(videoCandidates, item.url);
    const hints = videoCandidates.length && !videos.length ? ['已找到商品播放器。视频加载后，可以点击「重新读取」。'] : [];
    return {kind: 'item', item: {...item, images: goofishOriginals(imageCandidates), videos, hints}};
  }
  if (first?.result?.kind !== 'unsupported') return first?.result || {kind: 'unavailable'};
  const [frame] = await chrome.scripting.executeScript({target, func: readOtherPage, args: [CDN]});
  return frame?.result || {kind: 'unavailable'};
}

function selectedItems() {
  if (source?.kind === 'item') return [source.item];
  if (source?.kind !== 'list') return [];
  const ids = new Set(Array.from(byId('listing-items').querySelectorAll('input:checked'), (input) => input.value));
  return source.items.filter(({id}) => ids.has(id));
}

function updateButtons() {
  const count = selectedItems().length;
  const types = selectedTypes();
  const hasDestination = types.every((type) => overrides[type] || destination);
  const item = source?.item;
  const hasContent = types.some((type) => source?.kind === 'list' ||
    (type === 'text' ? Boolean(item?.description?.trim()) :
      selectedAssets(item || {}, type, added).length > 0 || Boolean(nativeCandidate(item, type))));
  byId('save').disabled = busy || reading || !hasDestination || !hasContent || count === 0 || count > BATCH_LIMIT;
  byId('choose').disabled = busy;
  byId('reload').disabled = busy || reading;
  byId('stop').hidden = !busy || source?.kind !== 'list';
  byId('listing').disabled = busy;
  byId('selection-status').textContent = `已选 ${count} 件 · 每次最多 ${BATCH_LIMIT} 件`;
  byId('save').textContent = source?.kind === 'list' && count ? `保存 ${count} 件商品` : '保存所选内容';
  for (const type of Object.keys(TYPES)) {
    const toggle = byId(`type-${type}`);
    toggle.disabled = busy || (source?.kind === 'list' && ['videos', 'audio'].includes(type));
    byId(`choose-${type}`).disabled = toggle.disabled;
  }
  byId('import-videos').disabled = busy;
  byId('import-audio').disabled = busy;
}

function selectedTypes() {
  return Object.keys(TYPES).filter((type) => byId(`type-${type}`).checked);
}

async function reloadSource() {
  reading = true;
  const previous = source?.item;
  source = null;
  localReady = false;
  byId('item').hidden = true;
  byId('listing').hidden = true;
  byId('outputs').hidden = true;
  byId('import').hidden = true;
  byId('listing-items').replaceChildren();
  byId('source-status').textContent = '正在读取当前页面…';
  byId('progress').textContent = '';
  updateButtons();
  try {
    source = Number.isSafeInteger(tabId) ? await capture(tabId) : {kind: 'unsupported'};
  } catch {
    source = {kind: 'unsupported'};
  }
  if (source.item?.url !== previous?.url) {
    byId('result').hidden = true;
    byId('result-list').replaceChildren();
    for (const type of ['videos', 'audio']) {
      byId(`import-${type}`).value = '';
      added[type] = [];
    }
  }
  if (source.kind === 'item') {
    const item = source.item;
    const viaNative = Boolean(nativeCandidate(item, 'videos'));
    byId('source-status').textContent = `${PLATFORMS[item.platform]} · 图片 ${item.images.length} 张 · 视频 ${viaNative ? '可尝试由本机组件下载' : item.videos.length + ' 个'} · 直链音频 ${item.audio.length} 个`;
    byId('item-title').textContent = item.title;
    byId('item-text').textContent = item.description || '当前未读取到正文，可重新读取或仅保存可用媒体。';
    byId('item').hidden = false;
    byId('import').hidden = false;
    const local = viaNative ? await nativeStatus() : null;
    localReady = Boolean(local?.ready);
    const imageHint = item.platform === 'xianyu' && !item.images.length
      ? '未识别到原图。可在原商品页浏览图片轮播后重新读取。' : '';
    byId('media-hint').textContent = [...(item.hints || []), local?.message, imageHint].filter(Boolean).join(' ');
  } else if (source.kind === 'list') {
    byId('source-status').textContent = `找到当前页面已加载的 ${source.items.length} 件商品${source.total > source.items.length ? '（列表只显示前 80 件）' : ''}。`;
    byId('listing').hidden = false;
    for (const item of source.items) {
      const option = document.createElement('label');
      option.className = 'choice';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = item.id;
      const text = document.createElement('span');
      text.textContent = item.title;
      option.append(box, text);
      byId('listing-items').append(option);
    }
  } else {
    byId('source-status').textContent = feedback[source.kind] || feedback.unavailable;
  }
  if (source.kind === 'item' || source.kind === 'list') {
    byId('outputs').hidden = false;
    for (const type of Object.keys(TYPES)) {
      byId(`type-${type}`).checked = source.kind === 'list' ? ['text', 'images'].includes(type) : type === 'text'
        ? Boolean(source.item.description?.trim()) : selectedAssets(source.item, type, added).length > 0 ||
          (type === 'videos' && localReady && Boolean(nativeCandidate(source.item, type)));
    }
  }
  reading = false;
  updateButtons();
}

byId('reload').addEventListener('click', reloadSource);
byId('listing-items').addEventListener('change', updateButtons);
async function pickDirectory(type) {
  if (!window.showDirectoryPicker) {
    byId('progress').textContent = '当前浏览器不支持选择可写目录。请使用桌面版 Google Chrome。';
    return;
  }
  try {
    const folder = await window.showDirectoryPicker({mode: 'readwrite', id: type ? `archive-${type}` : 'xianyu-archive'});
    if (type) {
      overrides[type] = folder;
      byId(`location-${type}`).textContent = folder.name;
    } else {
      destination = folder;
      byId('folder').textContent = `默认保存到「${destination.name}」`;
    }
  } catch (error) {
    if (error.name !== 'AbortError') byId('progress').textContent = 'Chrome 无法使用此目录，请选择文稿、下载中的子文件夹或其他可写目录。';
  }
  updateButtons();
}

byId('choose').addEventListener('click', () => pickDirectory());
for (const type of Object.keys(TYPES)) {
  byId(`type-${type}`).addEventListener('change', updateButtons);
  byId(`choose-${type}`).setAttribute('aria-label', `为${TYPES[type]}单独选择目录`);
  byId(`choose-${type}`).addEventListener('click', () => pickDirectory(type));
}
for (const type of ['videos','audio']) {
  byId(`import-${type}`).addEventListener('change', (event) => {
    added[type] = Array.from(event.target.files);
    if (added[type].length) byId(`type-${type}`).checked = true;
    updateButtons();
  });
}

byId('stop').addEventListener('click', () => {
  cancelled = true;
  byId('progress').textContent = '当前商品处理完成后停止。';
});

async function detailFromTab(tab, item) {
  await chrome.tabs.update(tab.id, {url: item.url});
  const until = Date.now() + 12000;
  while (Date.now() < until) {
    const page = await capture(tab.id).catch(() => null);
    if (['login', 'verification'].includes(page?.kind)) {
      const error = new Error(feedback[page.kind]);
      error.stopBatch = true;
      throw error;
    }
    if (page?.kind === 'item' && page.item.platform === 'xianyu' && page.item.id === item.id) return page.item;
    await delay(500);
  }
  throw new Error('商品详情加载超时。可单独打开这件商品后保存。');
}

function showResult(title, text, className = '') {
  const row = document.createElement('li');
  row.className = className;
  const name = document.createElement('strong');
  name.textContent = title;
  row.append(name, document.createElement('br'), text);
  byId('result-list').append(row);
}

byId('save').addEventListener('click', async () => {
  const items = selectedItems();
  const types = selectedTypes();
  if (byId('save').disabled || busy || !items.length || items.length > BATCH_LIMIT || !types.length) return;
  const fromList = source.kind === 'list';
  let worker = null;
  let completed = 0;
  let partial = 0;
  busy = true;
  cancelled = false;
  byId('result-list').replaceChildren();
  byId('result').hidden = true;
  updateButtons();
  try {
    const origins = new Set(fromList ? [origin] : []);
    if (!fromList) {
      for (const type of types.filter((key) => key !== 'text')) {
        for (const value of items[0][type] || []) {
          const safe = safeResource(value, items[0].platform, type);
          const pattern = safe && originPattern(safe, items[0].platform, type);
          if (pattern) origins.add(pattern);
        }
      }
    }
    if (origins.size && !await chrome.permissions.request({origins: Array.from(origins)})) {
      throw new Error('所选图片或媒体需要对应网站权限。可取消勾选媒体，仅保存文案，或导入本地文件。');
    }
    for (const folder of new Set(types.map((type) => overrides[type] || destination))) {
      if (!folder || await folder.queryPermission({mode: 'readwrite'}) !== 'granted') {
        throw new Error('所选目录不可写，请重新选择该目录。');
      }
    }
    if (fromList) {
      const batch = await chrome.runtime.sendMessage({action: 'start-batch'});
      if (!batch?.ok) throw new Error('无法打开批量处理标签页，请重试。');
      worker = {id: batch.id};
    }
    byId('result').hidden = false;
    for (const [index, item] of items.entries()) {
      if (cancelled) break;
      byId('progress').textContent = `正在处理 ${index + 1}/${items.length} · ${item.title}`;
      try {
        const complete = worker ? await detailFromTab(worker, item) : item;
        const attached = {...added};
        for (const type of types.filter((key) => ['videos', 'audio'].includes(key))) {
          const download = nativeCandidate(complete, type);
          if (download && !selectedAssets(complete, type, attached).length) attached[type] = [download];
        }
        const saved = await archiveItem(destination, complete, (message) => {
          byId('progress').textContent = `${index + 1}/${items.length} · ${message}`;
        }, {types, destinations: overrides, added: fromList ? {} : attached});
        if (saved.filesSaved && saved.warnings.length) partial++;
        if (saved.filesSaved && !saved.warnings.length) completed++;
        const extra = saved.warnings.length ? ` ${saved.warnings.join(' ')}` : '';
        const locations = saved.folders.map((folder) => {
          const counts = Object.entries(folder.counts).map(([type, count]) => `${TYPES[type]} ${count.saved}/${count.total}`);
          if (folder.text) counts.unshift('文字已保存');
          return `${folder.parent}/${folder.folder}（${counts.join(' · ')}）`;
        });
        showResult(complete.title, `${locations.join('；') || '没有可写入的所选内容。'}${extra}`,
          !saved.filesSaved ? 'failed' : saved.warnings.length ? 'partial' : '');
      } catch (error) {
        const message = ['NotAllowedError', 'SecurityError', 'QuotaExceededError'].includes(error.name)
          ? '本地写入失败。请检查所选目录权限和磁盘空间。' : error.message;
        showResult(item.title, message, 'failed');
        if (error.stopBatch || message !== error.message) {
          cancelled = true;
          break;
        }
      }
    }
    byId('progress').textContent = `${cancelled ? '已停止。' : '处理完成。'} 完整 ${completed} 条 · 部分 ${partial} 条 · 未保存 ${items.length - completed - partial} 条`;
  } catch (error) {
    byId('progress').textContent = error.message || '保存失败。';
  } finally {
    if (worker) await chrome.runtime.sendMessage({action: 'close-batch'}).catch(() => {});
    busy = false;
    updateButtons();
  }
});

reloadSource();
