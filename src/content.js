"use strict";

/**
 * GCPro content script.
 *
 * Most enhancements are pure CSS: the script adds classes to <html> and
 * src/content.css does the work. Six settings touch the page:
 *
 * - "Date modified at top" relocates the page's own date-modified element into
 *   a wrapper at the start of <main>, and puts it back when switched off.
 * - "Back to top" adds a floating button of our own; it is removed again when
 *   switched off.
 * - "Copy anchor links" adds a copy button inside headings that have an id, and
 *   removes it again when switched off.
 * - "Broken link checker" asks the background script about each canada.ca link
 *   in the content and marks the ones that fail; its marks and status pill are
 *   removed again when switched off.
 * - "Environment switcher" adds a movable Live / Preview bar; it is removed
 *   again when switched off.
 * - "Page health" adds a score badge and a checklist panel; both are removed
 *   again when switched off.
 *
 * All six are reversible, and nothing on the page is rewritten.
 */

const DEFAULTS = {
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

/** Setting name -> class added to <html> when that setting is on. */
const ROOT_CLASSES = {
  darkMode: "gcpro-dark",
  dateAtTop: "gcpro-datemod-top",
  redFootnotes: "gcpro-footnotes-red",
};

/** Scroll behaviour for programmatic moves, honouring reduced motion. */
function scrollBehavior() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

/** The arrow, built with DOM calls so no markup is parsed at runtime. */
function createSvg(paths, size) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  for (const d of paths) {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }

  return svg;
}

/** Copy text, falling back to a hidden textarea when the async API is denied. */
async function writeClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through: some builds deny the async API without a permission.
    }
  }

  if (!document.body) return false;

  const previousFocus = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-1000px";
  area.style.left = "-1000px";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();

  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }

  area.remove();
  if (previousFocus instanceof HTMLElement) {
    previousFocus.focus({ preventScroll: true });
  }
  return copied;
}

/** Environment switcher state. */
let envEnabled = false;
let envRoot = null;
let envHandle = null;
let envLiveSwitch = null;
let envPreviewSwitch = null;
let envHighlight = null;
let envMode = /(^|\.)canada-preview\.adobecqms\.net$/i.test(location.hostname)
  ? "preview"
  : "live";
let envDrag = null;

/** Broken-link checker state. */
let linkCheckEnabled = false;
let linkCheckRoot = null;
let linkCheckButton = null;
let linkCheckLabel = null;
let linkCheckProgress = null;
let linkCheckPanel = null;
let linkCheckTitle = null;
let linkCheckList = null;
let linkCheckNote = null;
let linkCheckLive = null;
let linkCheckAnnounced = "";
let linkCheckObserver = null;
let linkCheckScanTimer = 0;
let linkCheckFlashTimer = 0;
let linkCheckFlashNode = null;
let linkCheckToken = 0;
let linkCheckOpen = false;
let linkCheckFinished = false;
let linkCheckAllSites = false;
let linkCheckCanadaAccess = false;
let linkCheckTotal = 0;
let linkCheckActive = 0;
const linkCheckQueue = [];
const linkCheckPending = new Set();
const linkCheckResults = new Map();
const linkCheckAnchors = new Map();
const linkCheckAnchorKeys = new WeakMap();
const linkCheckExternal = new Set();
const linkCheckTitles = new WeakMap();

/**
 * The page's content provider from its AEM author settings (`gcBranch` in the
 * page's `jcr:content` JSON), fetched once per page. It names the branch that
 * publishes the page, where the published `dcterms.creator` meta only names
 * the department.
 */
let healthAuthorProvider = "";
let healthAuthorProviderPromise = null;
let healthAemGuid = "";

/**
 * The content provider from a page's AEM properties JSON: `gcBranch` on
 * Canada.ca pages (the publishing branch, e.g. "HPFB/Food Directorate"), or
 * any nested property whose name carries "provider".
 */
function providerFromAemJson(data) {
  if (!data || typeof data !== "object") return "";

  if (typeof data.gcBranch === "string" && data.gcBranch.trim()) {
    return data.gcBranch.trim().replace(/\s+/g, " ");
  }

  const queue = [data];
  while (queue.length) {
    const node = queue.shift();
    if (!node || typeof node !== "object") continue;
    for (const [key, value] of Object.entries(node)) {
      if (
        typeof value === "string" &&
        value.trim() &&
        /provider/i.test(key)
      ) {
        return value.trim().replace(/\s+/g, " ");
      }
      if (value && typeof value === "object") queue.push(value);
    }
  }

  return "";
}

/**
 * Fetch the page's AEM properties once and rescan with the author-settings
 * provider when it arrives. The published page serves the same JSON at
 * `<page>/jcr:content.json`; where it is not available the meta creator
 * stands in as before.
 */
function fetchAuthorProvider() {
  if (healthAuthorProviderPromise) return healthAuthorProviderPromise;

  healthAuthorProviderPromise = (async () => {
    try {
      const path = location.pathname.replace(/\.html$/i, "");
      const controller =
        typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller
        ? setTimeout(() => controller.abort(), 4000)
        : null;

      let data = null;
      try {
        const response = await fetch(`${path}/jcr:content.json`, {
          credentials: "include",
          cache: "no-store",
          signal: controller?.signal,
        });
        if (response.ok) data = await response.json();
      } finally {
        if (timer) clearTimeout(timer);
      }

      if (typeof data?.gcGuid === "string" && data.gcGuid.trim()) {
        healthAemGuid = data.gcGuid.trim();
      }
      const provider = providerFromAemJson(data);
      if (provider && provider !== healthAuthorProvider) {
        healthAuthorProvider = provider;
        if (healthEnabled) scanPageHealth();
      }
      return provider;
    } catch {
      return "";
    }
  })();

  return healthAuthorProviderPromise;
}


/** Run `fn` as soon as <html> exists, even at document_start. */
function whenDocumentRoot(fn) {
  if (document.documentElement) {
    fn();
    return;
  }
  const observer = new MutationObserver(() => {
    if (!document.documentElement) return;
    observer.disconnect();
    fn();
  });
  observer.observe(document, { childList: true, subtree: true });
}

function apply(settings) {
  const root = document.documentElement;
  if (!root) return;

  for (const [key, className] of Object.entries(ROOT_CLASSES)) {
    root.classList.toggle(className, Boolean(settings[key]));
  }
}

/** Runs when <body> exists, mounting features that need it. */
function onBodyReady() {
  if (topEnabled) mountTopButton();
  if (linkCheckEnabled) startLinkCheck();
  if (envEnabled) mountEnvironmentSwitcher();
  if (healthEnabled) startPageHealth();
}

/* ------------------------------------------------------ environment switcher */

const ENV_POSITION_KEY = "environmentSwitcherPosition";
const ENV_MARGIN = 8;
const ENV_STEP = 16;
const ENV_STEP_LARGE = 40;

const ENV_LIVE_HOST = "www.canada.ca";
const ENV_PREVIEW_HOST = "canada-preview.adobecqms.net";

/* The bar is extension chrome, not page content, so it stays in English on
   French pages too. */
const ENV_LABELS = Object.freeze({
  title: "Environment",
  live: "Live",
  preview: "Preview",
  move: "Move environment switcher",
});

