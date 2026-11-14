// The toolbar icon opens Cloak in a full tab (side-by-side view). If it is already open, focus it.
// runtime.getContexts needs no "tabs" permission and only ever returns this extension's own pages.
const PAGE = chrome.runtime.getURL("panel.html");

async function openCloak() {
  const [ctx] = await chrome.runtime.getContexts({ contextTypes: ["TAB"], documentUrls: [PAGE] });
  if (ctx && ctx.tabId >= 0) {
    await chrome.tabs.update(ctx.tabId, { active: true });
    if (ctx.windowId >= 0) await chrome.windows.update(ctx.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: PAGE });
  }
}

chrome.action.onClicked.addListener(() => { openCloak().catch(() => chrome.tabs.create({ url: PAGE })); });
chrome.runtime.onInstalled.addListener((d) => { if (d.reason === "install") openCloak(); });
