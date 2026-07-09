// Notifies the content script when a tab's URL changes without a full page
// load (SPA navigations via history.pushState), so notes for the new page
// key can be rendered.
// Screenshot capture for note attachments. Runs here because content
// scripts cannot call captureVisibleTab.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "capture-tab") {
    chrome.tabs.captureVisibleTab(sender.tab?.windowId, { format: "png" }, (dataUrl) => {
      sendResponse({ dataUrl, error: chrome.runtime.lastError?.message });
    });
    return true; // async sendResponse
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    chrome.tabs.sendMessage(tabId, { type: "url-changed", url: changeInfo.url }).catch(() => {
      // No content script in this tab (chrome:// pages, PDF viewer, etc.) — ignore.
    });
  }
});
