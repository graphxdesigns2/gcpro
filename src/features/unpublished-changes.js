"use strict";

/**
 * "Live / preview sync" chip: compares the live and preview copies of the
 * page (using the block diff from saved-pages.js) and shows whether they
 * match.
 */

/* --------------------------------------------------- unpublished changes */

/**
 * “Live / preview sync” status chip: a small bottom-right plate that always
 * shows whether this page is in sync between live and preview. Both
 * versions' main-content blocks are compared (the same block diff the
 * saved-pages feature uses): any added, removed or modified block on
 * preview marks the page un-synced. Dates from `jcr:content.json` are
 * the fallback when a page fetch fails, and they still supply the
 * hover tooltip. The true workflow state lives only on the author
 * server, so this is a proxy: preview only updates when someone
 * activates to preview, and author-only drafts never appear. When
 * neither comparison can be made, no chip is shown rather than a
 * wrong one.
 */
let unpubEnabled = false;
let unpubChipEl = null;
let unpubInFlight = null;

/**
 * Per-tab sync cache. Fetching both copies of the page on every visit is
 * the expensive part of the check (two full HTML downloads); the AEM
 * JSON is cheap and always answers with the authoritative edit stamps.
 * So a visit re-fetches only the JSON and reuses cached HTML when both
 * stamps still match. Content scripts reload on every navigation, so the
 * cache has to live in sessionStorage to survive back-and-forth visits;
 * it is tab-scoped and optional — any failure just falls back to fetching.
 */
const UNPUB_CACHE_PREFIX = "gcpro-sync:";
const UNPUB_CACHE_LIMIT = 6;
const UNPUB_CACHE_MAX_CHARS = 2_000_000;

