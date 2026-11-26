// The toolbar icon opens Cloak in a full tab (side-by-side view). If it is already open, focus it.
// runtime.getContexts needs no "tabs" permission and only ever returns this extension's own pages.
const PAGE = chrome.runtime.getURL("panel.html");
const MENU = "cloak-hide-selection";

async function openCloak() {
  // a Cloak tab opened for one chat has "?chat=…" after the address: it counts too
  const ctx = (await chrome.runtime.getContexts({ contextTypes: ["TAB"] })).find((c) => String(c.documentUrl).split(/[?#]/)[0] === PAGE);
  if (ctx && ctx.tabId >= 0) {
    await chrome.tabs.update(ctx.tabId, { active: true });
    if (ctx.windowId >= 0) await chrome.windows.update(ctx.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: PAGE });
  }
}

chrome.action.onClicked.addListener(() => { openCloak().catch(() => chrome.tabs.create({ url: PAGE })); });
chrome.runtime.onInstalled.addListener((d) => {
  chrome.contextMenus.create({ id: MENU, title: "Hide private data with Cloak", contexts: ["selection"] }, () => void chrome.runtime.lastError);
  if (d.reason === "install") openCloak();
});

// Right-click on selected text in any page -> Cloak opens with that text in step 1.
// The selection with its line breaks, read from the page (allowed by this click through activeTab). Chrome's own
// copy (selectionText) joins all lines into one, so it is only the fallback (chrome:// pages, other-origin frames).
async function selectedText(info, tab) {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [info.frameId ?? 0] }, func: () => getSelection().toString() });
    if (typeof r?.result === "string" && r.result.trim()) return r.result;
  } catch { /* not allowed on this page: use Chrome's copy */ }
  return info.selectionText || "";
}
const hostOf = (url) => { try { return new URL(url).hostname || ""; } catch { return ""; } };
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU) return;
  const text = await selectedText(info, tab);
  if (!text.trim()) return;
  // storage.session lives in memory only (gone when Chrome closes); Cloak takes the text once and deletes it
  await chrome.storage.session.set({ incoming: { text, from: hostOf(tab?.url), at: Date.now() } });
  await openCloak().catch(() => chrome.tabs.create({ url: PAGE }));
  chrome.runtime.sendMessage({ type: "cloak:incoming" }).catch(() => {}); // an open Cloak tab picks it up now
});