/** A grip of six dots, used as the drag handle. */
function createGripIcon() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  for (const [cx, cy] of [
    [6, 4],
    [10, 4],
    [6, 8],
    [10, 8],
    [6, 12],
    [10, 12],
  ]) {
    const dot = document.createElementNS(NS, "circle");
    dot.setAttribute("cx", String(cx));
    dot.setAttribute("cy", String(cy));
    dot.setAttribute("r", "1.25");
    dot.setAttribute("fill", "currentColor");
    svg.append(dot);
  }

  return svg;
}

function createEnvSwitch(mode, label) {
  const button = createEl("button", "gcpro-env-switch", label);
  button.type = "button";
  button.dataset.env = mode;
  button.setAttribute("role", "switch");
  button.setAttribute("aria-checked", String(mode === envMode));
  button.addEventListener("click", () => setEnvironmentMode(mode, true));

  return button;
}

/** Line the highlight up with the label of the selected environment. */
function positionEnvHighlight() {
  if (!envRoot || !envHighlight) return;

  const active = envMode === "live" ? envLiveSwitch : envPreviewSwitch;
  if (!active) return;

  envHighlight.style.width = `${active.offsetWidth}px`;
  envHighlight.style.transform = `translateX(${active.offsetLeft}px)`;
}

/** Whether the current host is the live canada.ca site. */
function isEnvLiveHost(host) {
  return host === "canada.ca" || host === ENV_LIVE_HOST;
}

/** Whether the current host is the preview site. */
function isEnvPreviewHost(host) {
  return host === ENV_PREVIEW_HOST;
}

/**
 * The same page in the requested environment, or null when the current host
 * has no counterpart. The preview site mirrors canada.ca paths, so only the
 * host changes; path, query and fragment are kept.
 */
function environmentUrl(mode) {
  const url = new URL(location.href);
  const target = mode === "preview" ? ENV_PREVIEW_HOST : ENV_LIVE_HOST;
  if (url.hostname === target) return null;

  const canSwitch =
    mode === "preview"
      ? isEnvLiveHost(url.hostname)
      : isEnvPreviewHost(url.hostname);
  if (!canSwitch) return null;

  url.protocol = "https:";
  url.hostname = target;
  url.port = "";
  return url.href;
}

function setEnvironmentMode(mode, navigate = false) {
  if (mode !== "live" && mode !== "preview") return;

  if (navigate) {
    const target = environmentUrl(mode);
    if (target) {
      location.assign(target);
      return;
    }
  }

  envMode = mode;
  if (!envRoot) return;

  envRoot.dataset.environment = mode;
  envLiveSwitch?.setAttribute("aria-checked", String(mode === "live"));
  envPreviewSwitch?.setAttribute("aria-checked", String(mode === "preview"));
  positionEnvHighlight();
}

function mountEnvironmentSwitcher() {
  if (envRoot || !document.body) return;

  const labels = ENV_LABELS;
  const root = createEl("div", "gcpro-env");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", labels.title);
  root.lang = "en";
  root.dataset.environment = envMode;

  const handle = createEl("button", "gcpro-env-handle");
  handle.type = "button";
  handle.setAttribute("aria-label", labels.move);
  handle.title = labels.move;
  handle.append(createGripIcon());

  const options = createEl("div", "gcpro-env-options");
  const highlight = createEl("span", "gcpro-env-highlight");
  highlight.setAttribute("aria-hidden", "true");
  const live = createEnvSwitch("live", labels.live);
  const preview = createEnvSwitch("preview", labels.preview);
  options.append(highlight, live, preview);

  root.append(handle, options);
  document.body.append(root);

  envRoot = root;
  envHandle = handle;
  envLiveSwitch = live;
  envPreviewSwitch = preview;
  envHighlight = highlight;

  handle.addEventListener("pointerdown", onEnvPointerDown);
  handle.addEventListener("pointermove", onEnvPointerMove);
  handle.addEventListener("pointerup", endEnvDrag);
  handle.addEventListener("pointercancel", endEnvDrag);
  handle.addEventListener("keydown", onEnvHandleKeydown);
  window.addEventListener("resize", onEnvViewportChange);

  setEnvironmentMode(envMode);
  positionEnvHighlight();
  document.fonts?.ready.then(() => positionEnvHighlight());
  restoreEnvPosition();
}

function unmountEnvironmentSwitcher() {
  if (!envRoot) return;

  envHandle?.removeEventListener("pointerdown", onEnvPointerDown);
  envHandle?.removeEventListener("pointermove", onEnvPointerMove);
  envHandle?.removeEventListener("pointerup", endEnvDrag);
  envHandle?.removeEventListener("pointercancel", endEnvDrag);
  envHandle?.removeEventListener("keydown", onEnvHandleKeydown);
  window.removeEventListener("resize", onEnvViewportChange);

  envRoot.remove();
  envRoot = null;
  envHandle = null;
  envLiveSwitch = null;
  envPreviewSwitch = null;
  envHighlight = null;
  envDrag = null;
}

function applyEnvironmentSwitcher(enabled) {
  envEnabled = enabled;

  if (enabled) {
    if (document.body) mountEnvironmentSwitcher();
    else document.addEventListener("DOMContentLoaded", onBodyReady, { once: true });
  } else {
    unmountEnvironmentSwitcher();
  }
}

function applyEnvPosition(position) {
  if (!envRoot) return;

  envRoot.style.left = `${Math.round(position.left)}px`;
  envRoot.style.top = `${Math.round(position.top)}px`;
  envRoot.style.right = "auto";
  envRoot.style.bottom = "auto";
  // Explicit coordinates replace the default bottom-centre anchoring.
  envRoot.style.transform = "none";
}

/** Keep the whole box inside the viewport, even after a resize. */
function clampEnvPosition(left, top) {
  const rect = envRoot?.getBoundingClientRect();
  const width = rect?.width || 190;
  const height = rect?.height || 96;

  return {
    left: Math.min(
      Math.max(ENV_MARGIN, left),
      Math.max(ENV_MARGIN, window.innerWidth - width - ENV_MARGIN)
    ),
    top: Math.min(
      Math.max(ENV_MARGIN, top),
      Math.max(ENV_MARGIN, window.innerHeight - height - ENV_MARGIN)
    ),
  };
}

function onEnvPointerDown(event) {
  if (!envRoot || !envHandle) return;
  if (event.pointerType === "mouse" && event.button !== 0) return;

  const rect = envRoot.getBoundingClientRect();
  envDrag = {
    pointerId: event.pointerId,
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
  };

  // Switch from the default left anchoring to explicit coordinates before
  // moving, so the drag follows the pointer from wherever the box sits.
  applyEnvPosition({ left: rect.left, top: rect.top });
  envRoot.classList.add("is-dragging");

  try {
    envHandle.setPointerCapture(event.pointerId);
  } catch {
    // The pointer may already be gone; dragging simply does not start.
  }

  event.preventDefault();
}

function onEnvPointerMove(event) {
  if (!envDrag || !envRoot || event.pointerId !== envDrag.pointerId) return;

  applyEnvPosition(
    clampEnvPosition(
      event.clientX - envDrag.offsetX,
      event.clientY - envDrag.offsetY
    )
  );
  event.preventDefault();
}

function endEnvDrag(event) {
  if (!envDrag) return;
  if (event && event.pointerId !== envDrag.pointerId) return;

  const pointerId = envDrag.pointerId;
  envDrag = null;
  envRoot?.classList.remove("is-dragging");

  if (envHandle?.hasPointerCapture(pointerId)) {
    envHandle.releasePointerCapture(pointerId);
  }

  saveEnvPosition();
}

