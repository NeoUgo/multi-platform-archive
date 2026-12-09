// executeScript serializes this function. Keep all page-side helpers inside it.
export function readGoofishPage() {
  const base = new URL(location.href);
  if (base.protocol !== 'https:' || !['www.goofish.com', 'goofish.com'].includes(base.hostname)) {
    return {kind: 'unsupported'};
  }

  const area = document.querySelector('#content') || document.querySelector('main, [role="main"], #ice-container');
  const ownId = base.pathname === '/item' && base.searchParams.get('id');
  const visible = (element) => element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible';
  const cleanText = (element) => (element?.innerText || '').trim();

  const login = Array.from(document.querySelectorAll('iframe[src]')).some((element) => {
    if (!visible(element)) return false;
    try {
      return new URL(element.getAttribute('src'), base).hostname === 'passport.goofish.com';
    } catch {
      return false;
    }
  });
  if (login || base.pathname.startsWith('/login')) return {kind: 'login'};
  if (/安全验证|人机验证|验证码|captcha/i.test(document.title)) return {kind: 'verification'};
  if (!area) return {kind: 'unavailable'};

  if (/^[0-9]{1,24}$/.test(ownId || '')) {
    const url = `https://www.goofish.com/item?id=${ownId}`;
    const descriptions = area.querySelectorAll('span[class^="desc--"], [class^="item-desc--"], [itemprop="description"]');
    const desc = Array.from(descriptions).find((element) => visible(element) && cleanText(element));
    if (!desc) return {kind: 'unavailable', id: ownId};

    const description = cleanText(desc).slice(0, 80000);
    const firstLine = description.split('\n')[0];
    const title = firstLine.match(/^【([^】]{1,120})】/)?.[1] ||
      cleanText(area.querySelector('h1')) || firstLine.slice(0, 120);
    // Slick prepends a copy of the last slide for looping. Keep the original gallery order.
    const originalSlide = (image) => !image.closest('.slick-cloned');
    const mobile = Array.from(area.querySelectorAll('[class^="carouselItem--"] img')).filter(originalSlide);
    const desktop = Array.from(area.querySelectorAll('[class^="carousel-container--"] img.ant-image-img')).filter(originalSlide);
    const thumbs = Array.from(area.querySelectorAll('[class^="item-main-window-list--"] img'));
    const carousel = mobile.some(visible) || !desktop.length ? mobile : desktop;
    // Thumbnails only contribute explicit original URLs.
    const originals = (element) => [element.getAttribute('data-original'), element.getAttribute('data-origin')];
    const gallery = carousel.map((element) => [
      ...originals(element), element.getAttribute('data-src'), element.currentSrc, element.getAttribute('src'),
    ]);
    gallery.push(...thumbs.map(originals));
    const imageCandidates = gallery.map((candidates) => candidates.flatMap((value) => {
      if (!value) return [];
      try {
        const media = new URL(value, base);
        if (media.protocol !== 'https:' || media.username || media.password || media.port ||
            !/^(?:img[1-4]?|gw|g)\.alicdn\.com$|^img\.alicdn\.com\.cn$/.test(media.hostname)) return [];
        return [media.origin + media.pathname];
      } catch {
        return [];
      }
    })).filter((candidates) => candidates.length);
    const players = Array.from(area.querySelectorAll('[class^="item-main-window--"] video')).filter(originalSlide);
    const videoCandidates = players.map((player) => [player.currentSrc, player.getAttribute('src'),
      ...Array.from(player.querySelectorAll('source[src]'), (source) => source.getAttribute('src'))].filter(Boolean));
    return {kind: 'item', item: {platform: 'xianyu', id: ownId, url, title, description, imageCandidates, videoCandidates, audio: []}};
  }

  const candidates = new Map();
  for (const link of area.querySelectorAll('a[href]')) {
    if (!visible(link)) continue;
    const url = new URL(link.href, base);
    const id = url.searchParams.get('id');
    if (url.origin !== base.origin || url.pathname !== '/item' || !/^[0-9]{1,24}$/.test(id || '')) continue;
    const heading = link.querySelector('[class*="main-title"], [class*="item-title"], [class*="goods-title"]');
    const title = cleanText(heading) || cleanText(link).split('\n').find(Boolean) || link.getAttribute('aria-label');
    if (!candidates.has(id)) candidates.set(id, {id, title: (title || `商品 ${id}`).slice(0, 120), url: `https://www.goofish.com/item?id=${id}`});
  }
  const items = Array.from(candidates.values());
  return items.length ? {kind: 'list', items: items.slice(0, 80), total: items.length} : {kind: 'empty'};
}

