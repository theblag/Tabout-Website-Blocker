// TabOut content script.
// Runs on every page. It shows the block overlay, honours "use for 5 min"
// passes, and counts focused time on time-limited sites (e.g. instagram.com),
// locking the site once the limit is reached.
//
// background.js may inject this file a second time into tabs that were open
// before the extension loaded, so guard against running twice (two copies
// would count usage twice).
(() => {
  // A copy left behind by an extension reload is orphaned (its chrome APIs are
  // dead), so only bail out if the existing copy is still alive.
  if (window.__taboutContent?.alive()) return;

  const OVERLAY_ID = "smart-blocker-overlay";
  const PILL_ID = "tabout-timer-pill";
  const WARNING_MS = 2 * 60 * 1000; // warn 2 min before a lock (13 min into 15)
  const TICK_MS = 1000;
  const MAX_TICK_GAP_MS = 5000; // ignore gaps from sleep / throttled timers

  let state = { blockedSites: [], limitedSites: [], siteUsage: {} };
  let lastTick = Date.now();
  let dismissedPillKey = null;
  let timer = null;

  const alive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };

  window.__taboutContent = { alive };

  const formatMs = (ms) => {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  };

  const isActivelyViewed = () =>
    document.visibilityState === "visible" && document.hasFocus();

  // ---------- Block overlay ----------

  function showOverlay(entry, now) {
    let overlay = document.getElementById(OVERLAY_ID);
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = OVERLAY_ID;
      overlay.style.cssText = `
        position: fixed;
        top: 0; left: 0;
        height: 100vh; width: 100vw;
        background-image: url('${chrome.runtime.getURL("blocked-bg.jpg")}');
        background-size: cover;
        background-position: center;
        background-repeat: no-repeat;
        z-index: 2147483647;
        margin: 0; padding: 0;
      `;
      document.documentElement.appendChild(overlay);
      if (document.body) document.body.style.overflow = "hidden";
    }

    // Auto-locks (from a time limit) get a caption saying why and for how long.
    let caption = overlay.querySelector("[data-tabout-caption]");
    if (entry.auto) {
      if (!caption) {
        caption = document.createElement("div");
        caption.setAttribute("data-tabout-caption", "");
        caption.style.cssText = `
          position: absolute; left: 50%; bottom: 48px; transform: translateX(-50%);
          padding: 14px 22px; border-radius: 14px;
          background: rgba(0,0,0,0.72); color: #fff; text-align: center;
          font: 500 16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
          max-width: calc(100vw - 32px); box-sizing: border-box;
        `;
        overlay.appendChild(caption);
      }
      const minutes = entry.limitMinutes ? `${entry.limitMinutes} minutes` : "time";
      caption.textContent = `Your ${minutes} on ${entry.site} are up. It unlocks in ${formatMs(entry.expiresAt - now)}.`;
    } else if (caption) {
      caption.remove();
    }
  }

  function removeOverlay() {
    const overlay = document.getElementById(OVERLAY_ID);
    if (overlay) {
      overlay.remove();
      if (document.body) document.body.style.overflow = "auto";
    }
  }

  // Shorts / reels keep playing under the overlay, so stop them.
  function pauseMedia() {
    document.querySelectorAll("video, audio").forEach((m) => {
      if (!m.paused) m.pause();
    });
  }

  // ---------- Countdown pill ----------

  function renderPill(pill) {
    let host = document.getElementById(PILL_ID);

    if (!pill || pill.key === dismissedPillKey) {
      if (!pill) dismissedPillKey = null;
      if (host) host.remove();
      return;
    }

    if (!host) {
      host = document.createElement("div");
      host.id = PILL_ID;
      host.style.cssText = "position: fixed; top: 16px; right: 16px; z-index: 2147483646;";
      const root = host.attachShadow({ mode: "open" });
      root.innerHTML = `
        <style>
          .pill {
            display: flex; align-items: center; gap: 10px;
            padding: 10px 12px 10px 16px; border-radius: 999px;
            background: rgba(17,17,17,0.92); color: #fff;
            font: 500 14px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
            box-shadow: 0 6px 24px rgba(0,0,0,0.35);
            border: 1px solid rgba(236,72,153,0.55);
            transition: border-color 0.2s, background 0.2s;
          }
          .pill.urgent { border-color: #f97316; background: rgba(124,45,18,0.95); }
          .time { font-variant-numeric: tabular-nums; font-weight: 700; }
          button {
            all: unset; cursor: pointer; width: 22px; height: 22px; border-radius: 50%;
            display: grid; place-items: center; color: #bbb; font-size: 16px;
          }
          button:hover { background: rgba(255,255,255,0.12); color: #fff; }
        </style>
        <div class="pill" part="pill">
          <span class="label"></span><span class="time"></span>
          <button title="Hide" aria-label="Hide">×</button>
        </div>`;
      root.querySelector("button").addEventListener("click", () => {
        dismissedPillKey = host.dataset.key;
        host.remove();
      });
      document.documentElement.appendChild(host);
    }

    host.dataset.key = pill.key;
    const root = host.shadowRoot;
    root.querySelector(".label").textContent = pill.label;
    root.querySelector(".time").textContent = formatMs(pill.remaining);
    root.querySelector(".pill").classList.toggle("urgent", pill.remaining <= 60 * 1000);
  }

  // ---------- Main evaluation ----------

  function lockSite(limit, now) {
    const lockMs = limit.cooldownMinutes * 60 * 1000;
    const existing = state.blockedSites.find((e) => e.site === limit.site);
    const lockEntry = {
      site: limit.site,
      // never shorten a longer block the user set manually
      expiresAt: Math.max(existing?.expiresAt || 0, now + lockMs),
      auto: true,
      limitMinutes: limit.limitMinutes,
    };
    state.blockedSites = [...state.blockedSites.filter((e) => e.site !== limit.site), lockEntry];
    state.siteUsage = { ...state.siteUsage, [limit.site]: { usedMs: 0, lastActive: now } };
    chrome.storage.local.set({ blockedSites: state.blockedSites, siteUsage: state.siteUsage });
    return lockEntry;
  }

  // elapsedMs > 0 means "add this much focused time to the current limit".
  function evaluate(elapsedMs = 0) {
    if (!alive()) return;
    const now = Date.now();
    const url = window.location.href;

    const blockEntry = state.blockedSites.find((e) => url.includes(e.site) && e.expiresAt > now);
    const passActive = !!blockEntry && blockEntry.allowUntil > now;

    if (blockEntry && !passActive) {
      showOverlay(blockEntry, now);
      renderPill(null);
      pauseMedia();
      return;
    }
    removeOverlay();

    const pills = [];

    if (passActive) {
      pills.push({
        key: `pass:${blockEntry.site}:${blockEntry.allowUntil}`,
        label: `${blockEntry.site} pass ends in`,
        remaining: blockEntry.allowUntil - now,
      });
    }

    // Time limits don't count while a 5-minute pass is running; the pass has its own timer.
    const limit = passActive ? null : state.limitedSites.find((l) => url.includes(l.site));
    if (limit) {
      const limitMs = limit.limitMinutes * 60 * 1000;
      const lockMs = limit.cooldownMinutes * 60 * 1000;
      const usage = state.siteUsage[limit.site] || { usedMs: 0, lastActive: 0 };
      // A break at least as long as the lock duration starts a fresh session.
      let usedMs = usage.lastActive && now - usage.lastActive >= lockMs ? 0 : usage.usedMs;

      if (elapsedMs > 0 && isActivelyViewed()) {
        usedMs += elapsedMs;
        if (usedMs >= limitMs) {
          const lockEntry = lockSite(limit, now);
          showOverlay(lockEntry, now);
          renderPill(null);
          pauseMedia();
          return;
        }
        state.siteUsage = { ...state.siteUsage, [limit.site]: { usedMs, lastActive: now } };
        chrome.storage.local.set({ siteUsage: state.siteUsage });
      }

      if (limitMs - usedMs <= WARNING_MS) {
        pills.push({
          key: `limit:${limit.site}`,
          label: `${limit.site} locks in`,
          remaining: limitMs - usedMs,
        });
      }
    }

    pills.sort((a, b) => a.remaining - b.remaining);
    renderPill(pills[0] || null);
  }

  function tick() {
    if (!alive()) {
      // Extension was reloaded or removed; this copy is orphaned.
      clearInterval(timer);
      renderPill(null);
      return;
    }
    const now = Date.now();
    const elapsed = now - lastTick;
    lastTick = now;
    evaluate(elapsed > 0 && elapsed <= MAX_TICK_GAP_MS ? elapsed : 0);
  }

  function loadState() {
    chrome.storage.local.get(["blockedSites", "limitedSites", "siteUsage"], (r) => {
      state = {
        blockedSites: r.blockedSites || [],
        limitedSites: r.limitedSites || [],
        siteUsage: r.siteUsage || {},
      };
      evaluate();
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    for (const key of ["blockedSites", "limitedSites", "siteUsage"]) {
      if (changes[key]) state[key] = changes[key].newValue || (key === "siteUsage" ? {} : []);
    }
    evaluate();
  });

  // background.js pings on SPA navigation; the 1s tick also catches URL changes.
  chrome.runtime.onMessage.addListener((request) => {
    if (request.action === "RECHECK_URL") evaluate();
  });
  window.addEventListener("popstate", () => evaluate());
  document.addEventListener("visibilitychange", () => {
    lastTick = Date.now();
    evaluate();
  });

  loadState();
  timer = setInterval(tick, TICK_MS);
})();
