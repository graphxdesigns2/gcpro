"use strict";

/**
 * GCPro background script.
 *
 * The content script compares a canada.ca page with its other language
 * version. Fetching that page from the content script would be subject to the
 * page's CORS rules, so the fetch happens here, where the extension's host
 * permission applies. The HTML is handed back as text; the content script
 * parses it with DOMParser.
 */

const ALLOWED_URL =
  /^https?:\/\/(?:(?:[a-z0-9-]+\.)*canada\.ca|canada-preview\.adobecqms\.net)(?::\d+)?\//i;
const FETCH_TIMEOUT = 20000;
const LINK_TIMEOUT = 12000;
const TRANSLATE_TIMEOUT = 15000;
const TRANSLATE_MAX_CHARS = 6000;

/**
 * A navigation-like Accept header. Some servers answer a bare wildcard Accept
 * with 406 Not Acceptable, which says nothing about whether the page works in
 * a browser. Asking for HTML first keeps the check closer to a real visit.
 */
const LINK_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

/**
 * Ask the server whether a link resolves. HEAD is enough for most servers; a
 * few reject it, so a plain GET is tried before the link is called broken. The
 * body is cancelled as soon as the headers arrive, so a large PDF is not
 * downloaded just to read its status.
 */
async function checkLink(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LINK_TIMEOUT);

  const request = async (method, mode = "cors") => {
    const response = await fetch(url, {
      method,
      mode,
      credentials: "omit",
      redirect: "follow",
      cache: "no-store",
      headers: { Accept: LINK_ACCEPT },
      signal: controller.signal,
    });
    try {
      await response.body?.cancel();
    } catch {
      // The status is all that is needed; a cancelled body is expected.
    }
    return response;
  };

  // HEAD is enough for most servers; a few reject it, so a plain GET is tried
  // before the link is called broken.
  const attempt = async () => {
    const response = await request("HEAD");
    return response.status >= 400 ? request("GET") : response;
  };

  try {
    const response = await attempt();
    return { ok: true, status: response.status, url: response.url || url };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, error: "timeout", url };
    }

    // Firefox treats host permissions as optional. Without the canada.ca
    // permission, a cross-origin fetch fails the same way a dead host does.
    // A no-cors probe still reaches a live server, so a reachable link is
    // reported as blocked instead of broken.
    try {
      await request("GET", "no-cors");
      return { ok: false, error: "blocked", url };
    } catch {
      // The host did not answer either time. A dropped connection or a TLS
      // hiccup is often transient, so give it one more chance before the link
      // is called broken.
      try {
        await new Promise((resolve) => setTimeout(resolve, 400));
        const response = await attempt();
        return { ok: true, status: response.status, url: response.url || url };
      } catch (retryError) {
        return {
          ok: false,
          error: retryError?.name === "AbortError" ? "timeout" : "network",
          url,
        };
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the user granted an origin pattern to the extension. */
async function permissionGranted(origins) {
  try {
    return Boolean(await browser.permissions?.contains({ origins }));
  } catch {
    return false;
  }
}

/** Whether the user allowed the checker to reach sites outside canada.ca. */
function allSitesGranted() {
  return permissionGranted(["*://*/*"]);
}

/** What the checker may reach, so the page can tell when a grant lands. */
async function linkCheckAccess() {
  const [canada, allSites] = await Promise.all([
    permissionGranted(["*://*.canada.ca/*"]),
    allSitesGranted(),
  ]);
  return { canada, allSites };
}

/**
 * Read a translation response. The two Google endpoints answer differently:
 * `translate_a/t` returns an array of strings, while `translate_a/single`
 * returns `[[["translated", "source", …], …], …]`.
 */
function translationText(data) {
  if (typeof data === "string") return data;
  if (!Array.isArray(data)) return "";

  if (Array.isArray(data[0]) && Array.isArray(data[0][0])) {
    return data[0]
      .map((segment) => (Array.isArray(segment) ? segment[0] || "" : ""))
      .join("");
  }

  return data.map(translationText).join("");
}

/**
 * Translate a batch of newline-separated lines with Google Translate. The
 * content script sends one line per text node and splits the answer back on
 * newlines, so the page's own markup, links and formatting are left in place.
 * This is an opt-in feature: the content script asks for the network and data
 * collection permissions before the first request.
 */
async function translateText(text, from, to) {
  const query = new URLSearchParams({
    client: "dict-chrome-ex",
    sl: from,
    tl: to,
    q: text,
  });
  const attempts = [
    `https://clients5.google.com/translate_a/t?${query}`,
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
      from
    )}&tl=${encodeURIComponent(to)}&dt=t&q=${encodeURIComponent(text)}`,
  ];

  let lastError = "network";
  for (const url of attempts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TRANSLATE_TIMEOUT);

    try {
      const response = await fetch(url, {
        credentials: "omit",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) {
        lastError = `http-${response.status}`;
        continue;
      }

      const translated = translationText(await response.json());
      if (translated) return { ok: true, text: translated };
      lastError = "empty";
    } catch (error) {
      lastError = error?.name === "AbortError" ? "timeout" : "network";
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, error: lastError };
}

browser.runtime.onMessage.addListener((message) => {
  if (message?.type === "gcpro:link-check-access") {
    return linkCheckAccess();
  }

  if (message?.type === "gcpro:check-link") {
    const url = String(message.url || "");
    if (!/^https?:\/\//i.test(url)) {
      return Promise.resolve({ ok: false, error: "unsupported-url" });
    }
    // canada.ca is always allowed; another site needs the all-sites grant.
    return allSitesGranted().then((allSites) => {
      if (!allSites && !ALLOWED_URL.test(url)) {
        return { ok: false, error: "unsupported-url" };
      }
      return checkLink(url);
    });
  }

  if (message?.type === "gcpro:translate") {
    const text = String(message.text || "");
    const from = message.from === "en" ? "en" : "fr";
    const to = message.to === "fr" ? "fr" : "en";
    if (!text.trim() || text.length > TRANSLATE_MAX_CHARS) {
      return Promise.resolve({ ok: false, error: "unsupported-text" });
    }
    return translateText(text, from, to);
  }

  if (message?.type === "gcpro:fetch-json") {
    const url = String(message.url || "");
    if (!ALLOWED_URL.test(url)) {
      return Promise.resolve({ ok: false, error: "unsupported-url" });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);

    // Same credentials rule as fetch-html: preview JSON only answers with
    // the reader's AEM session cookies.
    return fetch(url, {
      credentials: "include",
      redirect: "follow",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          return { ok: false, error: `http-${response.status}` };
        }
        try {
          return { ok: true, json: await response.json() };
        } catch {
          return { ok: false, error: "not-json" };
        }
      })
      .catch((error) => ({
        ok: false,
        error: error?.name === "AbortError" ? "timeout" : "network",
      }))
      .finally(() => clearTimeout(timer));
  }

  if (message?.type !== "gcpro:fetch-html") return;

  const url = String(message.url || "");
  if (!ALLOWED_URL.test(url)) {
    return Promise.resolve({ ok: false, error: "unsupported-url" });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);

  // Preview hosts serve unpublished content only with the reader's AEM
  // session cookies, so the fetch must carry them (the allowed-host check
  // above keeps this to canada.ca and the preview host).
  return fetch(url, {
    credentials: "include",
    redirect: "follow",
    headers: { Accept: LINK_ACCEPT },
    signal: controller.signal,
  })
    .then(async (response) => {
      if (!response.ok) {
        return { ok: false, error: `http-${response.status}` };
      }

      const type = response.headers.get("content-type") || "";
      if (type && !type.includes("text/html")) {
        return { ok: false, error: "not-html" };
      }

      return { ok: true, html: await response.text(), url: response.url || url };
    })
    .catch((error) => ({
      ok: false,
      error: error?.name === "AbortError" ? "timeout" : "network",
    }))
    .finally(() => clearTimeout(timer));
});

// Keep the toolbar badge counting saved pages known to have changed.
try {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !("savedPages" in changes)) return;
    const pages = changes.savedPages.newValue || {};
    const changed = Object.values(pages).filter(
      (entry) => entry?.lastStatus === "changed"
    ).length;
    try {
      browser.action.setBadgeText({
        text: changed ? String(changed) : "",
      });
      browser.action.setBadgeBackgroundColor?.({ color: "#b45309" });
    } catch {
      // Badge API unavailable in this context.
    }
  });
} catch {
  // Storage events unavailable; the popup list still shows statuses.
}