// Runs inside the selected tab and sends back only the source, visible text,
// and sanitized CDN links. The links are validated again before download.
export function readOtherPage(rules) {
  const page = new URL(location.href);
  if (page.protocol !== 'https:') return {kind: 'unsupported'};
  let platform;
  if (page.hostname === 'mp.weixin.qq.com') platform = 'wechat';
  else if (['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(page.hostname)) platform = 'x';
  else if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(page.hostname)) platform = 'youtube';
  else return {kind: 'unsupported'};

  const text = (element) => element?.innerText?.trim() || '';
  const visible = (element) => element && element.getClientRects().length && getComputedStyle(element).visibility === 'visible';
  const meta = (property) => document.querySelector(`meta[property="${property}"]`)?.getAttribute('content') || '';
  const unique = (urls) => Array.from(new Set(urls.filter(Boolean)));
  function resource(value, type) {
    if (!value) return null;
    try {
      const url = new URL(value, page);
      const allowed = rules[platform]?.[type] || [];
      if (url.protocol !== 'https:' || url.port || url.username || url.password || !allowed.some((host) => host.startsWith('*.')
        ? url.hostname === host.slice(2) || url.hostname.endsWith(host.slice(1)) : url.hostname === host)) return null;
      const result = new URL(url.origin + url.pathname);
      if (platform === 'x' && type === 'images') {
        const photo = url.pathname.match(/^\/media\/([\w-]+)(?:\.(jpe?g|png|webp)(?::(?:small|medium|large|orig))?)?$/i);
        if (!photo) return null;
        const format = url.searchParams.get('format') || photo[2]?.toLowerCase();
        const name = url.searchParams.get('name');
        if (['jpg', 'jpeg', 'png', 'webp'].includes(format)) result.searchParams.set('format', format);
        if (['orig', '4096x4096', 'large', 'medium', 'small'].includes(name)) result.searchParams.set('name', name);
        result.pathname = `/media/${photo[1]}`;
      } else if (platform === 'x' && type === 'videos') {
        if (!url.pathname.endsWith('.mp4')) return null;
        const tag = url.searchParams.get('tag');
        if (url.search && (!/^\d{1,4}$/.test(tag || '') || url.searchParams.size !== 1)) return null;
        if (tag) result.searchParams.set('tag', tag);
      } else if (platform === 'wechat' && type === 'audio' &&
                 ((url.hostname === 'mp.weixin.qq.com' && url.pathname === '/mp/voice') ||
                  (url.hostname === 'res.wx.qq.com' && url.pathname === '/voice/getvoice'))) {
        const id = url.searchParams.get('mediaid');
        if (!/^[A-Za-z0-9_=-]{1,512}$/.test(id || '')) return null;
        result.searchParams.set('mediaid', id);
      } else if (type !== 'images') {
        const ext = type === 'videos' ? /\.(?:mp4|webm|mov)$/i : /\.(?:mp3|m4a|ogg|wav|aac|flac|amr)$/i;
        if (url.search || !ext.test(url.pathname)) return null;
      }
      return result.href;
    } catch {
      return null;
    }
  }

  function mediaOf(container, css, type, include = () => true) {
    const found = [];
    for (const tag of container.querySelectorAll(css)) {
      if (!include(tag)) continue;
      const url = [tag.currentSrc, tag.getAttribute('data-src'), tag.getAttribute('src'), tag.getAttribute('href')]
        .map((value) => resource(value, type)).find(Boolean);
      if (url) found.push(url);
    }
    return found;
  }

  function item(id, url, title, description, images, videos, audio, hints = []) {
    return {kind: 'item', item: {platform, id, url, title: title.slice(0, 240), description: description.slice(0, 120000),
      images: unique(images), videos: unique(videos), audio: unique(audio), hints}};
  }

  if (platform === 'wechat') {
    const content = document.querySelector('#js_content');
    const title = text(document.querySelector('#activity-name'));
    if (!/^\/s(?:\/[\w-]+)?$/.test(page.pathname) || !title || !visible(content)) return {kind: 'unavailable', platform};
    const source = new URL(page.origin + page.pathname);
    for (const key of ['__biz', 'mid', 'idx', 'sn']) {
      const value = page.searchParams.get(key);
      if (/^[\w+=/-]{1,128}$/.test(value || '')) source.searchParams.set(key, value);
    }
    const pictures = mediaOf(content, 'img', 'images');
    const videos = mediaOf(content, 'video,video source,mpvideo,mp-common-videosnap', 'videos');
    const audio = mediaOf(content, 'audio,audio source,mpvoice,mp-common-mpaudio,mpvoiceaudio,mpprofileaudio', 'audio');
    for (const tag of content.querySelectorAll('mpvoice,mp-common-mpaudio,mpvoiceaudio,mpprofileaudio')) {
      const voice = tag.getAttribute('voice_encode_fileid') || tag.getAttribute('data-voiceencodefileid') ||
        tag.getAttribute('mediaid') || tag.getAttribute('data-mediaid');
      if (/^[A-Za-z0-9_=-]{1,512}$/.test(voice || '')) {
        audio.push(`https://mp.weixin.qq.com/mp/voice?${new URLSearchParams({mediaid: voice})}`);
      }
    }
    const hints = [];
    if (content.querySelector('iframe,mpvideo,mp-common-videosnap,video') && !videos.length) {
      hints.push('文章有嵌入视频时，只有页面给出可直接保存的完整文件才会列出。');
    }
    return item(page.pathname.split('/').pop(), source.href, title, text(content), pictures, videos, audio, hints);
  }

  if (platform === 'x') {
    const match = page.pathname.match(/^\/(?:[\w]{1,32}|i\/web)\/(status|article)\/(\d{1,24})(?=\/|$)/);
    if (!match) return {kind: 'unsupported', platform};
    const [, route, id] = match;
    const article = Array.from(document.querySelectorAll('[data-testid="twitterArticleReadView"]')).filter(visible);
    const articleLink = match[0].replace('/status/', '/article/');
    const focused = route === 'article' || Array.from(document.querySelectorAll('a[href*="/article/"]')).some((link) => {
      const target = new URL(link.href, page);
      return target.origin === page.origin && target.pathname.replace(/\/$/, '') === articleLink;
    });
    if (article.length === 1 && focused) {
      const view = article[0];
      const title = text(view.querySelector('[data-testid="twitter-article-title"]')) || meta('og:title');
      const description = text(view.querySelector('[data-testid="longformRichTextComponent"], [data-testid="twitterArticleRichTextView"]'));
      if (title && description) {
        const photos = mediaOf(view, 'img', 'images');
        const videos = mediaOf(view, 'video, video source, a[download][href]', 'videos');
        return item(id, `https://x.com${match[0]}`, title, description, photos, videos, []);
      }
    }
    if (route === 'article') return {kind: 'unavailable', platform};
    const quote = '[data-testid="quoteTweet"], [data-testid="card.wrapper"]';
    const posts = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    const matches = (candidate, requireTime) => Array.from(candidate.querySelectorAll('a[href]')).some((link) => {
      if (link.closest('article') !== candidate || link.closest(quote)) return false;
      if (!link.querySelector('time') && (requireTime || !link.closest('[data-testid="User-Name"]'))) return false;
      const target = new URL(link.href, page);
      return ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(target.hostname) &&
        target.pathname.replace(/\/$/, '').endsWith(`/status/${id}`);
    });
    const post = posts.find((candidate) => matches(candidate, true)) || posts.find((candidate) => matches(candidate, false));
    if (!post) return {kind: 'unavailable', platform};
    const belongsToPost = (element) => element.closest('article') === post &&
      !element.closest(quote);
    const description = Array.from(post.querySelectorAll('[data-testid="tweetText"], [data-testid="twitterArticleRichTextView"]'))
      .filter((element) => visible(element) && belongsToPost(element)).map(text).find(Boolean) || '';
    const author = text(post.querySelector('[data-testid="User-Name"]')).split('\n')[0];
    const title = description.split('\n')[0].slice(0, 100) || (author ? `${author} 的 X 推文` : 'X 推文');
    const photos = mediaOf(post, '[data-testid="tweetPhoto"] img, img[src*="pbs.twimg.com/media/"]', 'images', belongsToPost);
    const videos = mediaOf(post, 'video, video source, a[download][href]', 'videos', belongsToPost);
    const hasVideo = videos.length > 0 || Array.from(post.querySelectorAll('video, [data-testid="videoPlayer"], [data-testid="videoComponent"]'))
      .some(belongsToPost);
    const hints = post.querySelector('[data-testid="tweet-text-show-more-link"]') ? ['可在原页面展开全文后重新读取。'] : [];
    const result = item(id, `https://x.com${match[0]}`, title, description, photos, videos, [], hints);
    result.item.hasVideo = hasVideo;
    return result;
  }

  const id = page.pathname === '/watch' ? page.searchParams.get('v') : page.pathname.match(/^\/shorts\/([\w-]{11})(?:\/|$)/)?.[1];
  if (!/^[\w-]{11}$/.test(id || '')) return {kind: 'unsupported', platform};
  const renderedId = document.querySelector('ytd-watch-flexy[video-id]')?.getAttribute('video-id');
  if (page.pathname === '/watch' && renderedId && renderedId !== id) return {kind: 'unavailable', platform};
  const title = text(document.querySelector('ytd-watch-metadata h1, ytd-reel-video-renderer[is-active] #title, ytm-slim-video-metadata-section h2')) || meta('og:title');
  if (!title || title === 'YouTube') return {kind: 'unavailable', platform};
  const expander = document.querySelector('#description-inline-expander');
  const expanded = expander?.querySelector('#expanded');
  const description = text(visible(expanded) ? expanded : expander) ||
    text(document.querySelector('ytd-reel-video-renderer[is-active] #description')) || meta('og:description');
  const thumbnail = document.querySelector('link[itemprop="thumbnailUrl"]')?.getAttribute('href');
  const preview = [meta('og:image'), thumbnail].map((value) => resource(value, 'images'))
    .find((url) => url && new URL(url).pathname.includes(`/${id}/`));
  const hints = [];
  if (!visible(expanded)) hints.push('简介未展开时只保存页面已经显示的文字。');
  return item(id, `https://www.youtube.com/watch?v=${id}`, title, description,
    [preview || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`], [], [], hints);
}