/** Arrow keys move the box while the handle has focus. */
function onEnvHandleKeydown(event) {
  if (!envRoot) return;

  const step = event.shiftKey ? ENV_STEP_LARGE : ENV_STEP;
  let dx = 0;
  let dy = 0;

  switch (event.key) {
    case "ArrowLeft":
      dx = -step;
      break;
    case "ArrowRight":
      dx = step;
      break;
    case "ArrowUp":
      dy = -step;
      break;
    case "ArrowDown":
      dy = step;
      break;
    default:
      return;
  }

  event.preventDefault();
  const rect = envRoot.getBoundingClientRect();
  applyEnvPosition(clampEnvPosition(rect.left + dx, rect.top + dy));
  saveEnvPosition();
}

function onEnvViewportChange() {
  positionEnvHighlight();

  if (!envRoot || !envRoot.style.left) return;

  const rect = envRoot.getBoundingClientRect();
  applyEnvPosition(clampEnvPosition(rect.left, rect.top));
}

async function restoreEnvPosition() {
  try {
    const stored = await browser.storage.local.get(ENV_POSITION_KEY);
    const position = stored?.[ENV_POSITION_KEY];
    if (!envRoot || !position || envDrag || envRoot.style.left) return;

    const left = Number(position.left);
    const top = Number(position.top);
    if (!Number.isFinite(left) || !Number.isFinite(top)) return;

    applyEnvPosition(clampEnvPosition(left, top));
  } catch {
    // A missing position leaves the default bottom-centre spot.
  }
}

function saveEnvPosition() {
  if (!envRoot) return;

  const rect = envRoot.getBoundingClientRect();
  try {
    browser.storage.local
      .set({
        [ENV_POSITION_KEY]: {
          left: Math.round(rect.left),
          top: Math.round(rect.top),
        },
      })
      .catch(() => {});
  } catch {
    // Storage can be unavailable in private windows; the position is cosmetic.
  }
}

/** Sliders icon for the comparison's View menu button. */
const COMPARE_VIEW_ICON = [
  "M4 8h9.6",
  "M18 8h2",
  "M4 16h2.6",
  "M11 16h9",
  "M15.8 5.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z",
  "M8.8 13.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z",
];

/* ------------------------------------------------------ broken link checker */

const LINK_CHECK_CONCURRENCY = 5;
const LINK_CHECK_LOCAL_TIMEOUT = 12000;
/** Ask for HTML first; a bare wildcard Accept makes some servers answer 406. */
const LINK_CHECK_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const LINK_CHECK_ICON = [
  "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
  "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  "M4 4l16 16",
];

const LINK_CHECK_OPEN_ICON = [
  "M14 4h6v6",
  "M20 4l-9 9",
  "M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5",
];

function linkCheckLabels() {
  return {
    title: "Link check",
    checking: "Checking links…",
    none: "No canada.ca links to check",
    clean: (count) => `All ${count} link${count === 1 ? "" : "s"} OK`,
    partial: (checked, skipped) =>
      `${checked} link${checked === 1 ? "" : "s"} OK · ${skipped} not checked`,
    broken: (count) => `${count} broken link${count === 1 ? "" : "s"}`,
    unverified: (count) =>
      `${count} link${count === 1 ? "" : "s"} not verified`,
    panelTitle: "Broken links",
    unverifiedPanelTitle: "Links not verified",
    unverifiedGroup: (count) => `Not verified (${count})`,
    unverifiedHint:
      "These could not be checked: the site refused the request or did not answer. They are usually fine.",
    close: "Close",
    recheck: "Recheck",
    open: "Open link",
    places: (count) => `${count} places`,
    brokenTitle: "Broken link",
    unverifiedTitle: "Unverified link",
    notFound: "Not found (404)",
    gone: "Gone (410)",
    http: (code) => `HTTP ${code}`,
    network: "Unreachable",
    timeout: "Timed out",
    missingAnchor: "Missing anchor",
    blocked: (code) => `Could not verify (HTTP ${code})`,
    note: (checked, external, blocked) =>
      `${checked} link${checked === 1 ? "" : "s"} checked${
        external
          ? ` · ${external} external link${external === 1 ? "" : "s"} skipped (open GCPro to check them)`
          : ""
      }${
        blocked
          ? ` · ${blocked} link${blocked === 1 ? "" : "s"} not checked`
          : ""
      }.`,
  };
}

function isInternalHost(host) {
  return (
    host === ENV_PREVIEW_HOST ||
    host === "canada.ca" ||
    host.endsWith(".canada.ca")
  );
}

/**
 * What a link should be checked against. A same-page fragment is verified
 * against the live document; every other internal page is checked over the
 * network. External links are counted but not checked.
 */
