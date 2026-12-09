export const PLATFORMS = {
  xianyu: '闲鱼', wechat: '微信公众号', x: 'X', youtube: 'YouTube',
};

export const CDN = {
  xianyu: {
    images: ['img.alicdn.com', 'gw.alicdn.com', 'g.alicdn.com', 'img.alicdn.com.cn', 'img1.alicdn.com', 'img2.alicdn.com', 'img3.alicdn.com', 'img4.alicdn.com'],
    videos: ['video.goofish.com'],
  },
  wechat: {
    images: ['*.qpic.cn', '*.qlogo.cn'],
    videos: ['*.video.qq.com', '*.tc.qq.com', '*.qpic.cn', 'mp.weixin.qq.com'],
    audio: ['res.wx.qq.com', 'mp.weixin.qq.com', '*.qpic.cn', '*.tc.qq.com'],
  },
  x: {images: ['pbs.twimg.com'], videos: ['video.twimg.com']},
  youtube: {images: ['i.ytimg.com']},
};

const goofishVariant = /^(.+?\.(?:jpe?g|png|webp|gif|avif))(?:_(?:\d{1,5}x\d{1,5}(?:xz|q\d{1,3}|[be]\d{0,2})*|q\d{1,3}|sum)(?:\.(?:jpe?g|png|webp|gif|avif))?(?:_\.(?:jpe?g|png|webp|gif|avif))?|_\.(?:jpe?g|png|webp|gif|avif))$/i;

export function goofishOriginals(groups) {
  const originals = new Map();
  for (const candidates of groups) {
    for (const candidate of candidates) {
      const original = safeResource(candidate, 'xianyu', 'images');
      if (!original) continue;
      const key = new URL(original).pathname;
      if (!originals.has(key)) originals.set(key, original);
      break;
    }
  }
  return [...originals.values()];
}

export function goofishVideos(groups, base) {
  const videos = new Map();
  for (const candidates of groups) {
    const video = candidates.map((value) => safeResource(value, 'xianyu', 'videos', base)).find(Boolean);
    if (!video) continue;
    const key = video.split('?')[0];
    if (!videos.has(key)) videos.set(key, video);
  }
  return [...videos.values()];
}

export function safeResource(value, platform, type, base) {
  try {
    const url = new URL(value, base);
    const allow = CDN[platform]?.[type] || [];
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !allow.some((host) => host.startsWith('*.')
          ? url.hostname === host.slice(2) || url.hostname.endsWith(host.slice(1))
          : url.hostname === host)) return null;
    const params = new URLSearchParams();
    if (platform === 'xianyu' && type === 'images') {
      url.pathname = url.pathname.match(goofishVariant)?.[1] || url.pathname;
    } else if (platform === 'xianyu' && type === 'videos') {
      if (!/\.mp4$/i.test(url.pathname)) return null;
      // Use the player's URL as supplied. Its query is required by the video CDN.
      return url.origin + url.pathname + url.search;
    } else if (platform === 'x' && type === 'images') {
      const photo = url.pathname.match(/^\/media\/([\w-]+)(?:\.(jpe?g|png|webp)(?::(?:small|medium|large|orig))?)?$/i);
      if (!photo) return null;
      const format = url.searchParams.get('format') || photo[2]?.toLowerCase();
      const name = url.searchParams.get('name');
      if (['jpg', 'jpeg', 'png', 'webp'].includes(format)) params.set('format', format);
      if (['orig', '4096x4096', 'large', 'medium', 'small'].includes(name)) params.set('name', name);
      url.pathname = `/media/${photo[1]}`;
    } else if (platform === 'x' && type === 'videos') {
      if (!url.pathname.endsWith('.mp4')) return null;
      const tag = url.searchParams.get('tag');
      if (url.search && (!/^\d{1,4}$/.test(tag || '') || url.searchParams.size !== 1)) return null;
      if (tag) params.set('tag', tag);
    } else if (platform === 'wechat' && type === 'audio' &&
               ((url.hostname === 'mp.weixin.qq.com' && url.pathname === '/mp/voice') ||
                (url.hostname === 'res.wx.qq.com' && url.pathname === '/voice/getvoice'))) {
      const id = url.searchParams.get('mediaid');
      if (!/^[A-Za-z0-9_=-]{1,512}$/.test(id || '')) return null;
      params.set('mediaid', id);
    } else if (type !== 'images') {
      const extension = type === 'videos' ? /\.(?:mp4|webm|mov)$/i : /\.(?:mp3|m4a|ogg|wav|aac|flac|amr)$/i;
      if (url.search || !extension.test(url.pathname)) return null;
    }
    return url.origin + url.pathname + (params.size ? `?${params}` : '');
  } catch {
    return null;
  }
}

export function sourceUrl(item) {
  try {
    const url = new URL(item.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (item.platform === 'xianyu' && url.hostname === 'www.goofish.com' && url.pathname === '/item' && /^[0-9]{1,24}$/.test(item.id)) {
      return `https://www.goofish.com/item?id=${item.id}`;
    }
    if (item.platform === 'x' && ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(url.hostname)) {
      const match = url.pathname.match(/^\/(?:[\w]{1,32}|i\/web)\/(?:status|article)\/(\d{1,24})(?=\/|$)/);
      if (match?.[1] === item.id) return `https://x.com${match[0]}`;
    }
    if (item.platform === 'youtube' && ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) && /^[\w-]{11}$/.test(item.id)) {
      return `https://www.youtube.com/watch?v=${item.id}`;
    }
    if (item.platform === 'wechat' && url.hostname === 'mp.weixin.qq.com' && /^\/s(?:\/[\w-]+)?$/.test(url.pathname)) {
      const query = new URLSearchParams();
      for (const key of ['__biz', 'mid', 'idx', 'sn']) {
        const value = url.searchParams.get(key);
        if (/^[\w+=/-]{1,128}$/.test(value || '')) query.set(key, value);
      }
      return url.origin + url.pathname + (query.size ? `?${query}` : '');
    }
  } catch {
    return null;
  }
  return null;
}

export function originPattern(url, platform, type) {
  const hostname = new URL(url).hostname;
  if (platform === 'xianyu' && type === 'images') return null;
  return (CDN[platform]?.[type] || []).some((host) => host === hostname ||
    (host.startsWith('*.') && (hostname === host.slice(2) || hostname.endsWith(host.slice(1)))))
    ? `https://${hostname}/*` : null;
}
