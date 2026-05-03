function performBlockCheck() {
  chrome.storage.local.get(["blockedSites"], (result) => {
    const entries = result.blockedSites || [];
    const now = Date.now();
    const currentUrl = window.location.href;
    const bgImage = chrome.runtime.getURL("blocked-bg.jpg");

    const isBlocked = entries.some(entry => {
      return currentUrl.includes(entry.site) && entry.expiresAt > now;
    });

    const existingOverlay = document.getElementById("smart-blocker-overlay");

    if (isBlocked) {
      // Create the block overlay if it doesn't exist
      if (!document.getElementById("smart-blocker-overlay")) {
        const overlay = document.createElement("div");
        overlay.id = "smart-blocker-overlay";
        overlay.style.cssText = `
          position: fixed;
          top: 0; left: 0;
          height: 100vh; width: 100vw;
          background-image: url('${bgImage}');
          background-size: cover;
          background-position: center;
          background-repeat: no-repeat;
          z-index: 2147483647;
          margin: 0; padding: 0;
        `;
        document.documentElement.appendChild(overlay);

        document.body.style.overflow = "hidden";
      }
    } else {
      // Logic: If it's NOT blocked, make sure the overlay is removed
      if (existingOverlay) {
        existingOverlay.remove();
        document.body.style.overflow = "auto"; // Re-enable scrolling
      }
    }
  });
}

// Listen for messages from background.js
chrome.runtime.onMessage.addListener((request) => {
  if (request.action === "RECHECK_URL") {
    performBlockCheck();
  }
});

// Listen for back/forward navigation
window.addEventListener("popstate", () => {
  performBlockCheck();
});

// Run immediately on script injection
performBlockCheck();