function checkableLinkTarget(anchor) {
  const href = anchor.getAttribute("href");
  if (!href) return null;

  let url;
  try {
    url = new URL(href, location.href);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const sameDocument =
    url.origin === location.origin &&
    url.pathname === location.pathname &&
    url.search === location.search;

  if (sameDocument) {
    if (!url.hash || url.hash === "#") return null;
    return {
      kind: "fragment",
      key: `gcpro-fragment:${url.hash}`,
      url: url.href,
      hash: url.hash,
    };
  }

  // The hash is not part of the network check; a missing fragment on another
  // page cannot be verified without downloading and parsing that page.
  url.hash = "";

  if (!isInternalHost(url.hostname) && !linkCheckAllSites) {
    linkCheckExternal.add(url.href);
    return null;
  }

  return { kind: "remote", key: url.href, url: url.href };
}

/** Whether an in-page fragment has a matching id or named anchor. */
function fragmentExists(hash, anchor) {
  let id;
  try {
    id = decodeURIComponent(hash.replace(/^#/, ""));
  } catch {
    id = hash.replace(/^#/, "");
  }

  if (!id) return true;
  if (document.getElementById(id)) return true;
  if (document.getElementsByName(id).length > 0) return true;
  return Boolean(wetFootnoteRepairId(id, anchor));
}

/**
 * WET's footnote plugin repairs a return link whose href names the wrong
 * reference when the link is clicked. Canada.ca ships "#fn3-rf" for the
 * reference "fn3-1-rf" on some pages, so the anchor is reachable even though
 * the exact id is missing. Match the reference WET would relink to.
 */
function wetFootnoteRepairId(id, anchor) {
  if (!anchor?.closest(".wb-fnote dd p.fn-rtn")) return null;
  const match = /^(fn\d+)-/.exec(id);
  if (!match) return null;
  const reference = document.querySelector(`sup[id^="${match[1]}-"]`);
  return reference?.id || null;
}

function classifyLinkCheckResult(response) {
  if (!response) return { status: "broken", error: "network" };
  if (response.error === "unsupported-url") {
    return { status: "skipped", error: "unsupported-url" };
  }
  // The host was reachable but the browser would not let the extension read
  // the response, usually because Firefox has not granted canada.ca access.
  if (response.error === "blocked") {
    return { status: "skipped", error: "blocked" };
  }
  if (response.error) {
    return response.error === "timeout"
      ? { status: "unverified", error: "timeout" }
      : { status: "broken", error: "network" };
  }

  const code = Number(response.status) || 0;
  if (code >= 200 && code < 400) return { status: "ok", code };
  if (
    code === 401 ||
    code === 403 ||
    code === 406 ||
    code === 408 ||
    code === 425 ||
    code === 429 ||
    code === 451 ||
    code >= 500
  ) {
    return { status: "unverified", code };
  }
  return { status: "broken", code };
}

function linkCheckStatusLabel(result, labels) {
  if (result.status === "broken") {
    if (result.error === "missing-anchor") return labels.missingAnchor;
    if (result.code === 404) return labels.notFound;
    if (result.code === 410) return labels.gone;
    if (result.code) return labels.http(result.code);
    return labels.network;
  }
  if (result.status === "unverified") {
    if (result.error === "timeout") return labels.timeout;
    if (result.code) return labels.blocked(result.code);
    return labels.network;
  }
  return "";
}

function markLinkCheckAnchor(anchor, result) {
  if (!anchor.isConnected) return;
  const labels = linkCheckLabels();

  if (result.status !== "broken" && result.status !== "unverified") {
    if (!linkCheckTitles.has(anchor) && !anchor.dataset.gcproLink) return;

    delete anchor.dataset.gcproLink;
    const original = linkCheckTitles.get(anchor);
    if (original == null) anchor.removeAttribute("title");
    else anchor.setAttribute("title", original);
    linkCheckTitles.delete(anchor);
    return;
  }

  if (!linkCheckTitles.has(anchor)) {
    linkCheckTitles.set(anchor, anchor.getAttribute("title"));
  }

  anchor.dataset.gcproLink = result.status;
  const reason = linkCheckStatusLabel(result, labels);
  const prefix =
    result.status === "broken" ? labels.brokenTitle : labels.unverifiedTitle;
  anchor.setAttribute("title", reason ? `${prefix} — ${reason}` : prefix);
}

function applyLinkCheckResult(url, result) {
  const anchors = linkCheckAnchors.get(url);
  if (!anchors) return;

  for (const anchor of anchors) {
    if (!anchor.isConnected) {
      anchors.delete(anchor);
      continue;
    }
    markLinkCheckAnchor(anchor, result);
  }
}

/**
 * Put an anchor under a result key. A link whose href changed is moved from its
 * old key, so a stale result cannot keep marking the anchor.
 */
function registerLinkCheckAnchor(key, anchor) {
  const previous = linkCheckAnchorKeys.get(anchor);
  if (previous && previous !== key) {
    const old = linkCheckAnchors.get(previous);
    if (old) {
      old.delete(anchor);
      if (!old.size) {
        linkCheckAnchors.delete(previous);
        if (!linkCheckPending.has(previous)) linkCheckResults.delete(previous);
      }
    }
  }

  let anchors = linkCheckAnchors.get(key);
  if (!anchors) {
    anchors = new Set();
    linkCheckAnchors.set(key, anchors);
  }
  anchors.add(anchor);
  linkCheckAnchorKeys.set(anchor, key);
}

/** Remove every inline mark and restore the titles the page had before. */
function clearLinkCheckMarks() {
  for (const anchor of document.querySelectorAll("a[data-gcpro-link]")) {
    delete anchor.dataset.gcproLink;
    const original = linkCheckTitles.get(anchor);
    if (original == null) anchor.removeAttribute("title");
    else anchor.setAttribute("title", original);
    linkCheckTitles.delete(anchor);
  }
}

/** The address shown in the panel: local links keep only their path. */
function linkCheckUrlText(url) {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return parsed.origin === location.origin ? path : `${parsed.host}${path}`;
  } catch {
    return url;
  }
}

function linkCheckCounts() {
  let broken = 0;
  let unverified = 0;
  let ok = 0;
  let skipped = 0;

  for (const result of linkCheckResults.values()) {
    if (result.status === "broken") broken += 1;
    else if (result.status === "unverified") unverified += 1;
    else if (result.status === "ok") ok += 1;
    else if (result.status === "skipped") skipped += 1;
  }

  return { broken, unverified, ok, skipped, checked: broken + unverified + ok };
}

function linkCheckCountText(counts, labels) {
  const parts = [];
  if (counts.broken) parts.push(labels.broken(counts.broken));
  if (counts.unverified) parts.push(labels.unverified(counts.unverified));
  return parts.join(" · ");
}

function linkCheckText(anchor) {
  const text = (anchor.textContent || "").replace(/\s+/g, " ").trim();
  if (text) return text.length > 90 ? `${text.slice(0, 87)}…` : text;
  return anchor.getAttribute("href") || "";
}

function renderLinkCheckPanel() {
  if (!linkCheckPanel) return;
  const labels = linkCheckLabels();
  const broken = [];
  const unverified = [];

  for (const [key, result] of linkCheckResults) {
    if (result.status !== "broken" && result.status !== "unverified") continue;

    const anchors = linkCheckAnchors.get(key);
    if (!anchors) continue;

    const connected = [...anchors].filter((item) => item.isConnected);
    if (!connected.length) continue;
    connected.sort((a, b) => {
      const position = a.compareDocumentPosition(b);
      return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });

    const anchor = connected[0];
    // Keep a fragment on the address that is opened, even when the network
    // check itself is cached under the page URL without it.
    const url = anchor.hash ? anchor.href : key;
    const problem = { url, result, anchor, count: connected.length };
    if (result.status === "broken") broken.push(problem);
    else unverified.push(problem);
  }

  const byPosition = (a, b) => {
    const position = a.anchor.compareDocumentPosition(b.anchor);
    return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  };
  broken.sort(byPosition);
  unverified.sort(byPosition);

  linkCheckList.replaceChildren();

  const renderItem = (problem) => {
    const item = createEl("li", "gcpro-linkcheck-item");
    item.dataset.status = problem.result.status;

    const button = createEl("button", "gcpro-linkcheck-link");
    button.type = "button";
    button.title = problem.url;

    const text = createEl(
      "span",
      "gcpro-linkcheck-text",
      linkCheckText(problem.anchor)
    );
    const address = createEl(
      "span",
      "gcpro-linkcheck-url",
      linkCheckUrlText(problem.url)
    );
    const metaText = [linkCheckStatusLabel(problem.result, labels)];
    if (problem.count > 1) metaText.push(labels.places(problem.count));
    const meta = createEl(
      "span",
      "gcpro-linkcheck-meta",
      metaText.join(" · ")
    );

    button.append(text, address, meta);
    button.addEventListener("click", () =>
      showLinkCheckTarget(problem.anchor)
    );

    const open = document.createElement("a");
    open.className = "gcpro-linkcheck-open";
    open.href = problem.url;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.title = labels.open;
    open.setAttribute(
      "aria-label",
      `${labels.open}: ${linkCheckUrlText(problem.url)}`
    );
    open.append(createSvg(LINK_CHECK_OPEN_ICON, 15));

    item.append(button, open);
    linkCheckList.append(item);
  };

  for (const problem of broken) renderItem(problem);

  if (unverified.length) {
    const group = createEl(
      "li",
      "gcpro-linkcheck-group",
      labels.unverifiedGroup(unverified.length)
    );
    group.setAttribute("role", "presentation");
    linkCheckList.append(group);
    for (const problem of unverified) renderItem(problem);
  }

  const counts = linkCheckCounts();
  let title = labels.title;
  if (broken.length) title = labels.panelTitle;
  else if (unverified.length) title = labels.unverifiedPanelTitle;
  linkCheckTitle.textContent = title;
  linkCheckPanel.setAttribute("aria-label", title);

  const note = labels.note(
    counts.checked,
    linkCheckExternal.size,
    counts.skipped
  );
  linkCheckNote.textContent =
    unverified.length > 0 ? `${note} ${labels.unverifiedHint}` : note;
}

/** Whether a container is hidden rather than merely off screen. */
function isHiddenContainer(node) {
  if (!(node instanceof HTMLElement)) return false;
  if (node.hidden || node.getAttribute("aria-hidden") === "true") return true;
  return getComputedStyle(node).display === "none";
}

/**
 * Click the control that shows a hidden panel. WET tabs, Bootstrap collapses
 * and other disclosure widgets all mark their panel by id, and their own click
 * handler is what updates classes, aria state and sibling panels.
 */
function revealContainer(node) {
  const id = node.id;
  if (!id) return false;

  const ariaControl = document.querySelector(`[aria-controls="${id}"]`);
  if (ariaControl && !ariaControl.disabled) {
    ariaControl.click();
    return true;
  }

  const collapse = document.querySelector(
    `[data-toggle="collapse"][href="#${id}"], ` +
      `[data-toggle="collapse"][data-target="#${id}"]`
  );
  if (collapse && !collapse.disabled) {
    collapse.click();
    return true;
  }

  for (const link of document.querySelectorAll('a[href^="#"]')) {
    if (link.getAttribute("href") !== `#${id}`) continue;
    if (!link.closest(".nav-tabs, [role='tablist'], .wb-tabs")) continue;
    link.click();
    return true;
  }

  return false;
}

/**
 * Open every collapsed box between the target and the document, so a flagged
 * link inside a dropdown can be seen. A <details> summary is clicked rather
 * than setting .open, because WET's accordion closes its siblings and updates
 * aria-expanded from that click.
 */
function revealCollapsedTarget(target) {
  let node = target.parentElement;
  while (node && node !== document.documentElement) {
    if (node instanceof HTMLDetailsElement && !node.open) {
      const summary = node.querySelector(":scope > summary");
      if (summary) summary.click();
      else node.open = true;
    } else if (isHiddenContainer(node)) {
      revealContainer(node);
    }
    node = node.parentElement;
  }
}

function showLinkCheckTarget(anchor) {
  if (!anchor.isConnected) return;

  revealCollapsedTarget(anchor);

  const scroll = () =>
    anchor.scrollIntoView({
      behavior: scrollBehavior(),
      block: "center",
      inline: "nearest",
    });

  scroll();
  // A tab panel is switched by its plugin's click handler, so measure again
  // after the browser has laid the newly opened box out.
  requestAnimationFrame(scroll);

  if (linkCheckFlashNode && linkCheckFlashNode !== anchor) {
    linkCheckFlashNode.classList.remove("gcpro-linkcheck-flash");
  }
  linkCheckFlashNode = anchor;
  anchor.classList.add("gcpro-linkcheck-flash");

  clearTimeout(linkCheckFlashTimer);
  linkCheckFlashTimer = setTimeout(() => {
    linkCheckFlashTimer = 0;
    if (linkCheckFlashNode === anchor) {
      anchor.classList.remove("gcpro-linkcheck-flash");
      linkCheckFlashNode = null;
    }
  }, 1800);

  anchor.focus({ preventScroll: true });
}

function setLinkCheckOpen(open, focusButton) {
  if (!linkCheckRoot || !linkCheckPanel) return;

  linkCheckOpen = open;
  linkCheckButton.setAttribute("aria-expanded", String(open));
  linkCheckPanel.hidden = !open;

  if (open) {
    renderLinkCheckPanel();
    const first =
      linkCheckPanel.querySelector(".gcpro-linkcheck-link") ||
      linkCheckPanel.querySelector("button");
    first?.focus({ preventScroll: true });
    return;
  }

  if (focusButton) linkCheckButton.focus({ preventScroll: true });
}

function toggleLinkCheckPanel() {
  if (!linkCheckRoot || linkCheckButton.disabled) return;
  setLinkCheckOpen(!linkCheckOpen, false);
}

/** Throw away the last pass and check the page's links again. */
function restartLinkCheck() {
  if (!linkCheckEnabled || !linkCheckRoot) return;

  linkCheckToken += 1;
  linkCheckQueue.length = 0;
  linkCheckPending.clear();
  linkCheckTotal = 0;
  linkCheckFinished = false;
  linkCheckAnnounced = "";

  clearLinkCheckMarks();
  linkCheckAnchors.clear();
  linkCheckResults.clear();
  linkCheckExternal.clear();
  if (linkCheckLive) linkCheckLive.textContent = "";

  renderLinkCheckPanel();
  scanLinks();
}

function onLinkCheckKeydown(event) {
  if (event.key !== "Escape" || !linkCheckOpen) return;
  event.preventDefault();
  setLinkCheckOpen(false, true);
}

function onLinkCheckDocumentClick(event) {
  if (!linkCheckOpen || !linkCheckRoot) return;
  // Opening a flagged link's collapsed box clicks its summary, and that click
  // bubbles here from outside the panel. Only a real click on the page should
  // dismiss the panel; a synthetic one from the panel must not.
  if (!event.isTrusted) return;
  if (linkCheckRoot.contains(event.target)) return;
  setLinkCheckOpen(false);
}

function announceLinkCheck(text) {
  if (!linkCheckLive || !text || linkCheckAnnounced === text) return;
  linkCheckAnnounced = text;
  linkCheckLive.textContent = text;
}

function updateLinkCheckUI() {
  if (!linkCheckRoot) return;

  const labels = linkCheckLabels();
  const counts = linkCheckCounts();
  const done = linkCheckResults.size;
  const checking = linkCheckPending.size > 0;

  if (checking) {
    linkCheckRoot.dataset.state = "checking";
    linkCheckLabel.textContent = labels.checking;
    linkCheckProgress.textContent = linkCheckTotal
      ? `${done}/${linkCheckTotal}`
      : "";
    linkCheckProgress.hidden = !linkCheckTotal;
    linkCheckButton.disabled = true;
    linkCheckButton.setAttribute(
      "aria-label",
      `${labels.title}: ${labels.checking}`
    );
    if (linkCheckOpen) {
      linkCheckNote.textContent = linkCheckTotal
        ? `${labels.checking} ${done}/${linkCheckTotal}`
        : labels.checking;
    }
    announceLinkCheck(labels.checking);
    return;
  }

  linkCheckProgress.hidden = true;

  if (!linkCheckTotal) {
    linkCheckRoot.dataset.state = "none";
    linkCheckLabel.textContent = labels.none;
    linkCheckButton.disabled = true;
    linkCheckButton.setAttribute("aria-label", `${labels.title}: ${labels.none}`);
    if (linkCheckOpen) renderLinkCheckPanel();
    if (linkCheckFinished) announceLinkCheck(labels.none);
    return;
  }

  if (counts.broken || counts.unverified) {
    // A link the server refused to confirm is not a broken link. Give it its
    // own amber state so the pill does not cry wolf.
    linkCheckRoot.dataset.state = counts.broken ? "issues" : "unverified";
    const text = counts.broken
      ? linkCheckCountText(counts, labels)
      : labels.unverified(counts.unverified);
    linkCheckLabel.textContent = text;
    linkCheckButton.disabled = false;
    linkCheckButton.setAttribute("aria-label", `${labels.title}: ${text}`);
    if (linkCheckOpen) renderLinkCheckPanel();
    if (linkCheckFinished) announceLinkCheck(text);
    return;
  }

  linkCheckRoot.dataset.state = "clean";
  linkCheckLabel.textContent = counts.skipped
    ? labels.partial(counts.checked, counts.skipped)
    : labels.clean(counts.checked);
  linkCheckButton.disabled = counts.skipped ? false : true;
  linkCheckButton.setAttribute(
    "aria-label",
    `${labels.title}: ${
      counts.skipped
        ? labels.partial(counts.checked, counts.skipped)
        : labels.clean(counts.checked)
    }`
  );
  if (linkCheckOpen) renderLinkCheckPanel();
  if (linkCheckFinished) {
    announceLinkCheck(
      counts.skipped
        ? labels.partial(counts.checked, counts.skipped)
        : labels.clean(counts.checked)
    );
  }
}

function maybeFinishLinkCheck() {
  if (!linkCheckEnabled || !linkCheckRoot) return;
  if (linkCheckPending.size || linkCheckQueue.length) return;
  if (linkCheckFinished) return;

  linkCheckFinished = true;
  if (linkCheckOpen) renderLinkCheckPanel();
  if (!linkCheckPending.size) updateLinkCheckUI();
}

function mountLinkCheck() {
  if (linkCheckRoot || !document.body) return;
  const labels = linkCheckLabels();

  const root = createEl("div", "gcpro-linkcheck");
  root.dataset.state = "checking";

  const button = createEl("button", "gcpro-linkcheck-toggle");
  button.type = "button";
  button.disabled = true;
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "gcpro-linkcheck-panel");
  button.setAttribute("aria-label", `${labels.title}: ${labels.checking}`);
  button.addEventListener("click", toggleLinkCheckPanel);

  const icon = createEl("span", "gcpro-linkcheck-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.append(createSvg(LINK_CHECK_ICON, 16));

  const label = createEl("span", "gcpro-linkcheck-label", labels.checking);
  const progress = createEl("span", "gcpro-linkcheck-progress");
  progress.hidden = true;
  button.append(icon, label, progress);

  const panel = createEl("div", "gcpro-linkcheck-panel");
  panel.id = "gcpro-linkcheck-panel";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", labels.panelTitle);
  panel.hidden = true;

  const head = createEl("div", "gcpro-linkcheck-head");
  const title = createEl("span", "gcpro-linkcheck-title", labels.panelTitle);

  const actions = createEl("div", "gcpro-linkcheck-actions");
  const recheck = createEl("button", "gcpro-linkcheck-recheck", labels.recheck);
  recheck.type = "button";
  recheck.title = labels.recheck;
  recheck.addEventListener("click", restartLinkCheck);

  const close = createEl("button", "gcpro-linkcheck-close");
  close.type = "button";
  close.setAttribute("aria-label", labels.close);
  close.title = labels.close;
  close.textContent = "×";
  close.addEventListener("click", () => setLinkCheckOpen(false, true));

  actions.append(recheck, close);
  head.append(title, actions);

  const list = createEl("ul", "gcpro-linkcheck-list");
  const note = createEl("p", "gcpro-linkcheck-note");
  const live = createEl("span", "gcpro-linkcheck-live");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");

  panel.append(head, list, note);
  root.append(button, panel, live);
  document.body.append(root);

  linkCheckRoot = root;
  linkCheckButton = button;
  linkCheckLabel = label;
  linkCheckProgress = progress;
  linkCheckPanel = panel;
  linkCheckTitle = title;
  linkCheckList = list;
  linkCheckNote = note;
  linkCheckLive = live;

  document.addEventListener("keydown", onLinkCheckKeydown);
  document.addEventListener("click", onLinkCheckDocumentClick);
}

function linkCheckScope() {
  return document.querySelector("main") || document.body;
}

function startLinkCheckObserver() {
  if (linkCheckObserver) return;

  const isOwnNode = (node) =>
    Boolean(
      node.closest?.(".gcpro-linkcheck, .gcpro-compare") ||
        node.matches?.(
          ".gcpro-linkcheck, .gcpro-linkcheck-item, .gcpro-linkcheck-open, .gcpro-linkcheck-live"
        )
    );

  linkCheckObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (isOwnNode(mutation.target)) continue;
        scheduleLinkCheckScan();
        return;
      }

      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element) || isOwnNode(node)) continue;
        if (node.matches("a[href]") || node.querySelector("a[href]")) {
          scheduleLinkCheckScan();
          return;
        }
      }

      // A removed link must stop counting toward the summary.
      for (const node of mutation.removedNodes) {
        if (!(node instanceof Element) || isOwnNode(node)) continue;
        if (node.matches("a[href]") || node.querySelector("a[href]")) {
          scheduleLinkCheckScan();
          return;
        }
      }
    }
  });

  linkCheckObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    // An id or name change can make an in-page fragment link good or broken.
    attributeFilter: ["href", "id", "name"],
  });
  window.addEventListener("load", scheduleLinkCheckScan);
}

