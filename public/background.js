const DEFAULT_LIMITS = [
  { site: "instagram.com", limitMinutes: 15, cooldownMinutes: 60 },
  { site: "youtube.com/shorts", limitMinutes: 15, cooldownMinutes: 60 },
];

// onInstalled also fires on every update/reload, so only fill in missing keys
// instead of wiping the user's blocks.
chrome.runtime.onInstalled.addListener(() => {
  console.log("Smart Website Blocker installed ✅");
  chrome.storage.local.get(["blockedSites", "limitedSites", "siteUsage"], (r) => {
    const init = {};
    if (!Array.isArray(r.blockedSites)) init.blockedSites = [];
    if (!Array.isArray(r.limitedSites)) init.limitedSites = DEFAULT_LIMITS;
    if (!r.siteUsage) init.siteUsage = {};
    if (Object.keys(init).length) chrome.storage.local.set(init);
  });
});

// Helper function to check and inject script
function checkAndInject(tabId, url) {
  if (!url) return;

  chrome.storage.local.get(["blockedSites", "limitedSites"], (result) => {
    const watched = [...(result.blockedSites || []), ...(result.limitedSites || [])];
    // Check if the site is in our block or time-limit lists
    const isMatched = watched.some((entry) => url.includes(entry.site));

    if (isMatched) {
      // content.js guards against running twice, so this is safe for tabs
      // that already have it from the manifest.
      chrome.scripting
        .executeScript({ target: { tabId }, files: ["content.js"] })
        .catch(() => {});

      // Also send a message in case the script is already there
      chrome.tabs.sendMessage(tabId, { action: "RECHECK_URL", url }).catch(() => {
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
