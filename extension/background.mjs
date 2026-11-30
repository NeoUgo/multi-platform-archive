chrome.action.onClicked.addListener(async (tab) => {
  const url = new URL(chrome.runtime.getURL('collect.html'));
  if (Number.isInteger(tab.id)) url.searchParams.set('from', String(tab.id));
  await chrome.tabs.create({url: url.href});
});

const ownerKey = (id) => `archive-batch:${id}`;

async function closeBatch(owner) {
  const key = ownerKey(owner);
  const {[key]: worker} = await chrome.storage.session.get(key);
  if (!Number.isInteger(worker)) return;
  await chrome.storage.session.remove(key);
  await chrome.tabs.remove(worker).catch(() => {});
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const owner = sender.tab?.id;
  if (sender.id !== chrome.runtime.id || !Number.isInteger(owner) ||
      sender.url?.split('?')[0] !== chrome.runtime.getURL('collect.html')) return false;
  if (!['start-batch', 'close-batch'].includes(message?.action)) return false;
  (async () => {
    await closeBatch(owner);
    if (message.action === 'close-batch') return {ok: true};
    const worker = await chrome.tabs.create({active: false, openerTabId: owner, url: 'about:blank'});
    try {
      await chrome.storage.session.set({[ownerKey(owner)]: worker.id});
      await chrome.tabs.get(owner);
    } catch (error) {
      await chrome.tabs.remove(worker.id).catch(() => {});
      await chrome.storage.session.remove(ownerKey(owner));
      throw error;
    }
    return {ok: true, id: worker.id};
  })().then(sendResponse, () => sendResponse({ok: false}));
  return true;
});

chrome.tabs.onRemoved.addListener((owner) => {
  closeBatch(owner).catch(() => {});
});