function readUnpubCache(path) {
  try {
    const raw = sessionStorage.getItem(UNPUB_CACHE_PREFIX + path);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (
      entry?.v !== 1 ||
      typeof entry.liveHtml !== "string" ||
      typeof entry.previewHtml !== "string" ||
      !Number.isFinite(entry.liveStamp) ||
      !Number.isFinite(entry.previewStamp)
    ) {
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

function writeUnpubCache(path, entry) {
  try {
    if (entry.liveHtml.length + entry.previewHtml.length > UNPUB_CACHE_MAX_CHARS) {
      return;
    }
    const entries = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(UNPUB_CACHE_PREFIX)) continue;
      let at = 0;
      try {
        at = Number(JSON.parse(sessionStorage.getItem(key))?.at) || 0;
      } catch {
        // Unreadable entries are the oldest: drop them first.
      }
      entries.push({ key, at });
    }
    entries.sort((a, b) => a.at - b.at);
    while (entries.length >= UNPUB_CACHE_LIMIT) {
      sessionStorage.removeItem(entries.shift().key);
    }
    sessionStorage.setItem(
      UNPUB_CACHE_PREFIX + path,
      JSON.stringify({ v: 1, at: Date.now(), ...entry })
    );
  } catch {
    // Storage may be unavailable or full; the cache is optional.
  }
}

function parseAemDate(value) {
  if (typeof value !== "string" || !value.trim()) return NaN;
  const parsed = Date.parse(value);
  if (Number.isFinite(parsed)) return parsed;

  // Fallback for the AEM format ("Mon Jul 28 2025 14:41:18 GMT-0400") on
  // engines whose Date.parse rejects it. Groups: weekday, month name,
  // day, year, hour, minute, second, offset sign/hours/minutes.
  const match = value.match(
    /(\w{3})\s+(\w{3})\s+(\d{1,2})\s+(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s+GMT([+-])(\d{2})(\d{2})/
  );
  if (!match) return NaN;
  const months = {
    Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
    Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
  };
  const month = months[match[2]];
  if (month == null) return NaN;
  const offsetMinutes =
    (match[8] === "-" ? -1 : 1) * (Number(match[9]) * 60 + Number(match[10]));
  return (
    Date.UTC(
      Number(match[4]),
      month,
      Number(match[3]),
      Number(match[5]),
      Number(match[6]),
      Number(match[7])
    ) -
    offsetMinutes * 60000
  );
}

async function fetchAemJsonDirect(url, timeoutMs = 8000) {
  try {
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await fetch(url, {
        credentials: "include",
        cache: "no-store",
        signal: controller?.signal,
      });
      if (!response.ok) return null;
      return await response.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/**
 * Fetch an AEM JSON endpoint. The background script is tried first: it
 * carries the reader's AEM session cookies across hosts (preview JSON
 * does not answer anonymous cross-origin fetches from the live host).
 * A direct fetch is the fallback when the background is unavailable.
 * A definitive background answer (HTTP error, timeout, not JSON) is
 * trusted as-is rather than retried direct.
 */
async function fetchAemJson(url) {
  try {
    const response = await browser.runtime.sendMessage({
      type: "gcpro:fetch-json",
      url,
    });
    if (response?.ok) return response.json || null;
    if (response && response.ok === false && response.error !== "unsupported-url") {
      return null;
    }
  } catch {
    // Background unavailable (e.g. test harness): fall through.
  }
  return fetchAemJsonDirect(url);
}

function removeUnpubChip() {
  unpubChipEl?.remove();
  unpubChipEl = null;
  // Lets the back-to-top button drop back to the corner (see content.css).
  document.documentElement.classList.remove("gcpro-unpub-shown");
}

function showUnpubChip(state) {
  removeUnpubChip();

  const chip = createEl(
    "div",
    `gcpro-unpub ${state.ahead ? "is-ahead" : "is-synced"}`
  );
  chip.setAttribute("role", "status");
  chip.title = state.detail;

  const dot = createEl("span", "gcpro-unpub-dot");
  dot.setAttribute("aria-hidden", "true");
  const label = state.ahead ? "Out of sync" : "In sync";
  chip.append(dot, createEl("span", "gcpro-unpub-text", label));

  // On preview, the Live button jumps to the published version being
  // compared against. On live there is no button: the chip only states
  // that the two versions are out of sync.
  if (state.ahead && state.isPreview) {
    const open = createEl("button", "gcpro-saved-pill-btn", "Live");
    open.type = "button";
    open.title = "Open the published (live) version";
    open.addEventListener("click", () => {
      window.open(state.otherHref, "_blank", "noopener,noreferrer");
    });
    chip.append(open);
  }

  document.body.append(chip);
  unpubChipEl = chip;
  document.documentElement.classList.add("gcpro-unpub-shown");
}

/**
 * Fetch a full page's HTML, preferring the background script (which
 * carries AEM session cookies to the preview host). A definitive
 * background failure (HTTP error, timeout) is trusted; a direct fetch
 * is the fallback when the background is unavailable.
 */
async function fetchPageHtml(url) {
  try {
    const response = await browser.runtime.sendMessage({
      type: "gcpro:fetch-html",
      url,
    });
    if (response?.ok) return response.html || null;
    if (response && response.ok === false && response.error !== "unsupported-url") {
      return null;
    }
  } catch {
    // Background unavailable (e.g. test harness): fall through.
  }
  try {
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const response = await fetch(url, {
        credentials: "include",
        cache: "no-store",
        signal: controller?.signal,
      });
      return response.ok ? await response.text() : null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/** Comparable main-content blocks of a parsed document (tag + text). */
function blocksFromDoc(doc) {
  const root = contentRoot(doc);
  const outline = collectOutline(root);
  const blocks = [];
  const push = (tag, text) => {
    const cleaned = (text || "").replace(/\s+/g, " ").trim();
    if (!cleaned && tag !== "img") return;
    blocks.push({ t: tag, text: cleaned });
  };

  for (const section of outline) {
    const headingNode = section.headingNode;
    if (headingNode && !headingNode.closest(".pagedetails")) {
      push(`h${Math.max(1, section.level)}`, section.heading);
    }
    for (const block of section.blocks) {
      if (block.closest?.(".pagedetails")) continue;
      const text =
        block.tagName === "IMG"
          ? block.getAttribute("alt") || ""
          : blockOwnText(block) || block.textContent || "";
      push(block.tagName.toLowerCase(), text);
    }
  }
  return blocks;
}

function checkUnpublishedChanges() {
  if (unpubInFlight) return unpubInFlight;

  unpubInFlight = (async () => {
    try {
      if (!unpubEnabled) return;
      if (/\.json($|\?)/.test(location.pathname)) return;

      const path = location.pathname.replace(/\.html$/i, "");
      // On Canada hosts the live copy always lives on www.canada.ca; off
      // them (local test pages) the current host is the live copy.
      const onCanadaHosts =
        isEnvPreviewHost(location.hostname) ||
        /(^|\.)canada\.ca$/.test(location.hostname);
      const liveHost = onCanadaHosts ? "www.canada.ca" : location.hostname;
      const liveJsonUrl = new URL(`${path}/jcr:content.json`, location.href);
      liveJsonUrl.protocol = "https:";
      liveJsonUrl.hostname = liveHost;
      const previewJsonUrl = new URL(`${path}/jcr:content.json`, location.href);
      previewJsonUrl.protocol = "https:";
      previewJsonUrl.hostname = ENV_PREVIEW_HOST;
      const livePageUrl = new URL(location.href);
      livePageUrl.protocol = "https:";
      livePageUrl.hostname = liveHost;
      const previewPageUrl = new URL(location.href);
      previewPageUrl.protocol = "https:";
      previewPageUrl.hostname = ENV_PREVIEW_HOST;

      const cached = readUnpubCache(path);
      let liveHtml = null;
      let previewHtml = null;
      let live = null;
      let preview = null;
      let jsonFetched = false;

      if (cached) {
        // Validate the cached copy with the cheap JSON before trusting it.
        [live, preview] = await Promise.all([
          fetchAemJson(liveJsonUrl.href),
          fetchAemJson(previewJsonUrl.href),
        ]);
        jsonFetched = true;
        if (!unpubEnabled) return;
        const liveStamp =
          parseAemDate(live?.gcLastPublished) ||
          parseAemDate(live?.["cq:lastModified"]);
        const previewStamp = parseAemDate(preview?.["cq:lastModified"]);
        if (
          Number.isFinite(liveStamp) &&
          Number.isFinite(previewStamp) &&
          liveStamp === cached.liveStamp &&
          previewStamp === cached.previewStamp
        ) {
          liveHtml = cached.liveHtml;
          previewHtml = cached.previewHtml;
        }
      }

      if (liveHtml == null || previewHtml == null) {
        const [lh, ph, lj, pj] = await Promise.all([
          fetchPageHtml(livePageUrl.href),
          fetchPageHtml(previewPageUrl.href),
          jsonFetched ? live : fetchAemJson(liveJsonUrl.href),
          jsonFetched ? preview : fetchAemJson(previewJsonUrl.href),
        ]);
        liveHtml = lh;
        previewHtml = ph;
        live = lj;
        preview = pj;
      }
      if (!unpubEnabled) return;

      const livePublished =
        parseAemDate(live?.gcLastPublished) || parseAemDate(live?.["cq:lastModified"]);
      const previewModified = parseAemDate(preview?.["cq:lastModified"]);
      if (
        liveHtml &&
        previewHtml &&
        Number.isFinite(livePublished) &&
        Number.isFinite(previewModified)
      ) {
        // Store the stamps with the HTML so the next visit can tell whether
        // this copy is still current without downloading both pages again.
        writeUnpubCache(path, {
          liveHtml,
          previewHtml,
          liveStamp: livePublished,
          previewStamp: previewModified,
        });
      }
      const format = (stamp) =>
        new Date(stamp).toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        });
      const dateDetail =
        Number.isFinite(livePublished) && Number.isFinite(previewModified)
          ? `Live published ${format(livePublished)}; preview last edited ${format(previewModified)}.`
          : "";

      let ahead = null;
      let detail = "";
      if (liveHtml && previewHtml) {
        const parser = new DOMParser();
        const liveBlocks = blocksFromDoc(
          parser.parseFromString(liveHtml, "text/html")
        );
        const previewBlocks = blocksFromDoc(
          parser.parseFromString(previewHtml, "text/html")
        );
        const diff = diffSavedBlocks(liveBlocks, previewBlocks);
        const total =
          diff.added.length + diff.removed.length + diff.modified.length;
        ahead = total > 0;
        detail = ahead
          ? `Preview differs from live: ${diff.added.length} added, ${diff.removed.length} removed, ${diff.modified.length} modified. ${dateDetail}`
          : `Preview content matches live. ${dateDetail}`;
      } else if (Number.isFinite(livePublished) && Number.isFinite(previewModified)) {
        // Page fetches failed: fall back to the date comparison.
        ahead = previewModified > livePublished;
        detail = ahead
          ? `Preview last edited ${format(previewModified)} — after the live page was published ${format(livePublished)}.`
          : `Preview matches the live page (live published ${format(livePublished)}, preview last edited ${format(previewModified)}).`;
      }
      if (ahead === null) {
        removeUnpubChip();
        return;
      }

      const isPreview = isEnvPreviewHost(location.hostname);
      showUnpubChip({
        ahead,
        detail: detail.trim(),
        isPreview,
        otherHref: isPreview ? livePageUrl.href : previewPageUrl.href,
      });
    } catch {
      // Best-effort: no chip beats a wrong chip.
      removeUnpubChip();
    } finally {
      unpubInFlight = null;
    }
  })();

  return unpubInFlight;
}

function applyUnpublishedChanges(enabled) {
  unpubEnabled = Boolean(enabled);
  if (!unpubEnabled) {
    removeUnpubChip();
    return;
  }
  checkUnpublishedChanges();
}