function stopLinkCheckObserver() {
  if (linkCheckObserver) {
    linkCheckObserver.disconnect();
    linkCheckObserver = null;
  }
  window.removeEventListener("load", scheduleLinkCheckScan);
  clearTimeout(linkCheckScanTimer);
  linkCheckScanTimer = 0;
}

function scheduleLinkCheckScan() {
  if (!linkCheckEnabled || linkCheckScanTimer) return;
  linkCheckScanTimer = setTimeout(() => {
    linkCheckScanTimer = 0;
    if (linkCheckEnabled) scanLinks();
  }, 400);
}

function queueLinkCheck(url) {
  if (linkCheckResults.has(url) || linkCheckPending.has(url)) return;

  linkCheckPending.add(url);
  linkCheckTotal += 1;
  linkCheckFinished = false;
  linkCheckQueue.push(url);
  pumpLinkCheck();
}

function pumpLinkCheck() {
  while (linkCheckActive < LINK_CHECK_CONCURRENCY && linkCheckQueue.length) {
    const url = linkCheckQueue.shift();
    linkCheckActive += 1;
    requestLinkCheck(url).finally(() => {
      linkCheckActive -= 1;
      pumpLinkCheck();
    });
  }
  updateLinkCheckUI();
}

/** Whether the page can read this link's status without a host permission. */
function isSameOriginLink(url) {
  try {
    return new URL(url).origin === location.origin;
  } catch {
    return false;
  }
}

