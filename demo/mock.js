"use strict";

/**
 * Demo harness.
 *
 * src/content.js is written for a Firefox content script: it reads settings
 * from browser.storage and asks browser.runtime for link checks and the other
 * language page. This file stands in for those APIs on an ordinary web page,
 * so the demo runs the real feature code rather than a copy of it.
 *
 * Link results are simulated. Compare reads the French sample over HTTP.
 */
(() => {
  const DEFAULTS = {
    darkMode: false,
    dateAtTop: false,
    redFootnotes: false,
    backToTop: false,
    anchorLinks: false,
    linkChecker: false,
    environmentSwitcher: false,
    pageHealth: false,
  };

  const store = { ...DEFAULTS };
  const changeListeners = [];
  let messageListener = null;

  function emit(changes) {
    if (!Object.keys(changes).length) return;
    for (const listener of changeListeners) {
      try {
        listener(changes, "local");
      } catch {
        // A listener failing should not stop the demo.
      }
    }
  }

  /** Keep the demo control panel in step with programmatic changes. */
  function announce(key, value) {
    window.dispatchEvent(
      new CustomEvent("gcpro:demo-change", { detail: { key, value } })
    );
  }

  /** Simulated background link check: path names pick the demo result. */
  function checkLink(raw) {
    return new Promise((resolve) => {
      window.setTimeout(() => {
        let url;
        try {
          url = new URL(String(raw), location.href);
        } catch {
          resolve({ ok: false, error: "unsupported-url" });
          return;
        }

        const path = url.pathname.toLowerCase();
        if (path.includes("missing")) {
          resolve({ ok: true, status: 404, url: url.href });
        } else if (path.includes("blocked")) {
          resolve({ ok: true, status: 403, url: url.href });
        } else if (path.includes("timeout")) {
          resolve({ ok: false, error: "timeout", url: url.href });
        } else {
          resolve({ ok: true, status: 200, url: url.href });
        }
      }, 180);
    });
  }

  /** The demo only fetches same-origin sample pages (plus the simulated
      preview host the sync example intercepts). */
  async function fetchHtml(raw) {
    try {
      const url = new URL(String(raw), location.href);
      if (
        url.origin !== location.origin &&
        url.hostname !== "canada-preview.adobecqms.net"
      ) {
        return { ok: false, error: "unsupported-url" };
      }
      const response = await fetch(url.href, { cache: "no-store" });
      if (!response.ok) {
        return { ok: false, error: `http-${response.status}` };
      }
      return {
        ok: true,
        html: await response.text(),
        url: response.url || url.href,
      };
    } catch {
      return { ok: false, error: "network" };
    }
  }

  window.browser = {
    storage: {
      local: {
        get: async (defaults) => ({ ...(defaults || {}), ...store }),
        set: async (values) => {
          const changes = {};
          for (const [key, value] of Object.entries(values || {})) {
            changes[key] = { oldValue: store[key], newValue: value };
            store[key] = value;
          }
          emit(changes);
        },
      },
      onChanged: {
        addListener: (listener) => changeListeners.push(listener),
      },
    },
    runtime: {
      onMessage: {
        addListener: (listener) => {
          messageListener = listener;
        },
      },
      sendMessage: async (message) => {
        if (message?.type === "gcpro:link-check-access") {
          return { canada: true, allSites: true };
        }
        if (message?.type === "gcpro:check-link") {
          return checkLink(message.url);
        }
        if (message?.type === "gcpro:fetch-json") {
          try {
            const response = await fetch(message.url, { credentials: "include" });
            if (!response.ok) return { ok: false, error: `http-${response.status}` };
            return { ok: true, json: await response.json() };
          } catch {
            return { ok: false, error: "network" };
          }
        }
        if (message?.type === "gcpro:fetch-html") {
          return fetchHtml(message.url);
        }
        return { ok: false, error: "unsupported-url" };
      },
    },
  };

  window.GCProDemo = {
    DEFAULTS,

    get settings() {
      return { ...store };
    },

    set(key, value) {
      if (!(key in DEFAULTS) || store[key] === value) return;
      const changes = { [key]: { oldValue: store[key], newValue: value } };
      store[key] = value;
      announce(key, value);
      emit(changes);
    },

    reset() {
      const changes = {};
      for (const key of Object.keys(DEFAULTS)) {
        if (store[key]) changes[key] = { oldValue: store[key], newValue: false };
        store[key] = false;
        announce(key, false);
      }
      emit(changes);
    },

    compare() {
      if (typeof messageListener !== "function") return false;
      messageListener({ type: "gcpro:compare" });
      return true;
    },
  };
})();
