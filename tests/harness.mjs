import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

/**
 * Test harness: loads the real src/content.js into a jsdom page with a
 * mock of the WebExtension APIs (modelled on demo/mock.js), so feature
 * code runs unmodified. Flights of fancy the page would normally get from
 * Firefox (layout, paint, scroll events) are absent in jsdom — the tests
 * therefore assert on DOM structure and text, not geometry or motion.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const contentScripts = (
  manifest.content_scripts?.[0]?.js || ["src/content.js"]
).map((file) => ({
  file,
  source: readFileSync(join(root, file), "utf8"),
}));

const DEFAULT_SETTINGS = {
  darkMode: false,
  dateAtTop: false,
  redFootnotes: false,
  backToTop: false,
  anchorLinks: false,
  linkChecker: false,
  environmentSwitcher: false,
  pageHealth: false,
  unpublishedChanges: false,
};

export function pageHtml({
  lang = "en",
  title = "Test page - Canada.ca",
  body = "",
  description = "A short description for testing.",
  keywords = "testing, headings",
  creator = "Test Department",
  modified = "",
} = {}) {
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<title>${title}</title>
<meta name="description" content="${description}" />
<meta name="keywords" content="${keywords}" />
<meta name="dcterms.creator" content="${creator}" />
${modified ? `<meta name="dcterms.modified" content="${modified}" />` : ""}
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

/** Poll `check` until it returns truthy or the deadline passes. */
export async function waitFor(check, { timeoutMs = 5000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/**
 * Load a fixture page with the real content script.
 *
 * options:
 *  - html: full page HTML (see pageHtml)
 *  - url: page URL (host drives live/preview decisions)
 *  - settings: initial storage settings (applied before the script runs)
 *  - seedSession: sessionStorage entries to restore before the script runs
 *    (a revisit in the same tab)
 *  - fetchHtml(url) / fetchJson(url): background fetch responders; return
 *    the html string / parsed JSON, or null to fail the fetch.
 *  - failStorageSet: how many storage.local.set calls to reject with a quota
 *    error before accepting writes, to exercise the saved-pages retry.
 */
export async function loadPage({
  html,
  url = "https://www.canada.ca/en/test/page.html",
  settings = {},
  seedSession = {},
  fetchHtml = null,
  fetchJson = null,
  failStorageSet = 0,
} = {}) {
  const dom = new JSDOM(html, {
    url,
    runScripts: "dangerously",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const { document } = window;

  // Small polyfills for APIs jsdom lacks but content paths may touch.
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  window.AbortController ??= AbortController;
  window.crypto ??= globalThis.crypto;
  window.fetch = async () => ({
    ok: false,
    status: 599,
    text: async () => "",
    json: async () => ({}),
  });
  window.HTMLElement.prototype.scrollIntoView ??= () => {};
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.IntersectionObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  const store = { ...DEFAULT_SETTINGS, ...settings };
  const changeListeners = [];
  const writes = [];
  let messageListener = null;

  const emit = (changes) => {
    if (!Object.keys(changes).length) return;
    for (const listener of changeListeners) {
      try {
        listener(changes, "local");
      } catch {
        // Mirror demo/mock.js: a failing listener must not stop the page.
      }
    }
  };

  async function sendMessage(message) {
    if (message?.type === "gcpro:fetch-html") {
      const res = fetchHtml ? await fetchHtml(message.url) : null;
      // A responder may return { html, url } to simulate a redirect.
      const body = res && typeof res === "object" ? res.html : res;
      const finalUrl =
        res && typeof res === "object" && res.url ? res.url : message.url;
      return body == null
        ? { ok: false, error: "http-404" }
        : { ok: true, html: body, url: finalUrl };
    }
    if (message?.type === "gcpro:fetch-json") {
      const json = fetchJson ? await fetchJson(message.url) : null;
      return json == null
        ? { ok: false, error: "http-404" }
        : { ok: true, json };
    }
    if (message?.type === "gcpro:link-check-access") {
      return { canada: true, allSites: true };
    }
    if (message?.type === "gcpro:check-link") {
      return { ok: true, status: 200, url: message.url };
    }
    if (message?.type === "gcpro:translate") {
      return { ok: false, error: "network" };
    }
    return { ok: false, error: "unsupported-url" };
  }

  window.browser = {
    storage: {
      local: {
        get: async (defaults) => ({ ...(defaults || {}), ...store }),
        set: async (values) => {
          if (failStorageSet > 0) {
            failStorageSet -= 1;
            throw new Error("QUOTA_BYTES quota exceeded");
          }
          const changes = {};
          for (const [key, value] of Object.entries(values || {})) {
            changes[key] = { oldValue: store[key], newValue: value };
            store[key] = value;
          }
          writes.push(changes);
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
      sendMessage,
    },
    permissions: {
      request: async () => true,
    },
  };

  for (const [key, value] of Object.entries(seedSession)) {
    try {
      window.sessionStorage.setItem(key, value);
    } catch {
      // Seeding is best-effort, like the cache itself.
    }
  }

  // Inline <script> elements share one global lexical scope, the way the
  // manifest's content_scripts files share one in Firefox. Separate
  // window.eval calls do not, so this keeps the harness faithful to the
  // real multi-file load order.
  for (const { file, source } of contentScripts) {
    const script = document.createElement("script");
    script.dataset.gcproSource = file;
    script.textContent = source;
    (document.head || document.documentElement).append(script);
  }

  return {
    window,
    document,
    dom,
    settings: store,
    /** Each successful storage.local.set payload, in order. */
    writes,
    /** Snapshot sessionStorage, e.g. to replay a revisit in the same tab. */
    sessionEntries() {
      const entries = {};
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const key = window.sessionStorage.key(i);
        entries[key] = window.sessionStorage.getItem(key);
      }
      return entries;
    },
    /** Change a setting the way the popup would (storage write + event). */
    async setSetting(key, value) {
      await window.browser.storage.local.set({ [key]: value });
    },
    /** Deliver a runtime message the way the popup/background would. */
    sendRuntimeMessage(message) {
      if (typeof messageListener !== "function") {
        throw new Error("content script registered no runtime listener");
      }
      return messageListener(message);
    },
    close() {
      dom.window.close();
    },
  };
}