/**
 * Check a link on the page's own origin. A page's own fetch does not need the
 * extension's host permission, so the links on the current canada.ca site are
 * still tested when Firefox has not granted that permission. A failure is
 * reported as blocked rather than broken: the page itself came from this host,
 * so a dead server is unlikely, and the background gets another try.
 */
async function checkLinkHere(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LINK_CHECK_LOCAL_TIMEOUT);

  const request = async (method) => {
    const response = await fetch(url, {
      method,
      // The page is already on this origin, so its own cookies may be what
      // keeps a session-gated page from answering 403.
      credentials: "same-origin",
      redirect: "follow",
      cache: "no-store",
      headers: { Accept: LINK_CHECK_ACCEPT },
      signal: controller.signal,
    });
    try {
      await response.body?.cancel();
    } catch {
      // The status is all that is needed; a cancelled body is expected.
    }
    return response;
  };

  try {
    let response = await request("HEAD");
    // Some servers answer HEAD with an error for a page GET serves normally,
    // so confirm any failed HEAD with a GET before calling the link broken.
    if (response.status >= 400) response = await request("GET");
    return { ok: true, status: response.status, url: response.url || url };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, error: "timeout", url };
    }
    return { ok: false, error: "blocked", url };
  } finally {
    clearTimeout(timer);
  }
}

