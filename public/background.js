chrome.runtime.onInstalled.addListener(() => {
  console.log("Smart Website Blocker installed ✅");
  chrome.storage.local.set({ blockedSites: [] });
});

// Helper function to check and inject script
function checkAndInject(tabId, url) {
  if (!url) return;
  
  chrome.storage.local.get(["blockedSites"], (result) => {
    const blocked = result.blockedSites || [];
    // Check if the site is in our list
    const isMatched = blocked.some(entry => url.includes(entry.site));

    if (isMatched) {
      chrome.scripting.executeScript({
        target: { tabId: tabId },
        files: ["content.js"]
      });
      
      // Also send a message in case the script is already there
      chrome.tabs.sendMessage(tabId, { action: "RECHECK_URL", url: url }).catch(() => {
        // Ignore errors if the tab isn't ready or script isn't loaded yet
      });
    }
  });
}

// 1. Handle standard loads/refreshes
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "complete") {
    checkAndInject(tabId, tab.url);
  }
});

// 2. Handle SPA Routing (YouTube Shorts, IG Reels, etc.)
chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId === 0) { // Only main frame
    checkAndInject(details.tabId, details.url);
  }
});