async function requestLinkCheck(url) {
  const token = linkCheckToken;
  let response;

  const fromBackground = () =>
    browser.runtime.sendMessage({
      type: "gcpro:check-link",
      url,
    });

  try {
    if (isSameOriginLink(url)) {
      response = await checkLinkHere(url);
      // The page's fetch can be stopped by a content policy or an extension,
      // so let the background try before the link is counted as unverified.
      if (response.error === "blocked" || response.error === "network") {
        response = await fromBackground();
      } else if (
        response.ok &&
        response.status >= 400 &&
        response.status < 500
      ) {
        // A bot rule can reject the page's request headers with a 4xx while the
        // same address opens normally in a browser. The background sends its
        // own headers, so give it a say before this is called broken.
        const background = await fromBackground();
        if (background?.ok) response = background;
      }
    } else {
      response = await fromBackground();
    }
  } catch {
    response = { ok: false, error: "network" };
  }

  if (token !== linkCheckToken || !linkCheckEnabled) return;

  linkCheckPending.delete(url);

  // The link may have been removed while the request was in flight.
  if (!linkCheckAnchors.has(url)) {
    linkCheckTotal = Math.max(0, linkCheckTotal - 1);
    updateLinkCheckUI();
    maybeFinishLinkCheck();
    return;
  }

  const result = classifyLinkCheckResult(response);
  linkCheckResults.set(url, result);
  applyLinkCheckResult(url, result);
  updateLinkCheckUI();
  maybeFinishLinkCheck();
}

/** Drop links that left the page, and the results that belonged only to them. */
function pruneLinkCheckResults(scope) {
  for (const [key, anchors] of linkCheckAnchors) {
    for (const anchor of anchors) {
      if (!anchor.isConnected || !scope.contains(anchor)) anchors.delete(anchor);
    }

    if (!anchors.size) {
      linkCheckAnchors.delete(key);
      if (!linkCheckPending.has(key)) linkCheckResults.delete(key);
    }
  }
}

function scanLinks() {
  if (!linkCheckEnabled) return;
  const scope = linkCheckScope();
  if (!scope) return;

  linkCheckExternal.clear();
  linkCheckFinished = false;

  for (const anchor of scope.querySelectorAll("a[href]")) {
    if (anchor.closest(".gcpro-compare, .gcpro-linkcheck")) continue;

    const target = checkableLinkTarget(anchor);
    if (!target) continue;

    registerLinkCheckAnchor(target.key, anchor);

    if (target.kind === "fragment") {
      const result = fragmentExists(target.hash, anchor)
        ? { status: "ok" }
        : { status: "broken", error: "missing-anchor" };
      linkCheckResults.set(target.key, result);
      markLinkCheckAnchor(anchor, result);
      continue;
    }

    const result = linkCheckResults.get(target.key);
    if (result) applyLinkCheckResult(target.key, result);
    else queueLinkCheck(target.key);
  }

  pruneLinkCheckResults(scope);
  linkCheckTotal =
    linkCheckResults.size + linkCheckPending.size + linkCheckQueue.length;

  updateLinkCheckUI();
  maybeFinishLinkCheck();
}

/**
 * Ask the background whether the user granted access to sites outside
 * canada.ca. Only then are external links tested; otherwise they are counted
 * as skipped, since a request to them would be blocked by CORS.
 */
async function refreshLinkCheckAccess() {
  let canada = false;
  let allSites = false;
  try {
    const response = await browser.runtime.sendMessage({
      type: "gcpro:link-check-access",
    });
    canada = Boolean(response?.canada);
    allSites = Boolean(response?.allSites);
  } catch {
    canada = false;
    allSites = false;
  }

  const changed =
    canada !== linkCheckCanadaAccess || allSites !== linkCheckAllSites;
  linkCheckCanadaAccess = canada;
  linkCheckAllSites = allSites;
  return changed;
}

/**
 * Access can be granted from the popup while this page is open, and Firefox
 * may apply it after the first pass. When the page regains focus, look again
 * and run the pass over if the answer changed; otherwise every link checked
 * before the grant would stay marked as skipped.
 */
function onLinkCheckWake() {
  if (!linkCheckEnabled || document.visibilityState === "hidden") return;
  refreshLinkCheckAccess().then((changed) => {
    if (changed && linkCheckEnabled) restartLinkCheck();
  });
}

function startLinkCheck() {
  mountLinkCheck();
  startLinkCheckObserver();
  window.addEventListener("focus", onLinkCheckWake);
  document.addEventListener("visibilitychange", onLinkCheckWake);
  refreshLinkCheckAccess().finally(() => {
    if (linkCheckEnabled) scanLinks();
  });
}

function applyLinkChecker(enabled) {
  if (enabled === linkCheckEnabled) {
    if (enabled) scanLinks();
    return;
  }

  linkCheckEnabled = enabled;
  linkCheckToken += 1;

  if (enabled) {
    if (document.body) startLinkCheck();
    else document.addEventListener("DOMContentLoaded", onBodyReady, { once: true });
  } else {
    unmountLinkCheck();
  }
}

function unmountLinkCheck() {
  stopLinkCheckObserver();

  clearTimeout(linkCheckFlashTimer);
  linkCheckFlashTimer = 0;

  if (linkCheckFlashNode) {
    linkCheckFlashNode.classList.remove("gcpro-linkcheck-flash");
    linkCheckFlashNode = null;
  }

  clearLinkCheckMarks();

  linkCheckAnchors.clear();
  linkCheckResults.clear();
  linkCheckPending.clear();
  linkCheckExternal.clear();
  linkCheckQueue.length = 0;
  linkCheckTotal = 0;
  linkCheckFinished = false;
  linkCheckAllSites = false;
  linkCheckCanadaAccess = false;
  linkCheckOpen = false;
  linkCheckAnnounced = "";

  linkCheckRoot?.remove();
  linkCheckRoot = null;
  linkCheckButton = null;
  linkCheckLabel = null;
  linkCheckProgress = null;
  linkCheckPanel = null;
  linkCheckTitle = null;
  linkCheckList = null;
  linkCheckNote = null;
  linkCheckLive = null;

  document.removeEventListener("keydown", onLinkCheckKeydown);
  document.removeEventListener("click", onLinkCheckDocumentClick);
  window.removeEventListener("focus", onLinkCheckWake);
  document.removeEventListener("visibilitychange", onLinkCheckWake);
}

/* ------------------------------------------------ shared page helpers */

/**
 * Page-shape helpers shared by Saved pages, Page health and the EN / FR
 * comparison: what counts as page content, which blocks to walk, and how a
 * block's own words or a table's caption are read.
 */

const COMPARE_EXCLUDE = [
  "nav",
  "[role='navigation']",
  "aside",
  "form",
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "object",
  "embed",
  "link",
  "base",
  "meta",
  ".global-header",
  ".global-footer",
  "#wb-bnr",
  "#wb-info",
  ".pagedetails",
  ".wb-inv",
  ".wb-invisible",
  ".sr-only",
  ".visually-hidden",
  "[hidden]",
  ".gcpro-datemod",
  ".gcpro-anchor",
  ".gcpro-top",
  ".gcpro-linkcheck",
  ".gcpro-env",
  ".gcpro-compare",
].join(",");

function pageLang(doc) {
  const lang = (doc.documentElement.lang || "en").toLowerCase();
  return lang.startsWith("fr") ? "fr" : "en";
}

function otherLang(lang) {
  return lang === "fr" ? "en" : "fr";
}

function contentRoot(doc) {
  return doc.querySelector("main") || doc.body;
}

function isExcluded(node) {
  return Boolean(node.closest(COMPARE_EXCLUDE));
}

function emptyCounts() {
  return { p: 0, li: 0, table: 0, img: 0 };
}

/**
 * Definition terms and descriptions often hold their text directly, with no
 * paragraph of their own ("<dd>Le 1er avril 2021</dd>"). They are text blocks
 * just like a paragraph, so they can be compared and translated; a term or
 * description that wraps paragraphs, lists or tables already has tagged
 * children and is skipped to avoid counting the same words twice.
 */
function holdsOwnTextBlock(node) {
  const tag = node.tagName;
  if (tag !== "DT" && tag !== "DD") return false;
  if (!node.textContent.trim()) return false;
  return !node.querySelector(
    "p, ul, ol, dl, table, div, blockquote, section, article, figure, header, footer, form, fieldset, details"
  );
}

/**
 * Walk the content in order and group blocks under the heading that precedes
 * them. The result is a language-neutral outline of the page.
 */
function collectOutline(root) {
  const outline = [];
  const ancestors = [];
  let current = null;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (isExcluded(node)) return NodeFilter.FILTER_REJECT;

      // A table is one block. Its cells are not separate blocks, so a
      // paragraph or list inside a cell cannot be marked as an extra block.
      if (node.parentElement?.closest("table")) return NodeFilter.FILTER_REJECT;

      const tag = node.tagName;
      if (/^H[1-6]$/.test(tag)) return NodeFilter.FILTER_ACCEPT;
      if (tag === "P" && !node.closest("li")) return NodeFilter.FILTER_ACCEPT;
      if (holdsOwnTextBlock(node)) return NodeFilter.FILTER_ACCEPT;
      if (tag === "LI" || tag === "TABLE" || tag === "IMG") return NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_SKIP;
    },
  });

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const tag = node.tagName;

    if (/^H[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      while (ancestors.length && ancestors[ancestors.length - 1].level >= level) {
        ancestors.pop();
      }

      // A subsection label such as "Directions" repeats under several recipes.
      // Naming the recipe with it tells the two rows apart without inventing a
      // label the page never shows.
      const context =
        level > 2 ? [...ancestors].reverse().find((section) => section.level === 2) : null;

      current = {
        level,
        heading: node.textContent.trim().replace(/\s+/g, " ").slice(0, 70),
        contextHeading: context ? context.heading : "",
        headingNode: node,
        counts: emptyCounts(),
        links: 0,
        shapes: [],
        blocks: [],
      };
      outline.push(current);
      ancestors.push(current);
      continue;
    }

    if (!current) {
      current = {
        level: 0,
        heading: "",
        contextHeading: "",
        headingNode: null,
        counts: emptyCounts(),
        links: 0,
        shapes: [],
        blocks: [],
      };
      outline.push(current);
    }

    current.blocks.push(node);
    // A nested list item is its own block, so count only the links this block
    // owns instead of counting the nested item's links twice.
    const linkCount = node.querySelectorAll("a[href]").length;
    current.links +=
      tag === "LI" ? linkCount - node.querySelectorAll("li a[href]").length : linkCount;

    if (tag === "P" || tag === "DT" || tag === "DD") current.counts.p += 1;
    else if (tag === "LI") current.counts.li += 1;
    else if (tag === "TABLE") {
      current.counts.table += 1;
      const shape = tableShape(node);
      current.shapes.push(`${shape.rows}x${shape.columns}`);
    } else if (tag === "IMG") current.counts.img += 1;
  }

  return outline;
}

/**
 * Rows and logical columns of a table. A cell's colspan widens its row, and a
 * rowspan from an earlier row keeps its columns occupied, so a row with fewer
 * cells is not mistaken for a narrower table.
 */
function tableShape(table) {
  const rows = [...table.rows];
  const covered = [];
  let columns = 0;

  for (const row of rows) {
    let column = 0;

    for (const cell of row.cells) {
      while (covered[column] > 0) column += 1;
      const colSpan = Math.max(1, cell.colSpan || 1);
      const rowSpan = Math.max(1, cell.rowSpan || 1);
      for (let span = 0; span < colSpan; span += 1) {
        covered[column + span] = rowSpan;
      }
      column += colSpan;
    }

    while (covered[column] > 0) column += 1;
    if (column > columns) columns = column;

    for (let index = 0; index < covered.length; index += 1) {
      if (covered[index] > 0) covered[index] -= 1;
    }
  }

  return { rows: rows.length, columns };
}

/**
 * An item's own words, without the nested list that belongs to its children.
 * A section entry such as "Section 3 Company drill" would otherwise carry the
 * text of every item beneath it.
 */
function blockOwnText(node) {
  let text = "";
  for (const child of node.childNodes) {
    if (child.nodeType === 3) text += child.textContent;
    else if (
      child.nodeType === 1 &&
      child.tagName !== "UL" &&
      child.tagName !== "OL"
    ) {
      text += child.tagName === "BR" ? " " : child.textContent;
    }
  }
  return text.replace(/\s+/g, " ").trim();
}

/** A table's caption, the most specific name the page gives it. */
function tableCaption(table) {
  const text = (table.caption?.textContent || "").replace(/\s+/g, " ").trim();
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}

function createEl(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}


/* ------------------------------------------------------------------ setup */

function sync(settings) {
  apply(settings);
  applyDateAtTop(settings.dateAtTop);
  applyBackToTop(settings.backToTop);
  applyAnchorLinks(settings.anchorLinks);
  applyLinkChecker(Boolean(settings.linkChecker));
  applyEnvironmentSwitcher(Boolean(settings.environmentSwitcher));
  applyPageHealth(Boolean(settings.pageHealth));
  applyUnpublishedChanges(Boolean(settings.unpublishedChanges));
}

async function readSettings() {
  try {
    return await browser.storage.local.get(DEFAULTS);
  } catch {
    // Storage can be unavailable in private windows; fall back to defaults.
    return { ...DEFAULTS };
  }
}

whenDocumentRoot(async () => {
  sync(await readSettings());
  loadCompareViewSettings();
  checkSavedPageOnVisit();

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const touched = Object.keys(changes).some((key) => key in DEFAULTS);
    if (touched) readSettings().then(sync);
  });
});

browser.runtime.onMessage.addListener((message) => {
  if (message?.type === "gcpro:compare") openComparePanel();

  // The popup's save button toggles this page in the saved list.
  if (message?.type === "gcpro:save-page") return toggleSavedPage();

  // The popup just granted (or lost) access to sites outside canada.ca.
  if (message?.type === "gcpro:rescan-links") {
    refreshLinkCheckAccess().finally(() => {
      if (linkCheckEnabled) scanLinks();
    });
  }
});
