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

/**
 * The page's date-modified element: the GCDS component on current pages, the
 * older definition list on some departmental sites. Deliberately not scoped to
 * .pagedetails: "Date modified at top" moves this same element into <main>, and
 * page health has to find it there too.
 */
const DATE_MODIFIED = "gcds-date-modified, #wb-dtmd";

/** Give up waiting for the element if a page never renders it. */
const WATCH_TIMEOUT = 10000;

/** Show the back-to-top button once the page is scrolled this far. */
const TOP_AFTER_PX = 300;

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

function createArrowIcon() {
  return createSvg(
    ["m6.4 12.7 5.6-5.6 5.6 5.6", "m6.4 18.5 5.6-5.6 5.6 5.6"],
    20,
  );
}

/** Date-modified state. */
let placement = null;
let watcher = null;
let watchTimer = 0;

/** Back-to-top state. */
let topEnabled = false;
let topButton = null;
let topVisible = false;
let topTicking = false;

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

/** Page health state. */
let healthEnabled = false;
let healthRoot = null;
let healthButton = null;
let healthValue = null;
let healthChip = null;
let healthArcPass = null;
let healthArcWarn = null;
let healthArcFail = null;
let healthPanel = null;
let healthScoreChip = null;
let healthTip = null;
let healthSummary = null;
let healthList = null;
let healthLive = null;
let healthOpen = false;
let healthResults = [];
const healthExpanded = new Set();
let healthObserver = null;
let healthScanTimer = 0;
let healthFlashTimer = 0;
let healthFlashNode = null;
/**
 * The page's content provider from its AEM author settings (`gcBranch` in the
 * page's `jcr:content` JSON), fetched once per page. It names the branch that
 * publishes the page, where the published `dcterms.creator` meta only names
 * the department.
 */
let healthAuthorProvider = "";
let healthAuthorProviderPromise = null;
let healthAemGuid = "";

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

/* ---------------------------------------------------------- date modified */

/** Move the page's date to the top of <main>. */
function placeDateModified() {
  if (placement) return true;

  const element = document.querySelector(DATE_MODIFIED);
  if (!element) return false;

  const main = element.closest("main") || document.querySelector("main");
  const anchor = main || document.getElementById("wb-cont")?.parentElement;
  if (!anchor) return false;

  const wrapper = document.createElement("div");
  wrapper.className = "gcpro-datemod";

  // Some landing pages (CRA, ECCC, campaign pages) let <main> run edge to edge
  // and put their content in an inner container. Give the wrapper the same
  // container so the date lines up with the page title instead of the window.
  if (anchor === main && !main.classList.contains("container")) {
    wrapper.classList.add("container");
  }

  placement = {
    element,
    wrapper,
    parent: element.parentNode,
    nextSibling: element.nextSibling,
  };

  wrapper.append(element);
  anchor.insertBefore(wrapper, anchor.firstChild);
  return true;
}

function restoreDateModified() {
  if (!placement) return;

  const { element, wrapper, parent, nextSibling } = placement;
  placement = null;

  if (parent && parent.isConnected) {
    const before =
      nextSibling && nextSibling.parentNode === parent ? nextSibling : null;
    parent.insertBefore(element, before);
  }

  wrapper.remove();
}

function stopWatching() {
  if (watcher) {
    watcher.disconnect();
    watcher = null;
  }
  clearTimeout(watchTimer);
  watchTimer = 0;
}

/** Pages can add the element after document_start (or replace it via ajax). */
function watchForDateModified() {
  if (watcher || placement) return;

  watcher = new MutationObserver(() => {
    if (placeDateModified()) stopWatching();
  });
  watcher.observe(document.documentElement, { childList: true, subtree: true });

  watchTimer = setTimeout(stopWatching, WATCH_TIMEOUT);
}

function applyDateAtTop(enabled) {
  if (enabled) {
    if (!placeDateModified()) watchForDateModified();
  } else {
    stopWatching();
    restoreDateModified();
  }
}

/* ------------------------------------------------------------- back to top */

function topLabel() {
  const lang = (document.documentElement.lang || "en").toLowerCase();
  return lang.startsWith("fr") ? "Haut de la page" : "Back to top";
}

/** Scroll behaviour for programmatic moves, honouring reduced motion. */
function scrollBehavior() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

/** Scroll up, then put focus on the page title so the page announces itself. */
function scrollToTop() {
  window.scrollTo({ top: 0, behavior: scrollBehavior() });

  const heading = document.getElementById("wb-cont");
  if (!heading) return;
  if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
}

function mountTopButton() {
  if (topButton || !document.body) return;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "gcpro-top";
  button.setAttribute("aria-label", topLabel());
  button.title = topLabel();
  button.append(createArrowIcon());
  button.addEventListener("click", scrollToTop);

  document.body.append(button);
  topButton = button;
  topVisible = false;

  window.addEventListener("scroll", scheduleTopCheck, { passive: true });
  window.addEventListener("resize", scheduleTopCheck);
  updateTopVisibility();
}

function unmountTopButton() {
  if (!topButton) return;

  window.removeEventListener("scroll", scheduleTopCheck);
  window.removeEventListener("resize", scheduleTopCheck);
  topButton.removeEventListener("click", scrollToTop);
  topButton.remove();

  topButton = null;
  topVisible = false;
}

function scheduleTopCheck() {
  if (topTicking) return;
  topTicking = true;
  requestAnimationFrame(() => {
    topTicking = false;
    updateTopVisibility();
  });
}

function updateTopVisibility() {
  if (!topButton) return;

  // Stay put at the very bottom of the page: the button is still useful there,
  // and hiding it near the footer made it flicker in and out on short pages.
  const show = window.scrollY > TOP_AFTER_PX;

  if (show === topVisible) return;
  topVisible = show;
  topButton.classList.toggle("is-visible", show);
}

function applyBackToTop(enabled) {
  topEnabled = enabled;

  if (enabled) {
    if (document.body) mountTopButton();
    else document.addEventListener("DOMContentLoaded", onBodyReady, { once: true });
  } else {
    unmountTopButton();
  }
}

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

/* ------------------------------------------------------------ anchor links */

/** Headings that can act as in-page anchors. */
const ANCHOR_HEADINGS = "h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]";

/**
 * Headings inside these are site chrome, navigation, or a control of their own.
 * A copy button nested in a link, summary or tab would be invalid or would
 * trigger that control, so those headings are left alone.
 */
const ANCHOR_SKIP =
  "nav, header, footer, a, button, summary, label, " +
  '[role="button"], [role="tab"], [role="menuitem"]';

/** IDs that are page landmarks rather than useful deep links. */
const ANCHOR_IGNORED_IDS = new Set(["wb-cont", "gc-document-nav"]);

const ANCHOR_LINK_ICON = [
  "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
  "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
];

const ANCHOR_CHECK_ICON = ["M20 6L9 17l-5-5"];

/** Sliders icon for the comparison's View menu button. */
const COMPARE_VIEW_ICON = [
  "M4 8h9.6",
  "M18 8h2",
  "M4 16h2.6",
  "M11 16h9",
  "M15.8 5.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z",
  "M8.8 13.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z",
];

/** Anchor-link state. */
let anchorEnabled = false;
let anchorObserver = null;
let anchorResizeObserver = null;
let anchorItems = [];
let anchorScanTimer = 0;
let anchorPositionScheduled = false;
let anchorToast = null;
let anchorToastTimer = 0;
const anchorCopyTimers = new Map();

function anchorLabels() {
  // GCPro's own text stays in English on both pages, like the environment
  // switcher's bar, so the copy confirmation reads the same everywhere.
  return {
    copy: "Copy link to this section",
    copied: "Link copied",
    toast: "Anchor link copied.",
  };
}

function headingText(heading) {
  return (heading.textContent || "").replace(/\s+/g, " ").trim();
}

/** Whether this heading is a content anchor worth adding a copy button to. */
function isAnchorHeading(heading, usedIds) {
  const id = heading.id;
  if (!id.trim() || ANCHOR_IGNORED_IDS.has(id.trim()) || usedIds.has(id)) {
    return false;
  }

  // Only the first element with an id is the real anchor target; a duplicate id
  // later in the page would send the copied link somewhere else.
  if (document.getElementById(id) !== heading) return false;

  if (heading.closest(ANCHOR_SKIP)) return false;
  if (heading.closest(".wb-inv, .wb-invisible, .sr-only")) return false;
  if (!headingText(heading)) return false;

  const style = getComputedStyle(heading);
  if (style.display === "contents") return false;

  // The icon sits outside the heading's content box, so a clipping heading
  // would hide it. Leave those headings alone rather than overriding overflow.
  if (style.overflowX !== "visible" || style.overflowY !== "visible") {
    return false;
  }

  return true;
}

/**
 * Put the icon immediately left of the heading's first line. Measuring the line
 * rather than assuming the heading's left edge keeps the icon next to centred
 * or indented headings too, and the clamp keeps it on screen on narrow pages.
 */
function positionAnchor(item) {
  const { button, heading } = item;
  if (!button.isConnected || !heading.isConnected) return;

  const headingRect = heading.getBoundingClientRect();
  if (!headingRect.width && !headingRect.height) return;

  const icon = button.firstElementChild;
  if (!icon) return;
  const iconRect = icon.getBoundingClientRect();
  if (!iconRect.width && !iconRect.height) return;

  const range = document.createRange();
  range.selectNodeContents(heading);
  const first =
    [...range.getClientRects()].find(
      (rect) => rect.width > 2 && rect.height > 2,
    ) || headingRect;

  const boxLeft = headingRect.left + heading.clientLeft;
  const boxTop = headingRect.top + heading.clientTop;
  const gap =
    parseFloat(
      getComputedStyle(button).getPropertyValue("--gcpro-anchor-gap"),
    ) || 0;

  const idealLeft = first.left - boxLeft - iconRect.width - gap;
  const left = Math.max(idealLeft, 1 - boxLeft);
  const top = first.top - boxTop + (first.height - iconRect.height) / 2;

  button.style.setProperty("--gcpro-anchor-left", `${left}px`);
  button.style.setProperty("--gcpro-anchor-top", `${top}px`);
}

function scheduleAnchorPosition() {
  if (anchorPositionScheduled) return;
  anchorPositionScheduled = true;
  requestAnimationFrame(() => {
    anchorPositionScheduled = false;
    for (const item of anchorItems) positionAnchor(item);
  });
}

function createAnchorButton(heading, labels) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "gcpro-anchor";
  button.setAttribute("aria-label", labels.copy);
  button.title = labels.copy;

  const icon = document.createElement("span");
  icon.className = "gcpro-anchor-icon";

  const linkIcon = createSvg(ANCHOR_LINK_ICON, 16);
  linkIcon.classList.add("gcpro-anchor-link");

  const checkIcon = createSvg(ANCHOR_CHECK_ICON, 16);
  checkIcon.classList.add("gcpro-anchor-check");

  icon.append(linkIcon, checkIcon);
  button.append(icon);
  button.addEventListener("click", () => copyAnchor(button, heading));

  return button;
}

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

/** Show a short confirmation at the top of the viewport. */
function showAnchorToast(text) {
  if (!document.body) return;

  if (!anchorToast) {
    anchorToast = document.createElement("span");
    anchorToast.className = "gcpro-anchor-toast";
    anchorToast.setAttribute("role", "status");
    anchorToast.setAttribute("aria-live", "polite");
    document.body.append(anchorToast);
  }

  anchorToast.textContent = text;

  // Restart the entrance if a second copy happens while the toast is still up.
  anchorToast.classList.remove("is-visible");
  void anchorToast.offsetWidth;
  anchorToast.classList.add("is-visible");

  clearTimeout(anchorToastTimer);
  anchorToastTimer = setTimeout(() => {
    anchorToast?.classList.remove("is-visible");
  }, 3000);
}

async function copyAnchor(button, heading) {
  const url =
    location.origin +
    location.pathname +
    location.search +
    "#" +
    encodeURIComponent(heading.id);

  if (!(await writeClipboard(url))) return;

  const labels = anchorLabels();
  button.classList.add("is-copied");
  button.setAttribute("aria-label", labels.copied);
  button.title = labels.copied;
  showAnchorToast(labels.toast);

  const previous = anchorCopyTimers.get(button);
  if (previous) clearTimeout(previous);

  const timer = setTimeout(() => {
    anchorCopyTimers.delete(button);
    if (!button.isConnected) return;
    button.classList.remove("is-copied");
    button.setAttribute("aria-label", labels.copy);
    button.title = labels.copy;
  }, 1600);
  anchorCopyTimers.set(button, timer);
}

function addAnchorItem(heading) {
  const labels = anchorLabels();
  const text = headingText(heading);
  const item = {
    heading,
    button: createAnchorButton(heading, labels),
    addedLabel: false,
    label: "",
    positioned: false,
    originalPosition: heading.style.position,
  };

  // The button is absolutely positioned inside the heading, so the heading has
  // to provide its containing block. Restore the inline value on the way out.
  if (getComputedStyle(heading).position === "static") {
    heading.style.position = "relative";
    item.positioned = true;
  }

  // A button inside a heading joins the heading's accessible name. Label the
  // heading explicitly so screen readers still hear just the heading text; the
  // button stays a separate, accessible control in the accessibility tree.
  if (
    !heading.hasAttribute("aria-label") &&
    !heading.hasAttribute("aria-labelledby")
  ) {
    heading.setAttribute("aria-label", text);
    item.addedLabel = true;
    item.label = text;
  }

  heading.append(item.button);
  anchorItems.push(item);
  anchorResizeObserver?.observe(heading);
  scheduleAnchorPosition();

  return item;
}

function cleanupAnchorItem(item) {
  item.button.remove();
  anchorResizeObserver?.unobserve(item.heading);

  if (
    item.addedLabel &&
    item.heading.getAttribute("aria-label") === item.label
  ) {
    item.heading.removeAttribute("aria-label");
  }

  if (item.positioned && item.heading.style.position === "relative") {
    item.heading.style.position = item.originalPosition;
  }
}

function scanHeadings() {
  if (!anchorEnabled) return;

  const scope =
    document.querySelector("main") || document.body || document.documentElement;
  if (!scope) return;

  const usedIds = new Set();

  // Drop icons whose heading disappeared, moved out of the content area, or no
  // longer qualifies, and release anything we changed on those headings.
  anchorItems = anchorItems.filter((item) => {
    if (!item.heading.isConnected || !item.button.isConnected) {
      cleanupAnchorItem(item);
      return false;
    }
    if (!scope.contains(item.heading) || !isAnchorHeading(item.heading, usedIds)) {
      cleanupAnchorItem(item);
      return false;
    }
    usedIds.add(item.heading.id);
    return true;
  });

  const known = new Set(anchorItems.map((item) => item.button));

  for (const heading of scope.querySelectorAll(ANCHOR_HEADINGS)) {
    const stale = heading.querySelector(".gcpro-anchor");
    if (stale && !known.has(stale)) stale.remove();

    if (!isAnchorHeading(heading, usedIds)) continue;

    if (heading.querySelector(".gcpro-anchor")) {
      usedIds.add(heading.id);
      continue;
    }

    known.add(addAnchorItem(heading).button);
    usedIds.add(heading.id);
  }

  // Remove any icon that is no longer attached to a heading we manage.
  for (const button of document.querySelectorAll(".gcpro-anchor")) {
    if (!known.has(button)) button.remove();
  }

  scheduleAnchorPosition();
}

function scheduleAnchorScan() {
  if (!anchorEnabled || anchorScanTimer) return;
  anchorScanTimer = setTimeout(() => {
    anchorScanTimer = 0;
    if (anchorEnabled) scanHeadings();
  }, 120);
}

function hasAnchorHeading(node) {
  if (!(node instanceof Element)) return false;
  if (node.matches(ANCHOR_HEADINGS)) return true;
  return Boolean(node.querySelector(ANCHOR_HEADINGS));
}

function startAnchorObserver() {
  anchorObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (
          mutation.target instanceof Element &&
          mutation.target.matches(ANCHOR_HEADINGS)
        ) {
          scheduleAnchorScan();
          return;
        }
        continue;
      }

      for (const node of mutation.addedNodes) {
        if (hasAnchorHeading(node)) {
          scheduleAnchorScan();
          return;
        }
      }
      for (const node of mutation.removedNodes) {
        if (hasAnchorHeading(node)) {
          scheduleAnchorScan();
          return;
        }
      }
    }
  });

  anchorObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["id"],
  });
}

function stopAnchorObserver() {
  if (anchorObserver) {
    anchorObserver.disconnect();
    anchorObserver = null;
  }
  clearTimeout(anchorScanTimer);
  anchorScanTimer = 0;
}

function applyAnchorLinks(enabled) {
  if (enabled === anchorEnabled) {
    if (enabled) scanHeadings();
    return;
  }

  anchorEnabled = enabled;

  if (enabled) {
    anchorResizeObserver = new ResizeObserver(scheduleAnchorPosition);
    startAnchorObserver();
    scanHeadings();
    document.fonts?.ready.then(scheduleAnchorPosition).catch(() => {});
  } else {
    stopAnchorObserver();
    for (const item of anchorItems) cleanupAnchorItem(item);
    anchorItems = [];
    anchorResizeObserver?.disconnect();
    anchorResizeObserver = null;
    for (const timer of anchorCopyTimers.values()) clearTimeout(timer);
    anchorCopyTimers.clear();
    clearTimeout(anchorToastTimer);
    anchorToastTimer = 0;
    anchorToast?.remove();
    anchorToast = null;
    for (const button of document.querySelectorAll(".gcpro-anchor")) {
      button.remove();
    }
  }
}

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

/* ------------------------------------------------------------- page health */

/**
 * A circular score at the bottom-left, above the link checker. The circle's
 * colour is the verdict; clicking it opens a checklist grouped by what it
 * looks at. Every check runs on the page itself, so no permission is needed.
 */

const HEALTH_GROUP_ORDER = [
  "metadata",
  "structure",
  "accessibility",
  "bilingual",
  "content",
];

const HEALTH_STATUS_ORDER = { fail: 0, warn: 1, pass: 2 };

// Rows whose value is a single ellipsised line but worth reading in full on
// hover or focus. The title row shows a warning instead of the value once the
// title is too long, so its check carries the full title separately.
const HEALTH_TIP_CHECKS = new Set(["title", "description", "keywords", "provider"]);

/**
 * Where each check's rule comes from: the Canada.ca style guide, the metadata
 * guidance, or the WCAG success criterion the check implements. A flagged row
 * links here so the reason behind the warning is one click away.
 */
const HEALTH_RULES = {
  title: {
    label: "Titles guidance (Canada.ca)",
    href: "https://design.canada.ca/specifications/information-findability/metadata.html#m2",
  },
  description: {
    label: "Descriptions guidance (Canada.ca)",
    href: "https://design.canada.ca/specifications/information-findability/metadata.html#m3",
  },
  descriptionLength: {
    label: "Descriptions guidance (Canada.ca)",
    href: "https://design.canada.ca/specifications/information-findability/metadata.html#m3",
  },
  keywords: {
    label: "Keywords guidance (Canada.ca)",
    href: "https://design.canada.ca/specifications/information-findability/metadata.html#m4",
  },
  lang: {
    label: "WCAG 3.1.1 Language of Page",
    href: "https://www.w3.org/WAI/WCAG21/Understanding/language-of-page.html",
  },
  h1: {
    label: "Style guide 5.1 (Canada.ca)",
    href: "https://design.canada.ca/style-guide/#wp5-1",
  },
  headingOrder: {
    label: "Style guide 5.1 (Canada.ca)",
    href: "https://design.canada.ca/style-guide/#wp5-1",
  },
  emptyHeading: {
    label: "Style guide 5.1 (Canada.ca)",
    href: "https://design.canada.ca/style-guide/#wp5-1",
  },
  duplicateIds: {
    label: "WCAG 4.1.1 Parsing",
    href: "https://www.w3.org/WAI/WCAG21/Understanding/parsing.html",
  },
  imageAlt: {
    label: "WCAG 1.1.1 Non-text Content",
    href: "https://www.w3.org/WAI/WCAG21/Understanding/non-text-content.html",
  },
  linkText: {
    label: "WCAG 2.4.4 Link Purpose",
    href: "https://www.w3.org/WAI/WCAG21/Understanding/link-purpose-in-context.html",
  },
  genericLink: {
    label: "Style guide 7.2 (Canada.ca)",
    href: "https://design.canada.ca/style-guide/#wp7-2",
  },
  tableCaption: {
    label: "WCAG 1.3.1 Info and Relationships",
    href: "https://www.w3.org/WAI/WCAG21/Understanding/info-and-relationships.html",
  },
  tableHeaders: {
    label: "WCAG 1.3.1 Info and Relationships",
    href: "https://www.w3.org/WAI/WCAG21/Understanding/info-and-relationships.html",
  },
  tableScope: {
    label: "WCAG technique H63",
    href: "https://www.w3.org/WAI/WCAG21/Techniques/html/H63",
  },
  tableComplex: {
    label: "WCAG technique H51 (Using table headers)",
    href: "https://www.w3.org/WAI/WCAG21/Techniques/html/H51",
  },
  tableStructure: {
    label: "WCAG 1.3.1 Info and Relationships",
    href: "https://www.w3.org/WAI/WCAG21/Understanding/info-and-relationships.html",
  },
  contrast: {
    label: "WCAG 1.4.3 Contrast (Minimum)",
    href: "https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum.html",
  },
  otherLang: {
    label: "Style guide 1.3 (Canada.ca)",
    href: "https://design.canada.ca/style-guide/#wp1-3",
  },
  headingStyle: {
    label: "Style guide 4.1.1 (Canada.ca)",
    href: "https://design.canada.ca/style-guide/#wp4-1-1",
  },
  linkQuality: {
    label: "Style guide 7.2 (Canada.ca)",
    href: "https://design.canada.ca/style-guide/#wp7-2",
  },
  pdfLabel: {
    label: "Style guide 7.2.2 (Canada.ca)",
    href: "https://design.canada.ca/style-guide/#wp7-2-2",
  },
  acronyms: {
    label: "Style guide 4.4 (Canada.ca)",
    href: "https://design.canada.ca/style-guide/#wp4-4",
  },
  newTab: {
    label: "WCAG technique G201",
    href: "https://www.w3.org/WAI/WCAG21/Techniques/general/G201",
  },
};

const HEALTH_ICONS = {
  pass: ["M20 6 9 17l-5-5"],
  warn: [
    "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
    "M12 9v4",
    "M12 17h.01",
  ],
  fail: ["M18 6 6 18", "M6 6l12 12"],
};

const HEALTH_GENERIC_LINK =
  /^(click here|here|read more|more|learn more|this link|link|cliquez ici|ici|en savoir plus|lire la suite|plus)$/i;

const HEALTH_NEW_TAB_WARNING =
  /(new (window|tab)|opens in|nouvelle fenêtre|nouvel onglet|s'ouvre dans)/i;

/** The extension's own controls, ignored by every page scan. */
const HEALTH_OWN = ".gcpro-health, .gcpro-linkcheck, .gcpro-compare, .gcpro-env";

function healthLabels() {
  return {
    title: "Page health",
    healthy: (score) => `${score}% healthy`,
    summary: (passed, total) => `${passed} of ${total} checks passed`,
    attention: (count) => `${count} to review`,
    close: "Close",
    groups: {
      metadata: "Metadata",
      structure: "Structure",
      accessibility: "Accessibility",
      bilingual: "Bilingual",
      content: "Content",
    },
    status: { pass: "Pass", warn: "Review", fail: "Fix" },
    checks: {
      title: "Page title",
      titleMissing: "The page has no title.",
      titleTooLong: (n) => `The title is ${n} characters; aim for 60 or fewer.`,
      titleOk: (value) => value,
      description: "Meta description",
      descriptionMissing:
        "No meta description. Search engines will invent one.",
      descriptionOk: (value) => value,
      descriptionLength: "Meta description length",
      descriptionLengthNone: "No description to measure.",
      descriptionLengthOk: (n) =>
        `${n} characters; within the 130-character limit.`,
      descriptionLengthLong: (n) =>
        `${n} characters; shorten to 130 or fewer.`,
      keywords: "Meta keywords",
      keywordsMissing:
        "No meta keywords. Add a few terms that describe the page.",
      keywordsOk: (value) => value,
      keywordsTooLong: (n) =>
        `${n} characters; AEM allows 400 or fewer.`,
      provider: "Content provider",
      providerMissing:
        "No content provider. Add the organisation that publishes the page (dcterms.creator).",
      providerOk: (value) => value,
      lang: "Page language",
      langMissing: "The <html> element has no lang attribute.",
      langOk: (code) => `lang="${code}"`,
      langUnexpected: (code) => `lang="${code}" is not English or French.`,
      h1: "One main heading",
      h1Ok: "One H1.",
      h1None: "No H1 on the page.",
      h1Many: (n) => `${n} H1 headings; use one.`,
      headingOrder: "Heading order",
      headingOrderOk: "No skipped levels.",
      headingOrderSkip: (from, to) => `Jumps from H${from} to H${to}.`,
      emptyHeading: "Empty headings",
      emptyHeadingNone: "Every heading has text.",
      emptyHeadingSome: (n) => `${n} heading${n === 1 ? "" : "s"} without text.`,
      duplicateIds: "Duplicate IDs",
      duplicateIdsNone: "Every id is unique.",
      duplicateIdsSome: (n, id) =>
        `${n} duplicate id${n === 1 ? "" : "s"} (for example #${id}).`,
      imageAlt: "Image alt text",
      imageAltNone: "Every image has alt text.",
      imageAltSome: (n) =>
        `${n} image${n === 1 ? "" : "s"} without an alt attribute.`,
      linkText: "Link text",
      linkTextNone: "Every link has an accessible name.",
      linkTextSome: (n) =>
        `${n} link${n === 1 ? "" : "s"} with no text or label.`,
      genericLink: "Generic link text",
      genericLinkNone: "No generic link text.",
      genericLinkSome: (n) =>
        `${n} link${n === 1 ? "" : "s"} ${n === 1 ? "says" : "say"} "click here" or similar.`,
      tableCaption: "Table captions",
      tableCaptionNone: "Every data table has a caption.",
      tableCaptionSome: (n) =>
        `${n} data table${n === 1 ? "" : "s"} without a caption.`,
      tableHeaders: "Table headers",
      tableHeadersNone: "Every data table has header cells.",
      tableHeadersSome: (n) =>
        `${n} table${n === 1 ? "" : "s"} without header cells.`,
      tableScope: "Table header scope",
      tableScopeNone: "Every header cell in simple tables declares a valid scope.",
      tableScopeSome: (n) =>
        `${n} table header${n === 1 ? "" : "s"} without a valid scope.`,
      tableComplex: "Complex table associations",
      tableComplexNone:
        "Every complex table links its cells to headers with ids.",
      tableComplexSome: (n) =>
        `${n} complex table${n === 1 ? "" : "s"} without full id/headers associations.`,
      tableStructure: "Table structure",
      tableStructureNone: "No problems in the structure of any table.",
      tableStructureSome: (n, kinds) =>
        `${n} table${n === 1 ? "" : "s"} with structural problems (${kinds}).`,
      contrast: "Text colour contrast",
      contrastNone: "No low-contrast text found.",
      contrastSome: (n) =>
        `${n} text element${n === 1 ? "" : "s"} below the WCAG AA contrast ratio.`,
      otherLang: "Other language link",
      otherLangOk: (code) => `Links to the ${code} version.`,
      otherLangMissing: "No link to the other language version.",
      headingStyle: "Heading and title style",
      headingStyleNone: "No title case, ALL CAPS or trailing punctuation.",
      headingStyleSome: (n) =>
        `${n} title or heading${n === 1 ? "" : "s"} ${
          n === 1 ? "uses" : "use"
        } title case, ALL CAPS or ${n === 1 ? "ends" : "end"} with punctuation.`,
      linkQuality: "Link text quality",
      linkQualityNone: "Link text is descriptive and distinct.",
      linkQualitySome: (count, raw, repeated) => {
        const parts = [];
        if (raw) parts.push(`${raw} with a raw URL`);
        if (repeated) parts.push(`${repeated} repeated for different pages`);
        return `${count} link${count === 1 ? "" : "s"}: ${parts.join(", ")}.`;
      },
      pdfLabel: "File links labelled",
      pdfLabelNone: "Every PDF or Office file link says its format or size.",
      pdfLabelSome: (n) =>
        `${n} file link${n === 1 ? "" : "s"} without a format or size.`,
      acronyms: "Acronyms spelled out",
      acronymsNone: "Every acronym is spelled out at first use.",
      acronymsSome: (n, list) =>
        `${n} acronym${n === 1 ? "" : "s"} used before being spelled out: ${list}.`,
      newTab: "New-tab links warned",
      newTabNone: "Every new-tab link warns the reader.",
      newTabSome: (n) =>
        `${n} link${n === 1 ? "" : "s"} open${n === 1 ? "s" : ""} in a new tab without a warning.`,
    },
  };
}

function healthScope() {
  return document.querySelector("main") || document.body;
}

function healthIsOwn(node) {
  return Boolean(node.closest?.(HEALTH_OWN));
}

function healthText(element) {
  return (element?.textContent || "").replace(/\s+/g, " ").trim();
}

function healthShort(value, limit = 90) {
  const text = String(value).replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/**
 * A short label for one element in a check's target list: its text, an image's
 * filename, a heading's level, or its id when there is nothing to read.
 */
function healthTargetLabel(target, limit = 80) {
  if (!target) return "";

  const tag = target.tagName.toLowerCase();
  const short = (value) => healthShort(value, limit);

  if (tag === "img") {
    const alt = (target.getAttribute("alt") || "").trim();
    const src = (target.getAttribute("src") || "")
      .split(/[?#]/)[0]
      .split("/")
      .pop();
    return short(alt || src || "Image");
  }

  if (tag === "table") {
    const rows = target.querySelectorAll("tr").length;
    return short(`Table, ${rows} row${rows === 1 ? "" : "s"}`);
  }

  const text =
    healthText(target) || (target.getAttribute("aria-label") || "").trim();
  if (text) return short(text);

  if (tag === "a") {
    const href = target.getAttribute("href") || "";
    try {
      return short(new URL(href, location.href).pathname || href || "Link");
    } catch {
      return short(href || "Link");
    }
  }

  if (/^h[1-6]$/.test(tag)) return `${tag.toUpperCase()} heading`;
  if (target.id) return short(`#${target.id}`);
  return short(tag);
}

/** The name a screen reader would announce for a link. */
function healthAccessibleName(anchor) {
  const text = healthText(anchor);
  if (text) return text;
  const aria = (anchor.getAttribute("aria-label") || "").trim();
  if (aria) return aria;
  const image = anchor.querySelector("img[alt]");
  if (image && image.getAttribute("alt").trim()) {
    return image.getAttribute("alt").trim();
  }
  return (anchor.getAttribute("title") || "").trim();
}

function healthDuplicateIds(scope) {
  const seen = new Set();
  const elements = [];
  let count = 0;
  let first = null;
  let id = "";

  for (const element of scope.querySelectorAll("[id]")) {
    if (!element.id) continue;
    if (seen.has(element.id)) {
      count += 1;
      elements.push(element);
      if (!first) {
        first = element;
        id = element.id;
      }
    } else {
      seen.add(element.id);
    }
  }

  return { count, first, id, elements };
}

function healthHeadingSkip(scope) {
  let previous = 1;

  for (const heading of scope.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (healthIsOwn(heading)) continue;
    const level = Number(heading.tagName[1]);
    if (previous && level > previous + 1) {
      return { from: previous, to: level, target: heading };
    }
    previous = level;
  }

  return null;
}

function healthEmptyHeadings(scope) {
  return [...scope.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter(
    (heading) => {
      if (healthIsOwn(heading)) return false;
      if (healthText(heading)) return false;
      const image = heading.querySelector("img[alt]");
      return !(image && image.getAttribute("alt").trim());
    }
  );
}

function healthImagesWithoutAlt(scope) {
  return [...scope.querySelectorAll("img")].filter(
    (image) => !healthIsOwn(image) && !image.hasAttribute("alt")
  );
}

function healthLinksWithoutName(scope) {
  return [...scope.querySelectorAll("a[href]")].filter(
    (anchor) => !healthIsOwn(anchor) && !healthAccessibleName(anchor)
  );
}

function healthGenericLinks(scope) {
  return [...scope.querySelectorAll("a[href]")].filter((anchor) => {
    if (healthIsOwn(anchor)) return false;
    const aria = (anchor.getAttribute("aria-label") || "").trim();
    if (aria && !HEALTH_GENERIC_LINK.test(aria)) return false;
    return HEALTH_GENERIC_LINK.test(
      healthText(anchor).replace(/[.!?]+$/, "")
    );
  });
}

/**
 * One table laid out as a grid: its caption, header cells and rows, where
 * each cell lands once spans are resolved, and whether the table is complex.
 * A table is complex when a cell spans rows or columns or when more than one
 * row heads the data; simple tables head themselves with `scope`, complex
 * ones need `id`/`headers` associations, so the checks below judge each kind
 * by its own rules instead of demanding scope everywhere.
 */
function healthTableModels(scope) {
  const spanOf = (cell, attribute) => {
    const value = parseInt(cell.getAttribute(attribute), 10);
    return Number.isFinite(value) && value > 0 ? value : 1;
  };

  return [...scope.querySelectorAll("table")]
    .filter((table) => !healthIsOwn(table))
    .map((table) => {
      const own = (nodes) =>
        [...nodes].filter(
          (node) => node.closest("table") === table && !healthIsOwn(node)
        );

      const captions = [...table.children].filter(
        (child) => child.tagName === "CAPTION" && !healthIsOwn(child)
      );
      const caption = captions[0] || null;
      const ariaName =
        (table.getAttribute("aria-label") || "").trim() ||
        (table.getAttribute("aria-labelledby") || "")
          .split(/\s+/)
          .map((id) => healthText(document.getElementById(id)))
          .filter(Boolean)
          .join(" ");

      const rows = own(table.querySelectorAll("tr"));
      const cellsByRow = rows.map((row) =>
        own(row.querySelectorAll(":scope > th, :scope > td"))
      );
      const headerCells = own(table.querySelectorAll("th"));
      const dataCells = own(table.querySelectorAll("td"));
      const allCells = [...headerCells, ...dataCells];

      let leadingHeaderRows = 0;
      for (const cells of cellsByRow) {
        if (cells.length && cells.every((cell) => cell.tagName === "TH")) {
          leadingHeaderRows += 1;
        } else break;
      }
      const theadRows = own(table.querySelectorAll("thead tr")).length;
      const headerRowCount = Math.max(leadingHeaderRows, theadRows);
      const hasSpans = allCells.some(
        (cell) => spanOf(cell, "colspan") > 1 || spanOf(cell, "rowspan") > 1
      );
      const complex = hasSpans || headerRowCount > 1;

      // Place every cell on the grid, carrying row spans down, and note where
      // the authoring disagrees with the grid: cells landing on top of a
      // carried span, spans running past the last row, and rows left short.
      const kinds = new Set();
      const placement = new Map();
      const occupied = new Set();
      let width = 0;

      cellsByRow.forEach((cells, rowIndex) => {
        let column = 0;
        for (const cell of cells) {
          while (occupied.has(`${rowIndex}:${column}`)) column += 1;

          const colspan = spanOf(cell, "colspan");
          const rowspan = spanOf(cell, "rowspan");
          placement.set(cell, { row: rowIndex, column, colspan, rowspan });

          for (let r = rowIndex; r < rowIndex + rowspan; r += 1) {
            for (let c = column; c < column + colspan; c += 1) {
              const key = `${r}:${c}`;
              if (occupied.has(key)) kinds.add("overlapping cells");
              occupied.add(key);
            }
          }
          if (rowIndex + rowspan > rows.length) kinds.add("rowspan past the last row");

          column += colspan;
          width = Math.max(width, column);
        }
      });

      if (width > 0) {
        for (let r = 0; r < rows.length; r += 1) {
          let filled = 0;
          for (let c = 0; c < width; c += 1) {
            if (occupied.has(`${r}:${c}`)) filled += 1;
          }
          if (filled < width) kinds.add("rows with missing cells");
        }
      }

      if (captions.length > 1) kinds.add("more than one caption");
      if (caption && table.firstElementChild !== caption) {
        kinds.add("caption is not the table's first child");
      }
      if (headerCells.some((cell) => !healthText(cell))) {
        kinds.add("empty header cells");
      }
      // Style guide 5.3: a blank data cell gives a screen-reader user no
      // value and no explanation ("no data", "0" and "n/a" are fine). Only
      // data tables count — one with header cells, as in the caption check —
      // and a cell holding an image, control or link is not blank even when
      // it has no text.
      const blankDataCells = headerCells.length
        ? dataCells.filter(
            (cell) =>
              !healthText(cell) &&
              !cell.querySelector(
                "img, input, select, textarea, button, a[href], svg, video, audio, iframe"
              )
          )
        : [];
      if (blankDataCells.length) kinds.add("blank data cells");
      if (table.querySelectorAll("table").length) kinds.add("a table nested in a cell");
      if (table.hasAttribute("summary")) kinds.add("the obsolete summary attribute");

      // Associations for a complex table: every header cell needs an id,
      // every data cell needs headers naming those ids, and every name in
      // `headers` must resolve to a header cell in this table.
      const headerIds = new Set(
        headerCells.map((cell) => cell.id).filter(Boolean)
      );
      const referenced = new Set();
      for (const cell of allCells) {
        for (const id of (cell.getAttribute("headers") || "").split(/\s+/)) {
          if (id) referenced.add(id);
        }
      }
      const complexIssues = new Set();
      if (complex) {
        if (headerCells.some((cell) => !cell.id)) complexIssues.add("headers without ids");
        if (dataCells.some((cell) => !(cell.getAttribute("headers") || "").trim())) {
          complexIssues.add("cells without headers");
        }
        for (const cell of allCells) {
          for (const id of (cell.getAttribute("headers") || "").split(/\s+/)) {
            if (id && !headerIds.has(id)) complexIssues.add("headers pointing nowhere");
          }
        }
        const seenIds = new Set();
        for (const cell of headerCells) {
          if (!cell.id) continue;
          if (seenIds.has(cell.id)) complexIssues.add("duplicate header ids");
          seenIds.add(cell.id);
        }
      }

      return {
        table,
        captions,
        caption,
        captionText: caption ? healthText(caption) : "",
        ariaName,
        rows,
        cellsByRow,
        headerCells,
        dataCells,
        blankDataCells,
        allCells,
        headerRowCount,
        complex,
        placement,
        kinds,
        complexIssues,
        referenced,
      };
    });
}

function healthOtherLanguage() {
  const current = (document.documentElement.lang || "")
    .slice(0, 2)
    .toLowerCase();
  const candidates = document.querySelectorAll(
    'link[rel="alternate"][hreflang], .wb-lng a[lang], a[lang][href]'
  );
  let fallback = null;

  for (const element of candidates) {
    const code = (
      element.getAttribute("hreflang") ||
      element.getAttribute("lang") ||
      ""
    )
      .slice(0, 2)
      .toLowerCase();
    if (!code || code === current) continue;
    // The head's alternate link is not on the page, so it cannot be a jump
    // target; a visible language link is preferred when there is one.
    if (element.tagName === "A") return { element, code };
    if (!fallback) fallback = { element: null, code };
  }

  return fallback;
}

function healthFileLinks(scope) {
  const formats = [
    { pattern: /\.pdf$/i, words: /\bpdf\b/i },
    { pattern: /\.docx?$/i, words: /\b(?:docx?|word)\b/i },
    { pattern: /\.xlsx?$/i, words: /\b(?:xlsx?|excel)\b/i },
    { pattern: /\.pptx?$/i, words: /\b(?:pptx?|powerpoint)\b/i },
    {
      pattern: /\.(?:odt|ods|odp)$/i,
      words: /\b(?:od[tp]|ods|odf|openoffice|libreoffice)\b/i,
    },
  ];
  return [...scope.querySelectorAll("a[href]")].filter((anchor) => {
    if (healthIsOwn(anchor)) return false;

    let url;
    try {
      url = new URL(anchor.getAttribute("href"), location.href);
    } catch {
      return false;
    }
    const format = formats.find(({ pattern }) => pattern.test(url.pathname));
    if (!format) return false;

    const name = `${healthText(anchor)} ${
      anchor.getAttribute("aria-label") || ""
    } ${anchor.getAttribute("title") || ""}`.toLowerCase();
    return (
      !format.words.test(name) &&
      !/\d+(\.\d+)?\s*(kb|mb|gb|ko|mo|go)\b/i.test(name)
    );
  });
}

function healthNewTabLinks(scope) {
  return [...scope.querySelectorAll('a[href][target="_blank"]')].filter(
    (anchor) => {
      if (healthIsOwn(anchor)) return false;
      const name = `${healthText(anchor)} ${
        anchor.getAttribute("aria-label") || ""
      } ${anchor.getAttribute("title") || ""}`;
      return !HEALTH_NEW_TAB_WARNING.test(name);
    }
  );
}

const HEALTH_TITLE_STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "of", "for", "to", "in", "on", "at", "by",
  "with", "from", "as", "is", "are", "i",
  "le", "la", "les", "de", "des", "du", "et", "à", "au", "aux", "en", "sur",
  "pour", "par", "dans", "est", "sont", "un", "une",
]);
const HEALTH_PROPER_NOUNS = new Set([
  "canada", "canadian", "english", "french", "indigenous", "inuit",
  "métis", "metis",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
  "sunday", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi",
  "dimanche",
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december", "janvier", "février",
  "fevrier", "mars", "avril", "mai", "juin", "juillet", "août", "aout",
  "septembre", "octobre", "novembre", "décembre", "decembre",
]);

/**
 * Title case where the style guide wants sentence case: nearly every
 * content word capitalized. Stopwords, proper nouns, acronyms and words
 * with digits do not count either way, and short headings are left alone
 * because names like "Public Health Agency of Canada" are proper nouns.
 */
function healthIsTitleCase(text) {
  let content = 0;
  let capitalized = 0;
  for (const raw of String(text).split(/\s+/)) {
    const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!word || /\d/.test(word)) continue;
    const lower = word.toLowerCase();
    if (HEALTH_TITLE_STOPWORDS.has(lower) || HEALTH_PROPER_NOUNS.has(lower)) {
      continue;
    }
    if (word === word.toUpperCase() && /[\p{Lu}]/u.test(word)) continue;
    content += 1;
    if (/^[\p{Lu}][\p{Ll}'’.-]*$/u.test(word)) capitalized += 1;
  }
  return content >= 5 && capitalized >= 4 && capitalized / content >= 0.8;
}

/**
 * A heading or title that breaks the Canada.ca style guide in a way a regex
 * can see: it ends with sentence punctuation, the whole string shouts in
 * ALL CAPS, or it is set in title case instead of sentence case. A trailing
 * colon is left alone because Canada.ca uses label headings such as
 * "From:"; a campaign slogan may also end in "!". Acronyms such as EI or
 * PDF are not treated as shouting.
 */
function healthStyleProblem(text) {
  const value = String(text).replace(/\s+/g, " ").trim();
  if (!value) return null;
  if (/[.;,]$/.test(value)) return "punctuation";

  const letters = value.replace(/[\u0300-\u036f]/g, "");
  if (
    letters.length >= 6 &&
    letters === letters.toUpperCase() &&
    letters !== letters.toLowerCase()
  ) {
    return "caps";
  }

  if (healthIsTitleCase(value)) return "titlecase";

  return null;
}

function healthHeadingStyleIssues(scope) {
  const issues = [];

  const title = (document.title || "").trim();
  if (healthStyleProblem(title)) issues.push({ element: null, text: title });

  for (const heading of scope.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (healthIsOwn(heading)) continue;
    const text = healthText(heading);
    if (healthStyleProblem(text)) issues.push({ element: heading, text });
  }

  return issues;
}

/**
 * Acronyms used in body text before being spelled out, per Style Guide 4.4
 * (long form first, abbreviation in parentheses). Headings and tables are
 * left out — titles routinely use short forms and tables abbreviate for
 * space — as are one-off mentions and a few ubiquitous names. A first use
 * counts as introduced when the acronym sits in parentheses or is followed
 * by a parenthetical expansion.
 */
function healthAcronymIssues(scope) {
  const allow = new Set(["COVID", "US", "OK", "ID"]);
  const segments = [];
  const styles = new Map();
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);

  let inReferences = false;
  let referencesLevel = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue || "";
    if (!text.trim()) continue;
    const parent = node.parentElement;
    if (!parent || healthIsOwn(parent)) continue;
    const heading = parent.closest("h1, h2, h3, h4, h5, h6");
    if (heading) {
      const level = Number(heading.tagName[1]);
      if (/references?|footnotes?/i.test(healthText(heading))) {
        inReferences = true;
        referencesLevel = level;
      } else if (level <= referencesLevel) {
        inReferences = false;
        referencesLevel = 0;
      }
      continue;
    }
    if (inReferences) continue;
    if (parent.closest("table, script, style, noscript, [hidden]")) {
      continue;
    }
    let style = styles.get(parent);
    if (!style) {
      style = getComputedStyle(parent);
      styles.set(parent, style);
    }
    if (style.display === "none" || style.visibility === "hidden") continue;
    segments.push({ text, element: parent });
  }
  if (!segments.length) return [];

  let joined = "";
  const spans = [];
  for (const segment of segments) {
    const start = joined.length;
    joined += (joined ? " " : "") + segment.text.replace(/\s+/g, " ");
    spans.push({ start, end: joined.length, element: segment.element });
  }

  const found = new Map();
  const tokenPattern = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]{1,9}(?![A-Za-z0-9])/g;
  let match;
  while ((match = tokenPattern.exec(joined)) !== null) {
    const token = match[0];
    if (allow.has(token)) continue;
    // Two-letter tokens are mostly initials and fragments; EI and TB are
    // the common two-letter acronyms worth spelling out on these pages.
    if (
      token.replace(/[^A-Z]/g, "").length < 3 &&
      token !== "EI" &&
      token !== "TB"
    ) {
      continue;
    }
    const record = found.get(token) || {
      count: 0,
      firstIndex: match.index,
      element: null,
    };
    record.count += 1;
    if (record.count === 1) {
      const span =
        spans.find(
          (entry) => match.index >= entry.start && match.index < entry.end
        ) || spans[spans.length - 1];
      record.element = span?.element || null;
    }
    found.set(token, record);
  }

  const issues = [];
  for (const [token, record] of found) {
    if (record.count < 2 || !record.element) continue;
    const window = joined.slice(
      Math.max(0, record.firstIndex - 180),
      record.firstIndex + token.length + 90
    );
    const inParens = new RegExp(
      `\\([^()]*\\b${token}\\b[^()]*\\)`
    ).test(window);
    const after = joined.slice(
      record.firstIndex + token.length,
      record.firstIndex + token.length + 90
    );
    const expansion = /^\s*\(([^()]*)\)/.exec(after);
    const introduced =
      inParens ||
      (expansion &&
        expansion[1].trim().length >= 12 &&
        /\s/.test(expansion[1].trim()));
    if (!introduced) {
      issues.push({ token, element: record.element, index: record.firstIndex });
    }
  }
  issues.sort((a, b) => a.index - b.index);
  return issues;
}

/**
 * Link text that is hard to scan or ambiguous: a raw URL as the label, or the
 * same label pointing at different pages. Generic labels ("read more") have
 * their own check.
 */
function healthLinkTextIssues(scope) {
  const raw = new Set();
  const groups = new Map();

  for (const anchor of scope.querySelectorAll("a[href]")) {
    if (healthIsOwn(anchor)) continue;
    const name = healthAccessibleName(anchor);
    if (!name) continue;

    if (
      /^(https?:\/\/|www\.)\S+$/i.test(name) ||
      /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(name)
    ) {
      raw.add(anchor);
    }

    let href;
    try {
      href = new URL(anchor.getAttribute("href"), location.href).href;
    } catch {
      href = anchor.getAttribute("href") || "";
    }
    href = href.replace(/#.*$/, "");

    const key = name.toLowerCase();
    const group = groups.get(key) || { hrefs: new Set(), anchors: [] };
    group.hrefs.add(href);
    group.anchors.push(anchor);
    groups.set(key, group);
  }

  const repeated = new Set();
  for (const group of groups.values()) {
    if (group.hrefs.size > 1) {
      for (const anchor of group.anchors) repeated.add(anchor);
    }
  }

  return {
    links: [...new Set([...raw, ...repeated])],
    raw: raw.size,
    repeated: repeated.size,
  };
}

/** Parse a computed rgb()/rgba() colour into channels. */
function healthColor(value) {
  const match = String(value).match(
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i
  );
  if (!match) return null;
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] === undefined ? 1 : Number(match[4]),
  };
}

function healthLuminance(color) {
  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(color.r) +
    0.7152 * channel(color.g) +
    0.0722 * channel(color.b)
  );
}

function healthContrastRatio(a, b) {
  const one = healthLuminance(a);
  const two = healthLuminance(b);
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

function healthBlend(top, bottom) {
  const alpha = top.a + bottom.a * (1 - top.a);
  if (!alpha) return { r: 255, g: 255, b: 255, a: 1 };
  const mix = (key) =>
    (top[key] * top.a + bottom[key] * bottom.a * (1 - top.a)) / alpha;
  return { r: mix("r"), g: mix("g"), b: mix("b"), a: alpha };
}

/**
 * The colour actually behind a run of text: the nearest backgrounds, blended
 * from the farthest to the closest. A background image can change the answer
 * unpredictably, so text over one is skipped rather than guessed at.
 */
function healthBackdrop(element, styles) {
  const layers = [];
  let node = element;

  while (node && node.nodeType === 1) {
    const style = styles.get(node) || getComputedStyle(node);
    styles.set(node, style);
    if (style.backgroundImage && style.backgroundImage !== "none") return null;
    const color = healthColor(style.backgroundColor);
    if (color && color.a > 0) {
      layers.push(color);
      if (color.a >= 0.999) break;
    }
    node = node.parentElement;
  }

  let backdrop = layers.length
    ? layers[layers.length - 1]
    : { r: 255, g: 255, b: 255, a: 1 };
  if (backdrop.a < 1) {
    backdrop = healthBlend(backdrop, { r: 255, g: 255, b: 255, a: 1 });
  }
  for (let i = layers.length - 2; i >= 0; i -= 1) {
    backdrop = healthBlend(layers[i], backdrop);
  }
  return backdrop;
}

/**
 * Text that falls under the WCAG AA contrast ratio: 4.5:1 for body text and
 * 3:1 for large text. It is a heuristic: computed colours only, so text over
 * images, gradients or with webfont tricks is skipped.
 */
function healthContrastIssues(scope) {
  const styles = new Map();
  const checked = new Set();
  const issues = [];
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  let remaining = 5000;

  for (let node = walker.nextNode(); node && remaining > 0; node = walker.nextNode()) {
    if (!(node.nodeValue || "").trim()) continue;
    const element = node.parentElement;
    if (!element || checked.has(element) || healthIsOwn(element)) continue;
    checked.add(element);
    remaining -= 1;

    const style = styles.get(element) || getComputedStyle(element);
    styles.set(element, style);
    if (
      style.display === "none" ||
      style.visibility !== "visible" ||
      style.opacity === "0" ||
      !element.getClientRects().length
    ) {
      continue;
    }

    const color = healthColor(style.color);
    if (!color || color.a === 0) continue;

    const backdrop = healthBackdrop(element, styles);
    if (!backdrop) continue;

    const size = parseFloat(style.fontSize) || 16;
    const weight = Number(style.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const threshold = large ? 3 : 4.5;
    const ratio = healthContrastRatio(color, backdrop);

    if (ratio + 0.01 < threshold) {
      issues.push({ element, ratio, threshold });
    }
  }

  return issues;
}

function collectHealthChecks() {
  const labels = healthLabels();
  const c = labels.checks;
  const scope = healthScope();
  const checks = [];

  const add = (
    id,
    group,
    status,
    label,
    detail,
    target = null,
    tip = "",
    targets = []
  ) => {
    checks.push({ id, group, status, label, detail, target, tip, targets });
  };

  /* Metadata */
  const title = (document.title || "").trim();
  // AEM appends " - Canada.ca" automatically; the Canada.ca metadata
  // guidance limit (60 characters, including spaces) applies to the
  // authored title, so measure without that suffix.
  const authoredTitle = title.replace(/\s*-\s*Canada\.ca$/i, "").trim();
  add(
    "title",
    "metadata",
    title ? (authoredTitle.length > 60 ? "warn" : "pass") : "fail",
    c.title,
    title
      ? authoredTitle.length > 60
        ? c.titleTooLong(authoredTitle.length)
        : c.titleOk(healthShort(title))
      : c.titleMissing,
    null,
    title
  );

  const description =
    document
      .querySelector('meta[name="description" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() || "";
  add(
    "description",
    "metadata",
    description ? "pass" : "warn",
    c.description,
    description ? c.descriptionOk(description) : c.descriptionMissing
  );

  const descriptionLimit = 130;
  add(
    "descriptionLength",
    "metadata",
    !description || description.length <= descriptionLimit ? "pass" : "warn",
    c.descriptionLength,
    !description
      ? c.descriptionLengthNone
      : description.length > descriptionLimit
        ? c.descriptionLengthLong(description.length)
        : c.descriptionLengthOk(description.length)
  );

  const keywords =
    document
      .querySelector('meta[name="keywords" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() || "";
  add(
    "keywords",
    "metadata",
    keywords && keywords.length <= 400 ? "pass" : "warn",
    c.keywords,
    !keywords
      ? c.keywordsMissing
      : keywords.length > 400
        ? c.keywordsTooLong(keywords.length)
        : c.keywordsOk(keywords)
  );

  // The author-settings branch names the publisher precisely; the published
  // meta creators name the department, so they stand in only without it.
  const provider =
    healthAuthorProvider ||
    document
      .querySelector('meta[name="dcterms.creator" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() ||
    document
      .querySelector('meta[name="creator" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() ||
    document
      .querySelector('meta[property="dcterms:creator" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() ||
    "";
  add(
    "provider",
    "metadata",
    provider ? "pass" : "warn",
    c.provider,
    provider ? c.providerOk(healthShort(provider)) : c.providerMissing,
    null,
    provider
  );

  const lang = (document.documentElement.lang || "").trim();
  const langStatus = !lang ? "fail" : /^(en|fr)\b/i.test(lang) ? "pass" : "warn";
  add(
    "lang",
    "metadata",
    langStatus,
    c.lang,
    !lang
      ? c.langMissing
      : langStatus === "pass"
        ? c.langOk(lang)
        : c.langUnexpected(lang)
  );

  /* Structure */
  const allHeadings = [...scope.querySelectorAll("h1")].filter(
    (heading) => !healthIsOwn(heading)
  );
  // Templates can emit a visually hidden duplicate H1 (wb-inv); the style
  // guide's one-H1 rule is about the page's visible title, and the
  // duplicate-id check still reports the shared id. Count visible H1s,
  // falling back to all of them when none is visible.
  const visibleHeadings = allHeadings.filter((heading) => {
    if (
      heading.classList.contains("wb-inv") ||
      heading.hidden ||
      heading.getAttribute("aria-hidden") === "true"
    ) {
      return false;
    }
    const style = getComputedStyle(heading);
    return style.display !== "none" && style.visibility !== "hidden";
  });
  const headings = visibleHeadings.length ? visibleHeadings : allHeadings;
  add(
    "h1",
    "structure",
    headings.length === 1 ? "pass" : "fail",
    c.h1,
    !headings.length
      ? c.h1None
      : headings.length > 1
        ? c.h1Many(headings.length)
        : c.h1Ok,
    headings[0] || null,
    "",
    headings
  );

  const skip = healthHeadingSkip(scope);
  add(
    "headingOrder",
    "structure",
    skip ? "fail" : "pass",
    c.headingOrder,
    skip ? c.headingOrderSkip(skip.from, skip.to) : c.headingOrderOk,
    skip?.target || null
  );

  const emptyHeadings = healthEmptyHeadings(scope);
  add(
    "emptyHeading",
    "structure",
    emptyHeadings.length ? "warn" : "pass",
    c.emptyHeading,
    emptyHeadings.length
      ? c.emptyHeadingSome(emptyHeadings.length)
      : c.emptyHeadingNone,
    emptyHeadings[0] || null,
    "",
    emptyHeadings
  );

  const duplicates = healthDuplicateIds(scope);
  add(
    "duplicateIds",
    "structure",
    duplicates.count ? "fail" : "pass",
    c.duplicateIds,
    duplicates.count
      ? c.duplicateIdsSome(duplicates.count, duplicates.id)
      : c.duplicateIdsNone,
    duplicates.first,
    "",
    duplicates.elements
  );

  /* Accessibility */
  const images = healthImagesWithoutAlt(scope);
  add(
    "imageAlt",
    "accessibility",
    images.length ? "fail" : "pass",
    c.imageAlt,
    images.length ? c.imageAltSome(images.length) : c.imageAltNone,
    images[0] || null,
    "",
    images
  );

  const unnamed = healthLinksWithoutName(scope);
  add(
    "linkText",
    "accessibility",
    unnamed.length ? "fail" : "pass",
    c.linkText,
    unnamed.length ? c.linkTextSome(unnamed.length) : c.linkTextNone,
    unnamed[0] || null,
    "",
    unnamed
  );

  const generic = healthGenericLinks(scope);
  add(
    "genericLink",
    "accessibility",
    generic.length ? "warn" : "pass",
    c.genericLink,
    generic.length ? c.genericLinkSome(generic.length) : c.genericLinkNone,
    generic[0] || null,
    "",
    generic
  );

  const tableModels = healthTableModels(scope);

  // A data table is one with header cells; its title belongs in a caption.
  const uncaptained = tableModels.filter(
    (model) =>
      model.headerCells.length > 0 && !model.captionText && !model.ariaName
  );
  add(
    "tableCaption",
    "accessibility",
    uncaptained.length ? "warn" : "pass",
    c.tableCaption,
    uncaptained.length
      ? c.tableCaptionSome(uncaptained.length)
      : c.tableCaptionNone,
    uncaptained[0]?.table || null,
    "",
    uncaptained.map((model) => model.table)
  );

  const headerless = tableModels.filter(
    (model) => model.rows.length > 1 && model.headerCells.length === 0
  );
  add(
    "tableHeaders",
    "accessibility",
    headerless.length ? "warn" : "pass",
    c.tableHeaders,
    headerless.length
      ? c.tableHeadersSome(headerless.length)
      : c.tableHeadersNone,
    headerless[0]?.table || null,
    "",
    headerless.map((model) => model.table)
  );

  // Simple tables declare their headers with scope; complex ones associate
  // cells with ids instead, which the complex check below judges. A scope on
  // a data cell is invalid anywhere.
  const scopeIssues = [];
  for (const model of tableModels) {
    for (const cell of model.allCells) {
      if (cell.tagName === "TD") {
        if (cell.hasAttribute("scope")) scopeIssues.push(cell);
        continue;
      }
      if (model.complex) continue;

      const value = (cell.getAttribute("scope") || "").trim().toLowerCase();
      const placed = model.placement.get(cell);
      const valid = /^(row|col|rowgroup|colgroup)$/.test(value);
      const directed =
        value === "row"
          ? placed && placed.column === 0
          : value === "col"
            ? placed &&
              (cell.closest("thead") !== null ||
                placed.row < model.headerRowCount)
            : valid;
      if (!valid || !directed) {
        if (!(cell.id && model.referenced.has(cell.id))) {
          scopeIssues.push(cell);
        }
      }
    }
  }
  add(
    "tableScope",
    "accessibility",
    scopeIssues.length ? "warn" : "pass",
    c.tableScope,
    scopeIssues.length
      ? c.tableScopeSome(scopeIssues.length)
      : c.tableScopeNone,
    scopeIssues[0] || null,
    "",
    scopeIssues
  );

  const complexTables = tableModels.filter((model) => model.complexIssues.size > 0);
  add(
    "tableComplex",
    "accessibility",
    complexTables.length ? "fail" : "pass",
    c.tableComplex,
    complexTables.length
      ? c.tableComplexSome(complexTables.length)
      : c.tableComplexNone,
    complexTables[0]?.table || null,
    "",
    complexTables.map((model) => model.table)
  );

  const structureTables = tableModels.filter((model) => model.kinds.size > 0);
  const structureKinds = [
    ...new Set(structureTables.flatMap((model) => [...model.kinds])),
  ].join(", ");
  add(
    "tableStructure",
    "accessibility",
    structureTables.length ? "warn" : "pass",
    c.tableStructure,
    structureTables.length
      ? c.tableStructureSome(structureTables.length, structureKinds)
      : c.tableStructureNone,
    structureTables[0]?.table || null,
    "",
    structureTables.map((model) => model.table)
  );

  const contrast = healthContrastIssues(scope);
  add(
    "contrast",
    "accessibility",
    contrast.length ? "warn" : "pass",
    c.contrast,
    contrast.length ? c.contrastSome(contrast.length) : c.contrastNone,
    contrast[0]?.element || null,
    "",
    contrast.map((issue) => issue.element).filter(Boolean)
  );

  /* Bilingual */
  const other = healthOtherLanguage();
  add(
    "otherLang",
    "bilingual",
    other ? "pass" : "warn",
    c.otherLang,
    other ? c.otherLangOk(other.code) : c.otherLangMissing,
    other?.element || null
  );

  /* Content */
  const styleIssues = healthHeadingStyleIssues(scope);
  add(
    "headingStyle",
    "content",
    styleIssues.length ? "warn" : "pass",
    c.headingStyle,
    styleIssues.length
      ? c.headingStyleSome(styleIssues.length)
      : c.headingStyleNone,
    styleIssues.find((issue) => issue.element)?.element || null,
    "",
    styleIssues.map((issue) => issue.element).filter(Boolean)
  );

  const acronyms = healthAcronymIssues(scope);
  add(
    "acronyms",
    "content",
    acronyms.length ? "warn" : "pass",
    c.acronyms,
    acronyms.length
      ? c.acronymsSome(
          acronyms.length,
          acronyms
            .slice(0, 4)
            .map((issue) => issue.token)
            .join(", ") +
            (acronyms.length > 4 ? ` and ${acronyms.length - 4} more` : "")
        )
      : c.acronymsNone,
    acronyms[0]?.element || null,
    "",
    acronyms.map((issue) => issue.element).filter(Boolean)
  );

  const linkText = healthLinkTextIssues(scope);
  add(
    "linkQuality",
    "content",
    linkText.links.length ? "warn" : "pass",
    c.linkQuality,
    linkText.links.length
      ? c.linkQualitySome(linkText.links.length, linkText.raw, linkText.repeated)
      : c.linkQualityNone,
    linkText.links[0] || null,
    "",
    linkText.links
  );

  const pdfs = healthFileLinks(scope);
  add(
    "pdfLabel",
    "content",
    pdfs.length ? "warn" : "pass",
    c.pdfLabel,
    pdfs.length ? c.pdfLabelSome(pdfs.length) : c.pdfLabelNone,
    pdfs[0] || null,
    "",
    pdfs
  );

  const newTabs = healthNewTabLinks(scope);
  add(
    "newTab",
    "content",
    newTabs.length ? "warn" : "pass",
    c.newTab,
    newTabs.length ? c.newTabSome(newTabs.length) : c.newTabNone,
    newTabs[0] || null,
    "",
    newTabs
  );

  return checks;
}

function healthScore(checks) {
  let credit = 0;
  let passed = 0;
  let warnings = 0;
  let failures = 0;

  for (const check of checks) {
    if (check.status === "pass") {
      credit += 1;
      passed += 1;
    } else if (check.status === "warn") {
      credit += 0.5;
      warnings += 1;
    } else {
      failures += 1;
    }
  }

  const total = checks.length;
  return {
    score: total ? Math.round((credit / total) * 100) : 0,
    total,
    passed,
    warnings,
    failures,
  };
}

function healthState(score) {
  if (score >= 90) return "good";
  if (score >= 70) return "warn";
  return "bad";
}

/**
 * Draw one arc of the score ring. The ring has a 100-unit circumference, so
 * every segment takes a share of the checks: passes green, warnings amber,
 * failures red. A page with no problems is a single green ring.
 */
function setHealthSegment(arc, size, offset) {
  if (!arc) return;
  const length = Math.max(0, Math.min(100, size));
  arc.style.strokeDasharray = `${length} ${100 - length}`;
  arc.style.strokeDashoffset = String(-offset);
  arc.style.visibility = length > 0 ? "" : "hidden";
}

function updateHealthUI() {
  if (!healthRoot) return;

  const labels = healthLabels();
  const counts = healthScore(healthResults);
  const state = healthState(counts.score);
  const attention = counts.warnings + counts.failures;

  healthRoot.dataset.state = state;
  healthValue.textContent = `${counts.score}%`;
  healthChip.textContent = labels.attention(attention);
  healthChip.dataset.state = counts.failures
    ? "bad"
    : counts.warnings
      ? "warn"
      : "good";
  healthChip.hidden = attention === 0;
  healthScoreChip.textContent = `${counts.score}%`;
  healthScoreChip.dataset.state = state;

  const total = counts.total || 1;
  const passSize = (counts.passed / total) * 100;
  const warnSize = (counts.warnings / total) * 100;
  const failSize = (counts.failures / total) * 100;
  setHealthSegment(healthArcPass, passSize, 0);
  setHealthSegment(healthArcWarn, warnSize, passSize);
  setHealthSegment(healthArcFail, failSize, passSize + warnSize);

  const label = `${labels.title}: ${labels.healthy(counts.score)}${
    attention ? ` · ${labels.attention(attention)}` : ""
  }`;
  healthButton.setAttribute("aria-label", label);
  healthButton.title = label;

  healthSummary.textContent = `${labels.summary(
    counts.passed,
    counts.total
  )}${attention ? ` · ${labels.attention(attention)}` : ""}`;

  const announcement = `${labels.healthy(counts.score)} · ${labels.summary(
    counts.passed,
    counts.total
  )}`;
  if (healthLive && healthLive.textContent !== announcement) {
    healthLive.textContent = announcement;
  }

  if (healthOpen) renderHealthPanel();
}

function showHealthTarget(target) {
  if (!target || !target.isConnected) return;

  revealCollapsedTarget(target);

  target.scrollIntoView({
    behavior: scrollBehavior(),
    block: "center",
    inline: "nearest",
  });

  if (healthFlashNode && healthFlashNode !== target) {
    healthFlashNode.classList.remove("gcpro-health-flash");
  }
  healthFlashNode = target;
  target.classList.add("gcpro-health-flash");

  clearTimeout(healthFlashTimer);
  healthFlashTimer = setTimeout(() => {
    healthFlashTimer = 0;
    if (healthFlashNode === target) {
      target.classList.remove("gcpro-health-flash");
      healthFlashNode = null;
    }
  }, 1800);

  if (target.matches("a[href], button, input, select, textarea, [tabindex]")) {
    target.focus({ preventScroll: true });
  }
}

/**
 * Show one row's full text in a small tooltip beside it. The panel is
 * overflow:hidden, so the tip lives on <body> and is positioned from the row's
 * viewport rect. It sits to the right of the row when there is room, so it
 * stays clear of the checks below, then falls back to the left, then above or
 * below on narrow screens.
 */
function showHealthTip(target, text) {
  if (!healthTip || !text) return;

  healthTip.textContent = text;
  healthTip.hidden = false;

  const rect = target.getBoundingClientRect();
  const tip = healthTip.getBoundingClientRect();
  const margin = 8;
  const gap = 8;
  const clampLeft = (value) =>
    Math.min(Math.max(value, margin), window.innerWidth - tip.width - margin);

  let left = rect.right + gap;
  let top = rect.top;

  if (left + tip.width > window.innerWidth - margin) {
    const leftSide = rect.left - tip.width - gap;
    if (leftSide >= margin) {
      left = leftSide;
    } else {
      // No room on either side: sit under the row, or above it near the
      // bottom of the window.
      left = clampLeft(rect.left);
      top = rect.bottom + 6;
      if (top + tip.height > window.innerHeight - margin) {
        top = rect.top - tip.height - 6;
      }
    }
  }

  healthTip.style.left = `${Math.round(clampLeft(left))}px`;
  healthTip.style.top = `${Math.round(
    Math.max(margin, Math.min(top, window.innerHeight - tip.height - margin))
  )}px`;
}

function hideHealthTip() {
  if (!healthTip) return;
  healthTip.hidden = true;
  healthTip.textContent = "";
}

/**
 * Build the expandable list of every element a check flagged. Each row jumps to
 * and flashes its element, so a check with twenty-one bad links can show all of
 * them instead of only the first.
 */
function renderHealthTargets(check, targets) {
  const list = createEl("ul", "gcpro-health-targets");
  list.id = `gcpro-health-targets-${check.id}`;
  list.hidden = !healthExpanded.has(check.id);

  targets.forEach((target, index) => {
    const item = createEl("li");
    const button = createEl("button", "gcpro-health-target");
    button.type = "button";
    button.title = healthTargetLabel(target, 160);

    const number = createEl(
      "span",
      "gcpro-health-target-index",
      String(index + 1)
    );
    const text = createEl(
      "span",
      "gcpro-health-target-text",
      healthTargetLabel(target)
    );
    button.append(number, text);
    button.addEventListener("click", () => showHealthTarget(target));

    item.append(button);
    list.append(item);
  });

  return list;
}

function renderHealthPanel() {
  if (!healthPanel || !healthList) return;

  hideHealthTip();
  const labels = healthLabels();
  healthList.replaceChildren();

  for (const group of HEALTH_GROUP_ORDER) {
    const groupChecks = healthResults
      .filter((check) => check.group === group)
      .sort(
        (a, b) => HEALTH_STATUS_ORDER[a.status] - HEALTH_STATUS_ORDER[b.status]
      );
    if (!groupChecks.length) continue;

    const heading = createEl("li", "gcpro-health-group", labels.groups[group]);
    heading.setAttribute("role", "presentation");
    healthList.append(heading);

    for (const check of groupChecks) {
      const item = createEl("li", "gcpro-health-item");
      item.dataset.status = check.status;

      // Some checks flag many elements on a page. A single target keeps the
      // click-to-jump behaviour; more than one expands a list of every flagged
      // element, so none of them stays hidden behind the first.
      const targets = [
        ...new Set(
          (check.targets?.length
            ? check.targets
            : check.target
              ? [check.target]
              : []
          ).filter((target) => target?.isConnected)
        ),
      ];

      const row = targets.length
        ? createEl("button", "gcpro-health-row")
        : createEl("div", "gcpro-health-row");

      let targetList = null;

      if (targets.length === 1) {
        row.type = "button";
        row.title = check.detail;
        row.addEventListener("click", () => showHealthTarget(targets[0]));
      } else if (targets.length > 1) {
        targetList = renderHealthTargets(check, targets);
        row.type = "button";
        row.title = check.detail;
        row.setAttribute("aria-expanded", String(!targetList.hidden));
        row.setAttribute("aria-controls", targetList.id);
        row.addEventListener("click", () => {
          const open = targetList.hidden;
          targetList.hidden = !open;
          row.setAttribute("aria-expanded", String(open));
          if (open) {
            healthExpanded.add(check.id);
          } else {
            healthExpanded.delete(check.id);
          }
        });
      } else if (HEALTH_TIP_CHECKS.has(check.id)) {
        // The row shows one ellipsised line, so hovering or focusing it shows
        // the whole value in a tooltip of its own.
        row.tabIndex = 0;
        row.addEventListener("pointerenter", () =>
          showHealthTip(row, check.tip || check.detail)
        );
        row.addEventListener("pointerleave", hideHealthTip);
        row.addEventListener("focus", () =>
          showHealthTip(row, check.tip || check.detail)
        );
        row.addEventListener("blur", hideHealthTip);
      }

      const icon = createEl("span", "gcpro-health-icon");
      icon.setAttribute("aria-hidden", "true");
      icon.append(createSvg(HEALTH_ICONS[check.status], 15));

      const text = createEl("span", "gcpro-health-text");
      const name = createEl("span", "gcpro-health-name", check.label);
      const detail = createEl("span", "gcpro-health-detail", check.detail);
      text.append(name, detail);

      const status = createEl(
        "span",
        "gcpro-health-status",
        labels.status[check.status]
      );

      row.append(icon, text, status);

      if (targetList) {
        const chevron = createEl("span", "gcpro-health-chevron");
        chevron.setAttribute("aria-hidden", "true");
        chevron.append(createSvg(["m6 9 6 6 6-6"], 14));
        row.append(chevron);
      }

      item.append(row);
      if (targetList) item.append(targetList);

      // A flagged row says what is wrong; this says where that rule comes from.
      const rule = HEALTH_RULES[check.id];
      if (rule && check.status !== "pass") {
        item.append(renderHealthRule(rule));
      }

      healthList.append(item);
    }
  }
}

/** The link under a flagged check to the Canada.ca or WCAG rule it enforces. */
function renderHealthRule(rule) {
  const link = createEl("a", "gcpro-health-rule");
  link.href = rule.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = `${rule.label} — opens in a new tab`;
  link.setAttribute("aria-label", `Rule: ${rule.label} (opens in a new tab)`);

  const text = createEl("span", null, `Rule: ${rule.label}`);
  const icon = createSvg(
    ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6"],
    10
  );

  link.append(text, icon);
  return link;
}

function setHealthOpen(open, focusButton) {
  if (!healthRoot || !healthPanel) return;

  healthOpen = open;
  healthButton.setAttribute("aria-expanded", String(open));
  healthPanel.hidden = !open;
  hideHealthTip();

  if (open) {
    renderHealthPanel();
    const first =
      healthPanel.querySelector("button.gcpro-health-row") ||
      healthPanel.querySelector(".gcpro-health-close");
    first?.focus({ preventScroll: true });
    return;
  }

  if (focusButton) healthButton.focus({ preventScroll: true });
  // Reopening the panel starts from the compact list again.
  healthExpanded.clear();
}

function toggleHealthPanel() {
  if (!healthRoot) return;
  setHealthOpen(!healthOpen, false);
}

function onHealthKeydown(event) {
  if (event.key !== "Escape" || !healthOpen) return;
  event.preventDefault();
  setHealthOpen(false, true);
}

function onHealthDocumentClick(event) {
  if (!healthOpen || !healthRoot) return;
  if (healthRoot.contains(event.target)) return;
  setHealthOpen(false);
}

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

function scanPageHealth() {
  if (!healthEnabled || !healthRoot) return;
  healthResults = collectHealthChecks();
  updateHealthUI();
}

function scheduleHealthScan() {
  if (!healthEnabled || healthScanTimer) return;
  healthScanTimer = setTimeout(() => {
    healthScanTimer = 0;
    if (healthEnabled) scanPageHealth();
  }, 600);
}

function startHealthObserver() {
  if (healthObserver) return;

  healthObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (healthIsOwn(mutation.target)) continue;
        scheduleHealthScan();
        return;
      }

      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element) || healthIsOwn(node)) continue;
        scheduleHealthScan();
        return;
      }

      for (const node of mutation.removedNodes) {
        if (!(node instanceof Element) || healthIsOwn(node)) continue;
        scheduleHealthScan();
        return;
      }
    }
  });

  healthObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "id",
      "alt",
      "href",
      "lang",
      "target",
      "rel",
      "content",
      "name",
    ],
  });
  window.addEventListener("load", scheduleHealthScan);
}

function mountPageHealth() {
  if (healthRoot || !document.body) return;
  const labels = healthLabels();

  const root = createEl("div", "gcpro-health");
  root.dataset.state = "good";

  const button = createEl("button", "gcpro-health-toggle");
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "gcpro-health-panel");
  button.setAttribute("aria-label", labels.title);

  // The launcher is a small card: a transparent-centred ring carrying the
  // pass/warn/fail mix, the "Page health" label, the score and, when there is
  // something to look at, a chip counting the checks to review.
  const ring = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  ring.setAttribute("class", "gcpro-health-ring");
  ring.setAttribute("viewBox", "0 0 36 36");
  ring.setAttribute("aria-hidden", "true");
  ring.setAttribute("focusable", "false");

  const ringGroup = document.createElementNS(
    "http://www.w3.org/2000/svg",
    "g"
  );
  ringGroup.setAttribute("transform", "rotate(-90 18 18)");

  const makeArc = (className, part) => {
    const arc = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "circle"
    );
    arc.setAttribute("class", className);
    arc.setAttribute("cx", "18");
    arc.setAttribute("cy", "18");
    arc.setAttribute("r", "15");
    arc.setAttribute("pathLength", "100");
    arc.dataset.part = part;
    return arc;
  };

  const track = makeArc("gcpro-health-track");
  const pass = makeArc("gcpro-health-arc", "pass");
  const warn = makeArc("gcpro-health-arc", "warn");
  const fail = makeArc("gcpro-health-arc", "fail");
  ringGroup.append(track, pass, warn, fail);
  ring.append(ringGroup);

  const body = createEl("span", "gcpro-health-body");
  const kicker = createEl("span", "gcpro-health-kicker", labels.title);
  const row = createEl("span", "gcpro-health-scoreline");
  const value = createEl("span", "gcpro-health-value", "–");
  const chip = createEl("span", "gcpro-health-chip");
  chip.hidden = true;
  row.append(value, chip);
  body.append(kicker, row);
  button.append(ring, body);
  button.addEventListener("click", toggleHealthPanel);

  const panel = createEl("div", "gcpro-health-panel");
  panel.id = "gcpro-health-panel";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", labels.title);
  panel.hidden = true;

  const head = createEl("div", "gcpro-health-head");
  const title = createEl("span", "gcpro-health-title", labels.title);
  const score = createEl("span", "gcpro-health-score", "–");

  const actions = createEl("div", "gcpro-health-actions");

  const close = createEl("button", "gcpro-health-close");
  close.type = "button";
  close.setAttribute("aria-label", labels.close);
  close.title = labels.close;
  close.textContent = "×";
  close.addEventListener("click", () => setHealthOpen(false, true));

  actions.append(close);
  head.append(title, score, actions);

  const summary = createEl("p", "gcpro-health-summary");
  const list = createEl("ul", "gcpro-health-list");
  const live = createEl("span", "gcpro-health-live");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");

  panel.append(head, summary, list);
  root.append(button, panel, live);
  document.body.append(root);

  // The full meta description on hover: the panel clips, so the tip is its own
  // fixed layer above everything.
  const tip = createEl("div", "gcpro-health-tip");
  tip.id = "gcpro-health-tip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.append(tip);

  healthRoot = root;
  healthButton = button;
  healthValue = value;
  healthChip = chip;
  healthArcPass = pass;
  healthArcWarn = warn;
  healthArcFail = fail;
  healthPanel = panel;
  healthScoreChip = score;
  healthSummary = summary;
  healthList = list;
  healthLive = live;
  healthTip = tip;

  document.addEventListener("keydown", onHealthKeydown);
  document.addEventListener("click", onHealthDocumentClick);
  window.addEventListener("scroll", hideHealthTip, true);
}

function startPageHealth() {
  mountPageHealth();
  startHealthObserver();
  fetchAuthorProvider();
  scanPageHealth();
}

function unmountPageHealth() {
  if (healthObserver) {
    healthObserver.disconnect();
    healthObserver = null;
  }
  window.removeEventListener("load", scheduleHealthScan);
  clearTimeout(healthScanTimer);
  healthScanTimer = 0;
  clearTimeout(healthFlashTimer);
  healthFlashTimer = 0;

  if (healthFlashNode) {
    healthFlashNode.classList.remove("gcpro-health-flash");
    healthFlashNode = null;
  }

  healthRoot?.remove();
  healthRoot = null;
  healthButton = null;
  healthValue = null;
  healthChip = null;
  healthArcPass = null;
  healthArcWarn = null;
  healthArcFail = null;
  healthPanel = null;
  healthScoreChip = null;
  healthSummary = null;
  healthList = null;
  healthLive = null;
  healthTip?.remove();
  healthTip = null;
  healthOpen = false;
  healthResults = [];
  healthAuthorProvider = "";
  healthAemGuid = "";
  healthAuthorProviderPromise = null;
  healthExpanded.clear();

  document.removeEventListener("keydown", onHealthKeydown);
  document.removeEventListener("click", onHealthDocumentClick);
  window.removeEventListener("scroll", hideHealthTip, true);
}

function applyPageHealth(enabled) {
  if (enabled === healthEnabled) {
    if (enabled) scanPageHealth();
    return;
  }

  healthEnabled = enabled;

  if (enabled) {
    if (document.body) startPageHealth();
    else document.addEventListener("DOMContentLoaded", onBodyReady, { once: true });
  } else {
    unmountPageHealth();
  }
}

/* ------------------------------------------------------- EN / FR comparison */

/**
 * The comparison shows the page and its other language version side by side
 * and lists what differs in a dock at the bottom. It compares things that do
 * not change with translation: dates, document structure, document counts,
 * shared file names, and the section outline. It deliberately does not diff
 * the words themselves.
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

let comparePanel = null;
let compareToken = 0;
let comparePreviousFocus = null;
let compareKeyHandler = null;
const compareFlashTimers = new Set();
const COMPARE_RANGE_FLASH = "gcpro-compare-flash-range";
let compareRangeFlashTimer = null;
let comparePaneSyncCleanup = null;
/**
 * Scroll positions the last jump set, per pane. A scroll event that lands on
 * one of them is the jump itself, not the reader, so the panes are not synced
 * again and nudged off the block that was just shown.
 */
const compareJumpTargets = new Map();
let compareTagCleanup = null;
/** Section pairs from the last comparison, in reading order. */
let compareAlignment = null;
/** Block-to-block counterparts (and section headings) from the last comparison, both directions. */
let compareBlockPairs = new Map();
let compareSelectionCleanup = null;
let compareSelectionHighlight = null;
let compareHoverBlock = null;
/** Until when pane sync stays out of the way of a selection-driven scroll. */
let compareCounterpartScrollLockUntil = 0;
/**
 * How the panes follow each other while scrolling: "position" keeps the same
 * place in each page's own order (the default, so a reordered section shows
 * up as different sections side by side), "counterpart" moves the other pane
 * to the matching section, and "off" leaves the panes independent.
 */
const COMPARE_SYNC_MODES = [
  ["position", "Position"],
  ["counterpart", "Counterpart"],
  ["off", "Off"],
];
let compareSyncMode = "position";
/**
 * Whether hovering or selecting text boxes its equivalent block in the other
 * copy (the Highlight switch in the header).
 */
let compareHighlightEnabled = true;
/**
 * Whether difference explanations float beside their blocks at all times
 * (true) or sit behind a small info button on each marked block (false,
 * the default, so the text stays readable).
 */
let compareLabelsAlways = false;
let compareViewMenuOpen = false;
let compareViewSettingsReady = null;
let compareDifferences = [];
let compareExportInfo = null;
/** Jumpable differences in reading order, for the ruler and prev/next. */
let compareDiffNav = [];
let compareDiffNavIndex = -1;
const compareTagPlacers = new Set();

/**
 * How much of the margin is labelled: nothing, the structural outline only
 * (with paragraph and list tags appearing on hover), or every block.
 */
const COMPARE_TAG_MODES = [
  ["off", "Off"],
  ["outline", "Outline"],
  ["all", "All"],
];
let compareTagMode = "outline";

/** Google Translate is reached only when the reader asks for a translation. */
const TRANSLATE_ORIGINS = [
  "https://clients5.google.com/*",
  "https://translate.googleapis.com/*",
];
const TRANSLATE_BATCH_CHARS = 2500;
const translateCache = new Map();

function langName(code) {
  return code === "fr" ? "French" : "English";
}

function pageLang(doc) {
  const lang = (doc.documentElement.lang || "en").toLowerCase();
  return lang.startsWith("fr") ? "fr" : "en";
}

function otherLang(lang) {
  return lang === "fr" ? "en" : "fr";
}

/** The page's own language link, preferred over guessing from the URL. */
function isCanadaHost(hostname) {
  return hostname === "canada.ca" || hostname.endsWith(".canada.ca");
}

function findCounterpart(doc, baseUrl, want) {
  // On a preview or mirror host the alternate link may still point at
  // production; keep the comparison on the host the reader is actually on
  // so unpublished content is what gets compared.
  const resolve = (href) => {
    try {
      const url = new URL(href, baseUrl);
      let base = null;
      try {
        base = new URL(baseUrl);
      } catch {
        return url.href;
      }
      if (!isCanadaHost(base.hostname) && isCanadaHost(url.hostname)) {
        url.hostname = base.hostname;
      }
      return url.href;
    } catch {
      return null;
    }
  };

  for (const link of doc.querySelectorAll('link[rel="alternate"][hreflang]')) {
    const code = (link.getAttribute("hreflang") || "").toLowerCase();
    if (!code.startsWith(want)) continue;
    const href = link.getAttribute("href");
    if (!href) continue;
    const resolved = resolve(href);
    if (resolved) return resolved;
  }

  for (const anchor of doc.querySelectorAll("a[lang][href]")) {
    const code = (anchor.getAttribute("lang") || "").toLowerCase();
    if (!code.startsWith(want)) continue;
    const resolved = resolve(anchor.getAttribute("href"));
    if (resolved) return resolved;
  }

  return null;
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
 * Inline and block formatting that is language-neutral, so a difference in how
 * the two pages present the same content can be reported even when their text
 * counts match. Footnoted superscripts are left to the footnote comparison.
 */
const FORMAT_KINDS = [
  {
    key: "bold",
    name: "Bold",
    one: "bold",
    many: "bold",
    selector: "strong, b",
  },
  {
    key: "italic",
    name: "Italic",
    one: "italic",
    many: "italic",
    selector: "em, i",
  },
  {
    key: "underline",
    name: "Underline",
    one: "underline",
    many: "underlines",
    selector: "u",
  },
  {
    key: "strike",
    name: "Strikethrough",
    one: "strikethrough",
    many: "strikethroughs",
    selector: "s, del, strike",
  },
  {
    key: "code",
    name: "Code",
    one: "code span",
    many: "code spans",
    selector: "code, kbd, samp",
  },
  {
    key: "abbr",
    name: "Abbreviation",
    one: "abbreviation",
    many: "abbreviations",
    selector: "abbr",
  },
  {
    key: "quote",
    name: "Blockquote",
    one: "blockquote",
    many: "blockquotes",
    selector: "blockquote",
  },
  {
    key: "details",
    name: "Disclosure",
    one: "disclosure",
    many: "disclosures",
    selector: "details",
  },
  {
    key: "definition",
    name: "Definition list",
    one: "definition list",
    many: "definition lists",
    selector: "dl",
  },
  {
    key: "callout",
    name: "Callout",
    one: "callout",
    many: "callouts",
    selector: ".alert, .panel, .well",
  },
  {
    key: "rule",
    name: "Horizontal rule",
    one: "rule",
    many: "rules",
    selector: "hr",
  },
  {
    key: "break",
    name: "Line break",
    one: "line break",
    many: "line breaks",
    selector: "br",
  },
];

function emptyFormat() {
  const counts = {};
  for (const kind of FORMAT_KINDS) counts[kind.key] = 0;
  return counts;
}

/** The section a formatting element belongs to, by its nearest block. */
function sectionOfFormatNode(node, root) {
  const block = node.closest("[data-gcpro-tag]");
  if (block) return Number(block.dataset.gcproSec || 0);

  // A container such as a disclosure or callout is not itself a tagged block,
  // so it borrows the section of the first block inside it.
  const inner = node.querySelector("[data-gcpro-tag]");
  if (inner) return Number(inner.dataset.gcproSec || 0);

  // A definition list or horizontal rule can hold no tagged block at all; it
  // belongs to the heading above it.
  let section = 0;
  for (const heading of root.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (
      heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING
    ) {
      section = Number(heading.dataset.gcproSec || 0);
    } else {
      break;
    }
  }
  return section;
}

/** Inline formats that paint nothing when they hold no text or media. */
const INLINE_FORMAT_KEYS = new Set([
  "bold",
  "italic",
  "underline",
  "strike",
  "code",
  "abbr",
]);

/**
 * An empty <u></u> or <strong></strong> is invisible, so counting it reports a
 * difference the page cannot show. A format that wraps an image still counts.
 */
function formattingNodeHasContent(node) {
  if (node.textContent.trim()) return true;
  return Boolean(
    node.querySelector("img, svg, video, audio, iframe, object, embed, input, button")
  );
}

/**
 * A link with no text or image paints nothing a reader can follow, such as the
 * empty duplicate anchors Canada.ca sometimes leaves around an icon.
 */
function linkHasContent(anchor) {
  if ((anchor.textContent || "").trim()) return true;
  return Boolean(anchor.querySelector("img, svg, video, audio, canvas"));
}

/** What a reader sees for a link: its words, or the image's description. */
function linkVisibleText(anchor) {
  const text = (anchor.textContent || "").replace(/\s+/g, " ").trim();
  if (text) return text;
  const media = anchor.querySelector("img[alt], svg title, video[title]");
  return (media?.getAttribute("alt") || media?.textContent || "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether a sibling paints something on its line. */
function siblingHasContent(node) {
  if (node.nodeType === 3) return Boolean(node.textContent.trim());
  if (node.nodeType !== 1) return false;
  // A neighbouring break still makes this one a visible blank line.
  if (node.tagName === "BR") return true;
  if (
    node.matches(
      "img, svg, video, audio, iframe, object, embed, input, button, select, textarea, canvas"
    )
  ) {
    return true;
  }
  return Boolean(node.textContent.trim());
}

/**
 * A trailing or leading <br> wraps no line, so it paints nothing and reports a
 * difference the page cannot show. Only a break with content on both sides
 * makes a visible new line.
 */
function lineBreakIsVisible(br) {
  let before = br.previousSibling;
  while (before && !siblingHasContent(before)) before = before.previousSibling;
  if (!before) return false;

  let after = br.nextSibling;
  while (after && !siblingHasContent(after)) after = after.nextSibling;
  return Boolean(after);
}

/** Formatting counts and the elements behind them, one entry per section. */
function collectSectionFormat(root, outline) {
  const sections = outline.map(() => ({ counts: emptyFormat(), nodes: {} }));

  for (const kind of FORMAT_KINDS) {
    for (const node of root.querySelectorAll(kind.selector)) {
      if (isExcluded(node)) continue;
      if (INLINE_FORMAT_KEYS.has(kind.key) && !formattingNodeHasContent(node)) {
        continue;
      }
      if (kind.key === "break" && !lineBreakIsVisible(node)) continue;
      const index = sectionOfFormatNode(node, root);
      const section = sections[index];
      if (!section) continue;
      section.counts[kind.key] += 1;
      (section.nodes[kind.key] ||= []).push(node);
    }
  }

  return sections;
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

function collectProfile(doc, root = contentRoot(doc)) {
  if (!root) return null;

  // Pane copies lose ids and fragment links when they are sanitized, so a
  // footnote marker can only be recognized on the page itself.
  const source = contentRoot(doc) || root;

  const headings = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  let paragraphs = 0;
  let listItems = 0;
  let lists = 0;
  let tables = 0;
  let links = 0;
  let footnotes = 0;
  for (const node of root.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (isExcluded(node)) continue;
    headings[Number(node.tagName[1])] += 1;
  }

  for (const node of root.querySelectorAll("p")) {
    if (isExcluded(node)) continue;
    if (node.closest("li")) continue;
    if (!node.textContent.trim()) continue;
    paragraphs += 1;
  }

  for (const node of root.querySelectorAll("li")) {
    if (!isExcluded(node)) listItems += 1;
  }

  for (const node of root.querySelectorAll("ul, ol")) {
    if (!isExcluded(node)) lists += 1;
  }

  for (const node of root.querySelectorAll("table")) {
    if (!isExcluded(node)) tables += 1;
  }

  // Count links on the page itself: fragment links are stripped from the pane
  // copy, but they are still links, and dropping them would report a false
  // difference whenever only one language uses a same-page link.
  for (const node of source.querySelectorAll("a[href]")) {
    if (!isExcluded(node) && linkHasContent(node)) links += 1;
  }

  for (const node of source.querySelectorAll("sup")) {
    if (isExcluded(node)) continue;
    if (isFootnoteRef(node)) footnotes += 1;
  }

  // Markers keep their labels through sanitizing, so the numbered references
  // can be matched across languages even though their wording is translated.
  const footnoteRefs = [...root.querySelectorAll("[data-gcpro-fn]")].map((node) => ({
    label: node.dataset.gcproFn,
    section: Number(node.dataset.gcproSec || 0),
    node,
  }));

  const meta = (name) =>
    doc.querySelector(`meta[name="${name}"]`)?.getAttribute("content")?.trim() || "";

  /**
   * Some templates print the date without exposing dcterms metadata. Only
   * ISO-looking values are accepted, so a translated date such as
   * "26 novembre 2026" cannot produce a false difference.
   */
  const visibleDate = (selector) => {
    const node = doc.querySelector(selector);
    if (!node) return "";
    const raw =
      node.getAttribute("datetime") ||
      node.getAttribute("date") ||
      node.textContent ||
      "";
    const value = raw.trim();
    return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "";
  };

  const outline = collectOutline(root);

  return {
    lang: pageLang(doc),
    modified:
      meta("dcterms.modified") ||
      visibleDate("gcds-date-modified") ||
      visibleDate("#wb-dtmd time[datetime]"),
    issued: meta("dcterms.issued"),
    headings,
    headingTotal: Object.values(headings).reduce((total, count) => total + count, 0),
    paragraphs,
    listItems,
    lists,
    tables,
    links,
    footnotes,
    footnoteRefs,
    outline,
    format: collectSectionFormat(root, outline),
    textLength: root.textContent.trim().length,
  };
}

function describeCounts(counts) {
  const parts = [];
  if (counts.p) parts.push(`${counts.p} paragraph${counts.p === 1 ? "" : "s"}`);
  if (counts.li) parts.push(`${counts.li} list item${counts.li === 1 ? "" : "s"}`);
  if (counts.table) parts.push(`${counts.table} table${counts.table === 1 ? "" : "s"}`);
  if (counts.img) parts.push(`${counts.img} image${counts.img === 1 ? "" : "s"}`);
  return parts.length ? parts.join(", ") : "no blocks";
}

/** How many lists enclose an item or a list; a top-level item sits in one. */
function listNesting(node) {
  let depth = 0;
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === "UL" || parent.tagName === "OL") depth += 1;
  }
  return depth;
}

/**
 * The list structure of a section: top-level items, nested items, the size of
 * each nested list and the kind of list. Two pages can hold the same number of
 * list items while indenting them differently, which the counts alone miss.
 */
function sectionListShape(section) {
  const items = section.blocks.filter((node) => node.tagName === "LI");
  const topItems = items.filter((node) => listNesting(node) === 1);
  const nestedItems = items.filter((node) => listNesting(node) > 1);

  const lists = [
    ...new Set(items.map((node) => node.parentElement).filter(Boolean)),
  ];
  const groups = [];
  const seen = new Set();
  for (const item of nestedItems) {
    const list = item.parentElement;
    if (!list || seen.has(list)) continue;
    seen.add(list);
    groups.push(
      [...list.children].filter((child) => child.tagName === "LI").length
    );
  }

  // Which top-level item holds each nested list, and how deep the nesting
  // goes. Both catch a move or re-indent that leaves the totals unchanged.
  const attachment = topItems.map(
    (top) => nestedItems.filter((item) => top.contains(item)).length
  );
  const depths = {};
  for (const item of items) {
    const depth = listNesting(item);
    depths[depth] = (depths[depth] || 0) + 1;
  }

  return {
    top: topItems.length,
    nested: nestedItems.length,
    groups,
    attachment,
    depths,
    ordered: lists.filter((list) => list.tagName === "OL").length,
    unordered: lists.filter((list) => list.tagName === "UL").length,
    signature: items.map((node) => listNesting(node)).join("."),
  };
}

function describeListShape(shape) {
  if (!shape.top && !shape.nested) return "no list items";
  const parts = [`${shape.top} top-level`];
  if (shape.nested) {
    let nested =
      shape.groups.length > 1
        ? `${shape.nested} nested in ${shape.groups.length} lists (${shape.groups.join(
            " + "
          )})`
        : `${shape.nested} nested`;

    const levels = Object.keys(shape.depths)
      .map(Number)
      .filter((depth) => depth > 1)
      .sort((a, b) => a - b);
    if (levels.length > 1) {
      nested += ` (${levels
        .map((depth) => `${shape.depths[depth]} at level ${depth}`)
        .join(", ")})`;
    }

    const holders = shape.attachment
      .map((count, index) => (count ? index + 1 : 0))
      .filter(Boolean);
    if (holders.length) {
      nested += ` under item${holders.length === 1 ? "" : "s"} ${holders.join(
        ", "
      )}`;
    }

    parts.push(nested);
  }
  return parts.join(" · ");
}

function describeListKind(shape) {
  if (shape.ordered && shape.unordered) return "mixed lists";
  return shape.ordered ? "ordered list" : "unordered list";
}

/** Lists that hold nested items, falling back to the section's lists. */
function sectionListMarks(section) {
  const items = section.blocks.filter((node) => node.tagName === "LI");
  const nested = new Set();
  for (const item of items) {
    if (listNesting(item) > 1 && item.parentElement) {
      // Mark the item that holds the nested list, not only the nested list
      // itself: the parent's words show where the indentation attaches.
      nested.add(item.parentElement.closest("li") || item.parentElement);
    }
  }
  if (nested.size) return [...nested];
  return [...new Set(items.map((item) => item.parentElement).filter(Boolean))];
}

/** The top-level entries that hold a nested list, in page order. */
function nestedListHolders(section) {
  const holders = [];
  for (const item of section.blocks) {
    if (item.tagName !== "LI" || listNesting(item) <= 1) continue;
    const holder = item.parentElement?.closest("li");
    if (!holder) continue;
    const name = blockOwnText(holder);
    if (name && !holders.includes(name)) holders.push(name);
  }
  return holders;
}

/**
 * A formatting row for a section whose lists are shaped differently even
 * though both sides hold the same number of items, such as 2 nested items in
 * one language and 3 in the other.
 */
function listStructureDifference(a, b, currentName, otherName) {
  const current = sectionListShape(a);
  const other = sectionListShape(b);

  const groupsDiffer = current.groups.join(",") !== other.groups.join(",");
  const orderDiffers = current.signature !== other.signature;
  const kindsDiffer =
    current.ordered !== other.ordered || current.unordered !== other.unordered;
  const attachmentsDiffer =
    current.attachment.join(",") !== other.attachment.join(",");
  const levelsDiffer = Object.keys({ ...current.depths, ...other.depths }).some(
    (depth) => (current.depths[depth] || 0) !== (other.depths[depth] || 0)
  );
  const totalsMatch =
    current.top === other.top && current.nested === other.nested;

  if (
    totalsMatch &&
    !groupsDiffer &&
    !orderDiffers &&
    !kindsDiffer &&
    !attachmentsDiffer &&
    !levelsDiffer
  ) {
    return null;
  }

  const details = [];
  if (current.top !== other.top) {
    details.push(`top-level items ${current.top} vs ${other.top}`);
  }
  if (current.nested !== other.nested) {
    details.push(`nested items ${current.nested} vs ${other.nested}`);
  }
  if (groupsDiffer) {
    details.push(
      `nested list sizes ${current.groups.join("+") || "none"} vs ${
        other.groups.join("+") || "none"
      }`
    );
  }
  if (kindsDiffer) {
    const currentKind = describeListKind(current);
    const otherKind = describeListKind(other);
    details.push(
      currentKind === otherKind
        ? `${current.ordered} ordered and ${current.unordered} unordered lists vs ${other.ordered} ordered and ${other.unordered} unordered lists`
        : `${currentKind} vs ${otherKind}`
    );
  }
  if (levelsDiffer && current.nested === other.nested) {
    details.push("nested items sit at different depths");
  }
  if (attachmentsDiffer && totalsMatch) {
    details.push("nested items sit under different top-level items");
  }
  if (!details.length) {
    details.push("nested items sit under different entries");
  }

  const currentHolders = nestedListHolders(a);
  const otherHolders = nestedListHolders(b);
  const namesHolders =
    attachmentsDiffer &&
    totalsMatch &&
    currentHolders.length &&
    otherHolders.length;
  if (namesHolders) {
    const quote = (value) => `“${value.length > 70 ? `${value.slice(0, 67)}…` : value}”`;
    details.push(
      `the ${currentName} page indents under ${currentHolders
        .map(quote)
        .join(", ")}, the ${otherName} page under ${otherHolders
        .map(quote)
        .join(", ")}`
    );
  }

  const kindPrefix = (shape) => {
    if (!kindsDiffer) return "";
    const kind = describeListKind(shape);
    const otherKind = describeListKind(shape === current ? other : current);
    return kind === otherKind
      ? `${shape.ordered} ordered, ${shape.unordered} unordered · `
      : `${kind} · `;
  };

  return {
    en: `${kindPrefix(current)}${describeListShape(current)}`,
    fr: `${kindPrefix(other)}${describeListShape(other)}`,
    detail: `List structure differs: ${details.join("; ")}.`,
    showDetail: Boolean(namesHolders),
    currentMarks: sectionListMarks(a),
    otherMarks: sectionListMarks(b),
  };
}

function describeFormatCount(count, kind) {
  return `${count} ${count === 1 ? kind.one : kind.many}`;
}

/**
 * The index of every block in a section that holds a formatting mark, either
 * because it is the mark, contains it (inline formatting) or sits inside it
 * (a blockquote or callout). A mark that sits in a heading has no block.
 */
function formatMarkBlocks(mark, blocks) {
  const holders = [];
  if (!mark) return holders;

  // The mark itself is a block, sits inside one (inline emphasis) or is a
  // block-level container such as a blockquote. Prefer the closest block that
  // holds it, so an outer list item does not pull in its nested items too.
  (blocks || []).forEach((block, index) => {
    if (block && (block === mark || block.contains(mark))) holders.push(index);
  });
  if (holders.length) return holders;

  (blocks || []).forEach((block, index) => {
    if (block && mark.contains?.(block)) holders.push(index);
  });
  return holders;
}

/**
 * The blocks on the unformatted side that line up with the blocks holding the
 * formatting marks. This keeps a line-break difference on the list item or
 * paragraph where the break sits instead of falling back to the section
 * heading, which points at the wrong content.
 */
function counterpartFormatMarks(marks, side, presentBlocks, missingBlocks, pairs) {
  const otherSide = side === "current" ? "other" : "current";
  const found = [];

  for (const mark of marks) {
    for (const index of formatMarkBlocks(mark, presentBlocks)) {
      const pair = (pairs || []).find((entry) => entry[side] === index);
      const target = pair ? pair[otherSide] : null;
      if (target == null) continue;
      const block = missingBlocks?.[target];
      const counterpart = counterpartInBlock(mark, presentBlocks[index], block);
      if (counterpart && !found.includes(counterpart)) found.push(counterpart);
    }
  }

  return found;
}

/**
 * The index of the section block a formatting mark belongs to: the closest
 * block that holds it (a bold label inside a nested list item belongs to
 * that item, not the outer one), or the first block inside a container mark
 * such as a blockquote. -1 when the mark sits in no block, such as a heading.
 */
function formatBlockIndex(mark, blocks) {
  if (!mark || !blocks?.length) return -1;

  let element = mark.nodeType === 1 ? mark : mark.parentElement;
  while (element) {
    const index = blocks.indexOf(element);
    if (index >= 0) return index;
    element = element.parentElement;
  }

  if (typeof mark.contains === "function") {
    for (let index = 0; index < blocks.length; index += 1) {
      if (blocks[index] && mark.contains(blocks[index])) return index;
    }
  }
  return -1;
}

/**
 * The node inside a paired block that corresponds to a formatting mark on
 * the other page. Blocks pair whole, so without this a mark inside a table
 * cell marks the entire table on the side that lacks it, while the side
 * that has it shows the exact item. Tables therefore map by position: the
 * same row and cell, then the same list item or paragraph inside it, so
 * both copies wash the equivalent content.
 */
function counterpartInBlock(mark, presentBlock, missingBlock) {
  if (
    !mark ||
    presentBlock?.tagName !== "TABLE" ||
    missingBlock?.tagName !== "TABLE" ||
    !presentBlock.contains(mark)
  ) {
    return missingBlock;
  }

  const presentCell = mark.closest?.("td, th");
  const presentRow = presentCell?.closest?.("tr");
  if (!presentCell || !presentRow) return missingBlock;

  const rowIndex = [...presentBlock.rows].indexOf(presentRow);
  const cellIndex = [...presentRow.cells].indexOf(presentCell);
  const missingRow = missingBlock.rows[rowIndex];
  const missingCell = missingRow?.cells[cellIndex];
  if (!missingCell) return missingBlock;

  const item = mark.closest?.("li");
  if (item && presentCell.contains(item)) {
    const index = [...presentCell.querySelectorAll("li")].indexOf(item);
    return missingCell.querySelectorAll("li")[index] || missingCell;
  }

  const paragraph = mark.closest?.("p");
  if (paragraph && presentCell.contains(paragraph)) {
    const index = [...presentCell.querySelectorAll("p")].indexOf(paragraph);
    return missingCell.querySelectorAll("p")[index] || missingCell;
  }

  return missingCell;
}

/**
 * One row per kind of inline or block formatting whose counts differ in a
 * paired section: bold, italic, callouts, line breaks and the like. The marks
 * are the formatting elements themselves, so a jump lands on the label or
 * emphasis that differs rather than on the section heading; a line break marks
 * its block, since a break paints no box of its own. Where the blocks pair
 * up, only the blocks whose counts disagree are marked — the side without
 * the formatting marks its whole block — so a section with 15 bolds against
 * 14 points at the one paragraph that differs instead of washing them all.
 */
function formattingDifferences(
  section,
  currentHeading,
  otherHeading,
  currentFormat,
  otherFormat,
  currentSection,
  otherSection,
  position,
  currentBlocks,
  otherBlocks,
  pairs = []
) {
  const differences = [];
  if (!currentFormat || !otherFormat) return differences;

  for (const kind of FORMAT_KINDS) {
    const currentCount = currentFormat.counts[kind.key] || 0;
    const otherCount = otherFormat.counts[kind.key] || 0;
    if (currentCount === otherCount) continue;

    // A line break has no box of its own, so mark the block it breaks; the
    // heading or paragraph flashes where the break sits.
    const markFor = (node) =>
      kind.key === "break" ? node.parentElement || node : node;
    const rawCurrent = currentFormat.nodes[kind.key] || [];
    const rawOther = otherFormat.nodes[kind.key] || [];

    // Count the marks unit by unit. A section total (15 bold vs 14) says
    // that one paragraph differs, but marking every bold in the section
    // hides which one, so the aligned pairs are used to find where the
    // counts part ways: mark the formatting elements in the units whose
    // counts disagree, and the equivalent content on the side that lacks
    // them. A unit is a whole block, except inside a table, where it is
    // one cell: a table holding 4 bolds against 3 (one cell with a nested
    // <strong>) must not wash every bold paragraph in the table. Marks
    // that sit in no block (a bold heading) keep their own place.
    const byUnit = (raw, blocks) => {
      const counts = new Map();
      const nodesByUnit = new Map();
      const unitsByBlock = new Map();
      const loose = [];
      for (const node of raw) {
        const display = markFor(node);
        const index = formatBlockIndex(node, blocks);
        if (index < 0) {
          if (!loose.includes(display)) loose.push(display);
          continue;
        }
        let suffix = "";
        const block = blocks[index];
        if (block?.tagName === "TABLE") {
          suffix = "table";
          const cell = node.closest?.("td, th");
          const row = cell?.closest?.("tr");
          if (cell && row && block.contains(cell)) {
            const rowIndex = [...block.rows].indexOf(row);
            const cellIndex = [...row.cells].indexOf(cell);
            if (rowIndex >= 0 && cellIndex >= 0) {
              suffix = `${rowIndex}:${cellIndex}`;
            }
          }
        }
        const key = `${index}|${suffix}`;
        counts.set(key, (counts.get(key) || 0) + 1);
        const held = nodesByUnit.get(key) || [];
        if (!held.includes(display)) held.push(display);
        nodesByUnit.set(key, held);
        const units = unitsByBlock.get(index) || new Set();
        units.add(suffix);
        unitsByBlock.set(index, units);
      }
      return { counts, nodesByUnit, unitsByBlock, loose };
    };
    const currentByUnit = byUnit(rawCurrent, currentBlocks);
    const otherByUnit = byUnit(rawOther, otherBlocks);

    const pinpointCurrent = [];
    const pinpointOther = [];
    let mismatchedBlocks = 0;
    let currentExtra = 0;
    let otherExtra = 0;
    for (const pair of pairs || []) {
      const suffixes = new Set();
      if (pair.current != null) {
        for (const suffix of currentByUnit.unitsByBlock.get(pair.current) || []) {
          suffixes.add(suffix);
        }
      }
      if (pair.other != null) {
        for (const suffix of otherByUnit.unitsByBlock.get(pair.other) || []) {
          suffixes.add(suffix);
        }
      }

      let pairMismatched = false;
      for (const suffix of suffixes) {
        const currentKey =
          pair.current == null ? null : `${pair.current}|${suffix}`;
        const otherKey = pair.other == null ? null : `${pair.other}|${suffix}`;
        const currentCount = currentKey
          ? currentByUnit.counts.get(currentKey) || 0
          : 0;
        const otherCount = otherKey ? otherByUnit.counts.get(otherKey) || 0 : 0;
        if ((!currentCount && !otherCount) || currentCount === otherCount) {
          continue;
        }
        pairMismatched = true;
        currentExtra += Math.max(0, currentCount - otherCount);
        otherExtra += Math.max(0, otherCount - currentCount);

        if (pair.current != null) {
          if (currentCount) {
            pinpointCurrent.push(...(currentByUnit.nodesByUnit.get(currentKey) || []));
          } else if (pair.other != null) {
            const block = currentBlocks?.[pair.current];
            for (const mark of otherByUnit.nodesByUnit.get(otherKey) || []) {
              const counterpart = counterpartInBlock(
                mark,
                otherBlocks[pair.other],
                block
              );
              if (counterpart && !pinpointCurrent.includes(counterpart)) {
                pinpointCurrent.push(counterpart);
              }
            }
          }
        }
        if (pair.other != null) {
          if (otherCount) {
            pinpointOther.push(...(otherByUnit.nodesByUnit.get(otherKey) || []));
          } else if (pair.current != null) {
            const block = otherBlocks?.[pair.other];
            for (const mark of currentByUnit.nodesByUnit.get(currentKey) || []) {
              const counterpart = counterpartInBlock(
                mark,
                currentBlocks[pair.current],
                block
              );
              if (counterpart && !pinpointOther.includes(counterpart)) {
                pinpointOther.push(counterpart);
              }
            }
          }
        }
      }
      if (pairMismatched && pair.current != null && pair.other != null) {
        mismatchedBlocks += 1;
      }
    }

    let currentMarks;
    let otherMarks;
    const pinpointed = pinpointCurrent.length || pinpointOther.length;
    if (pinpointed) {
      currentMarks = [...new Set([...pinpointCurrent, ...currentByUnit.loose])];
      otherMarks = [...new Set([...pinpointOther, ...otherByUnit.loose])];
    } else {
      // No aligned blocks to compare (or the difference sits outside them):
      // fall back to marking every instance of the format in the section.
      currentMarks = [...new Set(rawCurrent.map(markFor))];
      otherMarks = [...new Set(rawOther.map(markFor))];

      // The side without this formatting still has the same content. Mark the
      // block that lines up with the formatted block on the other page, so a
      // break inside one list item rings that item in both copies rather than
      // the section heading. The heading stands in only when no block pairs.
      if (!currentMarks.length && otherMarks.length) {
        currentMarks.push(
          ...counterpartFormatMarks(
            otherMarks,
            "other",
            otherBlocks,
            currentBlocks,
            pairs
          )
        );
      }
      if (!otherMarks.length && currentMarks.length) {
        otherMarks.push(
          ...counterpartFormatMarks(
            currentMarks,
            "current",
            currentBlocks,
            otherBlocks,
            pairs
          )
        );
      }
      if (!currentMarks.length && currentHeading) currentMarks.push(currentHeading);
      if (!otherMarks.length && otherHeading) otherMarks.push(otherHeading);
    }

    // The row shows the extras at the mismatched spots, not the section
    // totals: "6 line breaks vs 5" hides that only one spot differs, while
    // "1 extra / 0 extra" says exactly what to fix and where. The totals
    // stay in the detail for the copy and .docx reports.
    const enTotal = describeFormatCount(currentCount, kind);
    const frTotal = describeFormatCount(otherCount, kind);
    const describeExtra = (count) =>
      count === 0
        ? "matches"
        : `${count} extra ${count === 1 ? kind.one : kind.many}`;
    const en = pinpointed ? describeExtra(currentExtra) : enTotal;
    const fr = pinpointed ? describeExtra(otherExtra) : frTotal;
    differences.push({
      kind: "format",
      group: "format",
      label: `${kind.name} · ${sectionName(section, currentSection)}`,
      en,
      fr,
      detail: `${kind.name} formatting differs: English has ${enTotal}, French has ${frTotal}${
        mismatchedBlocks
          ? `, in ${mismatchedBlocks} paired block${mismatchedBlocks === 1 ? "" : "s"}`
          : ""
      }.`,
      formatCurrentExtra: currentExtra,
      formatOtherExtra: otherExtra,
      formatName: kind.name,
      formatOne: kind.one,
      formatMany: kind.many,
      currentSection,
      otherSection,
      alignPosition: position,
      currentMarks,
      otherMarks,
    });
  }

  return differences;
}

/**
 * Numbers that differ between paired blocks of a section, aggregated into
 * one row per section. Number words count as their digits ("twice" is 2,
 * "deux" is 2), so a word-versus-digit rewrite is not a difference. Tables
 * are compared cell by cell and the differing cells are marked, so a jump
 * lands on the cell instead of the whole table.
 */
function numberDifferences(section, otherSection, pair, position, pairs = [], currentLang, otherLang) {
  const differences = [];
  const NUMBER_WORDS = {
    zero: "0", two: "2", three: "3", four: "4", five: "5",
    six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
    // Bare "one" (like French un/une/l'un/l'une) is not counted: it is
    // usually a pronoun or article, not a quantity ("a loved one", "one
    // of the most effective ...", "l'un de ces symptômes" = "any of
    // these symptoms"). The unambiguous frequency forms are counted:
    // "once a week" (but not conjunction "Once you ..." — see the
    // pattern guard), "une fois / 1 fois", "twice", and "both" (= the
    // two, matching French "les deux").
    both: "2", once: "1", twice: "2", "une fois": "1",
    deux: "2", trois: "3", quatre: "4", cinq: "5", sept: "7",
    huit: "8", neuf: "9", dix: "10",
  };
  // Digits first, locale-aware: French thousands use a space ("1 000")
  // and decimals a comma ("1,5" = 1.5, not 15); English uses commas for
  // thousands and a dot for decimals. A trailing comma after a date
  // ("December 6, ...") is punctuation, not part of the number. "une
  // fois" counts only as a frequency ("une fois par semaine"), not as
  // the conjunction in "une fois vacciné" (= "once vaccinated").
  const numberPatternEn =
    /\d{4}\s*-\s*\d{2,4}|\$?\d{1,3}(?:[ \u00a0\u202f,]\d{3})+(?:[.,]\d+)?[KMB]?|\$?\d+[.,]\d+[KMB]?|\$?\d+[KMB]?|\bonce\b(?!\s+(?:you|he|she|we|they|i|it|the|this|that|these|those)\b)|\b(?:zero|two|three|four|five|six|seven|eight|nine|ten|both|twice)\b/gi;
  const numberPatternFr =
    /\d{4}\s*-\s*\d{2,4}|\$?\d{1,3}(?:[ \u00a0\u202f,]\d{3})+(?:[.,]\d+)?[KMB]?|\$?\d+[.,]\d+[KMB]?|\$?\d+[KMB]?|\bune\s+fois\b(?=\s+(?:par|chaque|tous|toutes)\b)|\b(?:six|deux|trois|quatre|cinq|sept|huit|neuf|dix)\b/gi;
  const numberPatternAny =
    /\d{4}\s*-\s*\d{2,4}|\$?\d{1,3}(?:[ \u00a0\u202f,]\d{3})+(?:[.,]\d+)?[KMB]?|\$?\d+[.,]\d+[KMB]?|\$?\d+[KMB]?|\bune\s+fois\b(?=\s+(?:par|chaque|tous|toutes)\b)|\bonce\b(?!\s+(?:you|he|she|we|they|i|it|the|this|that|these|those)\b)|\b(?:zero|two|three|four|five|six|seven|eight|nine|ten|both|twice|deux|trois|quatre|cinq|sept|huit|neuf|dix)\b/gi;
  const normalizeDigits = (token) => {
    let t = token.replace(/\s+/g, " ").trim();
    const range = t.replace(/\s*-\s*/g, "-").match(/^(\d{4})-(\d{2,4})$/);
    if (range) {
      const start = Number(range[1]);
      let end;
      if (range[2].length === 2) {
        const endTwo = Number(range[2]);
        const century = Math.floor(start / 100) * 100;
        end = century + endTwo + (endTwo < start % 100 ? 100 : 0);
      } else {
        end = Number(range[2]);
      }
      return `${start}-${end}`;
    }
    const currency = t.startsWith("$");
    if (currency) t = t.slice(1);
    let multiplier = 1;
    const suffix = t.match(/([KMB])$/i);
    if (suffix) {
      t = t.slice(0, -1);
      if (currency) {
        multiplier = { k: 1e3, m: 1e6, b: 1e9 }[suffix[1].toLowerCase()] || 1;
      }
    }
    const separators = [...t.matchAll(/[ ,.]/g)];
    let base = t;
    if (separators.length) {
      const last = separators[separators.length - 1];
      const at = last.index;
      const allGroupsOfThree = separators.every((sep, index) => {
        const from = sep.index + 1;
        const to =
          index + 1 < separators.length ? separators[index + 1].index : t.length;
        return to - from === 3;
      });
      if (allGroupsOfThree) {
        base = t.replace(/[ ,.]/g, "");
      } else {
        base = `${t.slice(0, at).replace(/[ ,.]/g, "")}.${t.slice(at + 1)}`;
      }
    }
    if (multiplier !== 1) {
      const scaled = parseFloat(base) * multiplier;
      return String(scaled);
    }
    return base;
  };
  const numberTokens = (text, lang) => {
    const pattern =
      lang === "fr" ? numberPatternFr : lang === "en" ? numberPatternEn : numberPatternAny;
    return (String(text || "").toLowerCase().match(pattern) || []).map(
      (token) => {
        const normalized = token.replace(/\s+/g, " ");
        return {
          value: NUMBER_WORDS[normalized] || normalizeDigits(normalized),
          surface: normalized,
        };
      }
    );
  };
  const blockText = (block) => blockOwnText(block) || block.textContent || "";
  const countTokens = (tokens) => {
    const counts = new Map();
    for (const token of tokens) {
      counts.set(token.value, (counts.get(token.value) || 0) + 1);
    }
    return counts;
  };
  const tokenDiff = (currentTokens, otherTokens) => {
    const currentCounts = countTokens(currentTokens);
    const otherCounts = countTokens(otherTokens);
    const extras = (tokens, againstCounts) => {
      const seen = new Map();
      const result = [];
      for (const token of tokens) {
        const occurrence = (seen.get(token.value) || 0) + 1;
        seen.set(token.value, occurrence);
        if (occurrence > (againstCounts.get(token.value) || 0)) {
          result.push(token);
        }
      }
      return result;
    };
    return {
      currentOnly: extras(currentTokens, otherCounts),
      otherOnly: extras(otherTokens, currentCounts),
    };
  };
  // English writes the quantity 1 as a digit ("Only 1 dose") where
  // French writes the word ("Une seule dose ..."). A lone differing "1"
  // whose counterpart block does use un/une/one/once is that style
  // difference, not a content difference.
  const hasWordOne = (text) => /\b(un|une|one|once)\b/i.test(text || "");
  const reconcileWordOne = (diff, currentText, otherText) => {
    const onlyOnes = (arr) =>
      arr.length > 0 && arr.every((token) => token.value === "1");
    if (
      !diff.otherOnly.length &&
      onlyOnes(diff.currentOnly) &&
      hasWordOne(otherText)
    ) {
      diff.currentOnly = [];
    }
    if (
      !diff.currentOnly.length &&
      onlyOnes(diff.otherOnly) &&
      hasWordOne(currentText)
    ) {
      diff.otherOnly = [];
    }
    return diff;
  };
  const formatValue = (token) => {
    const value = typeof token === "string" ? token : token.value;
    const surface = typeof token === "string" ? token : token.surface;
    return surface && surface !== value
      ? `${value} (“${surface}”)`
      : `“${value}”`;
  };
  const formatValues = (values) => {
    const shown = values.slice(0, 6).map(formatValue);
    if (values.length > 6) shown.push(`+${values.length - 6} more`);
    return shown;
  };
  const listValues = (values) => formatValues(values).join(", ") || "none";
  const extraPhrase = (values) =>
    values.length ? `shows ${listValues(values)}` : "shows no number here";
  const plainNumberText = (ownValues, otherValues) => {
    const own = formatValues(ownValues);
    const other = formatValues(otherValues);
    if (own.length && other.length) {
      return `Numbers don't match here: this page says ${own.join(", ")}; the other page says ${other.join(", ")}.`;
    }
    if (own.length) {
      return `This page has a number here that the other page doesn't: ${own.join(", ")}.`;
    }
    if (other.length) {
      return `The other page has a number here that this page doesn't: ${other.join(", ")}.`;
    }
    return "";
  };

  const currentOnly = [];
  const otherOnly = [];
  const blockCurrentOnly = [];
  const blockOtherOnly = [];
  const tableDetails = [];
  const currentMarks = [];
  const otherMarks = [];
  const currentMarkTexts = [];
  const otherMarkTexts = [];
  let mismatched = 0;

  for (const entry of pairs || []) {
    if (entry.current == null || entry.other == null) continue;
    const currentBlock = section.blocks[entry.current];
    const otherBlock = otherSection.blocks[entry.other];
    if (!currentBlock || !otherBlock) continue;

    if (currentBlock.tagName === "TABLE" && otherBlock.tagName === "TABLE") {
      const currentRows = [...currentBlock.rows];
      const otherRows = [...otherBlock.rows];
      const rowCount = Math.max(currentRows.length, otherRows.length);
      for (let r = 0; r < rowCount; r += 1) {
        const currentCells = currentRows[r] ? [...currentRows[r].cells] : [];
        const otherCells = otherRows[r] ? [...otherRows[r].cells] : [];
        const cellCount = Math.max(currentCells.length, otherCells.length);
        const rowLabel = (
          currentCells[0]?.textContent ||
          otherCells[0]?.textContent ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 45);
        for (let c = 0; c < cellCount; c += 1) {
          const currentText = currentCells[c]?.textContent || "";
          const otherText = otherCells[c]?.textContent || "";
          const diff = reconcileWordOne(
            tokenDiff(numberTokens(currentText, currentLang), numberTokens(otherText, otherLang)),
            currentText,
            otherText
          );
          if (!diff.currentOnly.length && !diff.otherOnly.length) continue;
          mismatched += 1;
          currentOnly.push(...diff.currentOnly);
          otherOnly.push(...diff.otherOnly);
          if (currentCells[c]) {
            currentMarks.push(currentCells[c]);
            currentMarkTexts.push(
              plainNumberText(diff.currentOnly, diff.otherOnly) || null
            );
          }
          if (otherCells[c]) {
            otherMarks.push(otherCells[c]);
            otherMarkTexts.push(
              plainNumberText(diff.otherOnly, diff.currentOnly) || null
            );
          }
          tableDetails.push(
            `${rowLabel || `Row ${r + 1}`}: EN ${extraPhrase(diff.currentOnly)}; FR ${extraPhrase(diff.otherOnly)}`
          );
        }
      }
      continue;
    }

    const currentText = blockText(currentBlock);
    const otherText = blockText(otherBlock);
    const diff = reconcileWordOne(
      tokenDiff(numberTokens(currentText, currentLang), numberTokens(otherText, otherLang)),
      currentText,
      otherText
    );
    if (!diff.currentOnly.length && !diff.otherOnly.length) continue;
    mismatched += 1;
    currentOnly.push(...diff.currentOnly);
    otherOnly.push(...diff.otherOnly);
    blockCurrentOnly.push(...diff.currentOnly);
    blockOtherOnly.push(...diff.otherOnly);
    currentMarks.push(currentBlock);
    otherMarks.push(otherBlock);
    currentMarkTexts.push(plainNumberText(diff.currentOnly, diff.otherOnly) || null);
    otherMarkTexts.push(plainNumberText(diff.otherOnly, diff.currentOnly) || null);
  }

  if (!mismatched) return differences;

  const describeExtra = (count) =>
    count === 0
      ? "matches"
      : `${count} differing number${count === 1 ? "" : "s"}`;
  const detailParts = [];
  if (tableDetails.length) {
    const shown = tableDetails.slice(0, 3);
    if (tableDetails.length > 3) shown.push(`+${tableDetails.length - 3} more cells`);
    detailParts.push(shown.join("; "));
  }
  if (blockCurrentOnly.length || blockOtherOnly.length) {
    const currentValues = blockCurrentOnly.map((t) => t.value).sort().join(",");
    const otherValues = blockOtherOnly.map((t) => t.value).sort().join(",");
    if (currentValues && currentValues === otherValues) {
      detailParts.push(
        "the same numbers appear in different blocks on the two pages"
      );
    } else {
      detailParts.push(
        `EN ${extraPhrase(blockCurrentOnly)}; FR ${extraPhrase(blockOtherOnly)}`
      );
    }
  }

  differences.push({
    kind: "numbers",
    group: "blocks",
    label: `Numbers · ${sectionName(section, pair.current)}`,
    en: describeExtra(currentOnly.length),
    fr: describeExtra(otherOnly.length),
    detail: `Numbers differ: ${detailParts.join("; ")}.`,
    numberCurrentValues: formatValues(currentOnly),
    numberOtherValues: formatValues(otherOnly),
    numberCurrentMarkTexts: currentMarkTexts,
    numberOtherMarkTexts: otherMarkTexts,
    currentSection: pair.current,
    otherSection: pair.other,
    alignPosition: position,
    currentMarks,
    otherMarks,
  });
  return differences;
}

/**
 * Image alt text that is missing on one side of a paired image block, or
 * identical on both (probably untranslated). One row per kind per section.
 */
function imageAltDifferences(section, otherSection, pair, position, pairs = []) {
  const differences = [];
  const normalizeAlt = (node) =>
    (node.getAttribute("alt") || "").replace(/\s+/g, " ").trim();

  const missingCurrent = [];
  const missingOther = [];
  const identical = [];

  for (const entry of pairs || []) {
    if (entry.current == null || entry.other == null) continue;
    const currentBlock = section.blocks[entry.current];
    const otherBlock = otherSection.blocks[entry.other];
    if (currentBlock?.tagName !== "IMG" || otherBlock?.tagName !== "IMG") continue;

    const currentAlt = normalizeAlt(currentBlock);
    const otherAlt = normalizeAlt(otherBlock);
    if (!currentAlt && otherAlt) {
      missingCurrent.push([currentBlock, otherBlock]);
    } else if (currentAlt && !otherAlt) {
      missingOther.push([currentBlock, otherBlock]);
    } else if (currentAlt && currentAlt === otherAlt) {
      identical.push([currentBlock, otherBlock]);
    }
  }

  const describeImages = (count) =>
    `${count} image${count === 1 ? "" : "s"}`;

  if (missingCurrent.length || missingOther.length) {
    differences.push({
      kind: "imagealt",
      group: "blocks",
      label: `Image alt text · ${sectionName(section, pair.current)}`,
      en: `${describeImages(missingCurrent.length)} missing alt`,
      fr: `${describeImages(missingOther.length)} missing alt`,
      detail: "Images without alt text on one page only.",
      currentSection: pair.current,
      otherSection: pair.other,
      alignPosition: position,
      currentMarks: [
        ...new Set([
          ...missingCurrent.map(([node]) => node),
          ...missingOther.map(([node]) => node),
        ]),
      ],
      otherMarks: [
        ...new Set([
          ...missingCurrent.map(([, node]) => node),
          ...missingOther.map(([, node]) => node),
        ]),
      ],
    });
  }

  if (identical.length) {
    differences.push({
      kind: "imagealt",
      group: "blocks",
      label: `Image alt text · ${sectionName(section, pair.current)}`,
      en: describeImages(identical.length),
      fr: describeImages(identical.length),
      detail: "Alt text is identical on both pages (possibly untranslated).",
      currentSection: pair.current,
      otherSection: pair.other,
      alignPosition: position,
      currentMarks: identical.map(([node]) => node),
      otherMarks: identical.map(([, node]) => node),
    });
  }

  return differences;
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

function describeShape(shape) {
  const rows = `${shape.rows} row${shape.rows === 1 ? "" : "s"}`;
  const columns = `${shape.columns} column${shape.columns === 1 ? "" : "s"}`;
  return `${rows} × ${columns}`;
}

function differingCounts(a, b) {
  const labels = {
    p: "paragraphs",
    li: "list items",
    table: "tables",
    img: "images",
  };

  return Object.keys(labels)
    .filter((key) => a[key] !== b[key])
    .map((key) => `${labels[key]} ${a[key]} vs ${b[key]}`);
}

/**
 * Whether a section's blocks pair too roughly to trust link counts. An image
 * is its own block, so an image added on one side leaves the paragraphs around
 * it aligned; only text, list and table structure disturb the pairing.
 */
function blocksPairRoughly(a, b) {
  return a.p !== b.p || a.li !== b.li || a.table !== b.table;
}

function sectionName(section, index) {
  // Name the block by its own heading. Numbering it as "Section N" invents a
  // label the page never uses, which reads as if the content called itself
  // that. A subsection keeps the recipe or chapter it belongs to in front of
  // its label, so repeated labels such as "Directions" stay distinguishable.
  const heading = typeof section === "string" ? section : section?.heading || "";
  const context =
    typeof section === "object" && section ? section.contextHeading || "" : "";
  const name = heading || `Untitled heading ${index + 1}`;
  if (!context || context === heading) return name;
  return `${context} · ${name}`;
}

/** Cost of leaving one section unmatched on either side. */
const OUTLINE_GAP = -3;

/**
 * Section numbers that survive translation: 6.1.2, Figure 4-5, A1.1.1. They
 * are the same on both pages even when the heading's words are not, so a
 * shared number is evidence that two headings are the same section.
 */
function headingNumbers(heading) {
  return (
    heading.match(/\b\d+(?:\.\d+)+\b|\b[A-Z]\d+(?:\.\d+)+\b|\b\d+[-–]\d+\b/g) || []
  );
}

/**
 * Counts of a section together with every deeper section under it. A page that
 * orders its recipes or chapters differently still describes each one with the
 * same shape, so the subtree counts identify the section even when it has moved.
 */
function outlineSubtreeCounts(outline) {
  const totals = outline.map((section) => ({
    ...section.counts,
    links: section.links || 0,
    shapes: [...(section.shapes || [])],
  }));

  for (let index = outline.length - 1; index >= 0; index -= 1) {
    const level = outline[index].level;
    for (let next = index + 1; next < outline.length; next += 1) {
      if (outline[next].level <= level) break;
      for (const key of ["p", "li", "table", "img", "links"]) {
        totals[index][key] += totals[next][key] || 0;
      }
      totals[index].shapes.push(...totals[next].shapes);
    }
  }

  return totals;
}

/** The heading outline as a tree, so sibling groups can be aligned as groups. */
function outlineTree(outline) {
  const nodes = outline.map((section, index) => ({
    index,
    level: section.level,
    children: [],
  }));
  const roots = [];
  const stack = [];

  for (const node of nodes) {
    while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(node);
    else roots.push(node);
    stack.push(node);
  }

  return roots;
}

/**
 * A language-neutral structure key for a section. Exact subtree counts are
 * strong evidence that two headings describe the same section even when one
 * page keeps it in a different place; duplicates stay ambiguous and align by
 * position.
 */
function outlineStructureKey(outline, subtree, index) {
  const section = outline[index];
  const counts = subtree[index];
  return [
    section.level,
    counts.p,
    counts.li,
    counts.table,
    counts.img,
    counts.links || 0,
    [...(counts.shapes || [])].sort().join(","),
    section.blocks.length,
  ].join("|");
}

function outlineSubtreeEntries(node, side, entries) {
  entries.push({
    current: side === "current" ? node.index : null,
    other: side === "other" ? node.index : null,
  });
  for (const child of node.children) outlineSubtreeEntries(child, side, entries);
}

/**
 * How much two sections look like the same section. Heading text is translated
 * between pages, so this uses the heading level and the blocks the section
 * holds; identical text (proper nouns, product names) is a small bonus, and a
 * shared section number breaks a near tie without overriding the blocks. The
 * counts passed in cover the whole subtree when the section has subsections.
 */
function outlineMatchScore(a, b, aCounts = a.counts, bCounts = b.counts) {
  let score = a.level === b.level ? 3 : -2;

  let similarity = 0;
  for (const key of ["p", "li", "table", "img"]) {
    const x = aCounts[key];
    const y = bCounts[key];
    similarity += x || y ? Math.min(x, y) / Math.max(x, y) : 1;
  }
  score += 3 * (similarity / 4);

  if (a.heading && b.heading && a.heading.toLowerCase() === b.heading.toLowerCase()) {
    score += 1.5;
  }

  const numbers = headingNumbers(a.heading);
  if (numbers.length && headingNumbers(b.heading).some((value) => numbers.includes(value))) {
    score += 0.5;
  }

  return score;
}

/**
 * Align two lists of sibling sections with Needleman–Wunsch, so a section
 * inserted or removed inside the group becomes one gap instead of shifting
 * every later sibling.
 */
function alignSiblingSections(currentNodes, otherNodes, context) {
  const { currentOutline, otherOutline, currentSubtree, otherSubtree } = context;
  const rows = currentNodes.length;
  const columns = otherNodes.length;
  const pairs = [];

  if (!rows || !columns) {
    for (let i = 0; i < rows; i += 1) pairs.push({ current: i, other: null });
    for (let j = 0; j < columns; j += 1) pairs.push({ current: null, other: j });
    return pairs;
  }

  const width = columns + 1;
  const scores = new Float64Array((rows + 1) * width);
  const at = (i, j) => i * width + j;

  for (let i = 1; i <= rows; i += 1) scores[at(i, 0)] = i * OUTLINE_GAP;
  for (let j = 1; j <= columns; j += 1) scores[at(0, j)] = j * OUTLINE_GAP;

  const pairScore = (i, j) =>
    outlineMatchScore(
      currentOutline[currentNodes[i - 1].index],
      otherOutline[otherNodes[j - 1].index],
      currentSubtree[currentNodes[i - 1].index],
      otherSubtree[otherNodes[j - 1].index]
    );

  for (let i = 1; i <= rows; i += 1) {
    for (let j = 1; j <= columns; j += 1) {
      const pair = scores[at(i - 1, j - 1)] + pairScore(i, j);
      const skipCurrent = scores[at(i - 1, j)] + OUTLINE_GAP;
      const skipOther = scores[at(i, j - 1)] + OUTLINE_GAP;
      scores[at(i, j)] = Math.max(pair, skipCurrent, skipOther);
    }
  }

  const epsilon = 1e-9;
  let i = rows;
  let j = columns;

  while (i > 0 || j > 0) {
    if (i === 0) {
      j -= 1;
      pairs.push({ current: null, other: j });
      continue;
    }
    if (j === 0) {
      i -= 1;
      pairs.push({ current: i, other: null });
      continue;
    }

    const here = scores[at(i, j)];
    const pair = scores[at(i - 1, j - 1)] + pairScore(i, j);
    const skipCurrent = scores[at(i - 1, j)] + OUTLINE_GAP;
    const skipOther = scores[at(i, j - 1)] + OUTLINE_GAP;

    // On a tie, put the extra section on the longer page, so an inserted
    // section is reported as one gap rather than a shift of every later pair.
    const options = [];
    if (Math.abs(here - pair) < epsilon) options.push("pair");
    if (Math.abs(here - skipCurrent) < epsilon) options.push("current");
    if (Math.abs(here - skipOther) < epsilon) options.push("other");

    let choice = options[0];
    if (options.length > 1) {
      if (rows > columns && options.includes("current")) choice = "current";
      else if (columns > rows && options.includes("other")) choice = "other";
      else if (options.includes("pair")) choice = "pair";
    }

    if (choice === "pair") {
      i -= 1;
      j -= 1;
      pairs.push({ current: i, other: j });
    } else if (choice === "current") {
      i -= 1;
      pairs.push({ current: i, other: null });
    } else {
      j -= 1;
      pairs.push({ current: null, other: j });
    }
  }

  return pairs.reverse();
}

/**
 * Align two sibling groups. Sections whose whole subtree has the same shape are
 * paired across reordering, so a recipe moved to a different place on the other
 * page still compares its own blocks; the sections left over keep their reading
 * order with Needleman–Wunsch. A one-sided section brings its subsections with
 * it instead of pairing them with unrelated content.
 */
function alignOutlineGroups(currentNodes, otherNodes, entries, context) {
  if (!currentNodes.length || !otherNodes.length) {
    for (const node of currentNodes) outlineSubtreeEntries(node, "current", entries);
    for (const node of otherNodes) outlineSubtreeEntries(node, "other", entries);
    return;
  }

  const { currentOutline, otherOutline, currentSubtree, otherSubtree } = context;

  const groupByKey = (nodes, outline, subtree) => {
    const groups = new Map();
    for (const node of nodes) {
      const key = outlineStructureKey(outline, subtree, node.index);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(node);
    }
    return groups;
  };

  const currentByKey = groupByKey(currentNodes, currentOutline, currentSubtree);
  const otherByKey = groupByKey(otherNodes, otherOutline, otherSubtree);

  const partner = new Map();
  const reversePartner = new Map();
  const pairedOther = new Set();

  // Unique exact shapes are reliable pairs even when the two pages keep the
  // sections in different places.
  for (const [key, list] of currentByKey) {
    if (list.length !== 1) continue;
    const candidates = otherByKey.get(key);
    if (!candidates || candidates.length !== 1) continue;
    partner.set(list[0].index, candidates[0]);
    reversePartner.set(candidates[0].index, list[0]);
    pairedOther.add(candidates[0].index);
  }

  const leftCurrent = currentNodes.filter((node) => !partner.has(node.index));
  const leftOther = otherNodes.filter((node) => !pairedOther.has(node.index));

  for (const pair of alignSiblingSections(leftCurrent, leftOther, context)) {
    if (pair.current == null || pair.other == null) continue;
    const current = leftCurrent[pair.current];
    const other = leftOther[pair.other];
    partner.set(current.index, other);
    reversePartner.set(other.index, current);
    pairedOther.add(other.index);
  }

  const blockFor = (node) => {
    const counterpart = partner.get(node.index);
    const block = [{ current: node.index, other: counterpart?.index ?? null }];
    if (counterpart) alignOutlineGroups(node.children, counterpart.children, block, context);
    return block;
  };

  // One-sided sections on the other page keep their place beside the matched
  // sibling that precedes them, so their rows stay in the other page's order.
  const before = new Map();
  const after = new Map();
  const trailing = [];

  otherNodes.forEach((node, index) => {
    if (pairedOther.has(node.index)) return;

    const block = [];
    outlineSubtreeEntries(node, "other", block);

    let previous = null;
    for (let i = index - 1; i >= 0; i -= 1) {
      if (pairedOther.has(otherNodes[i].index)) {
        previous = reversePartner.get(otherNodes[i].index);
        break;
      }
    }

    if (previous) {
      if (!after.has(previous.index)) after.set(previous.index, []);
      after.get(previous.index).push(...block);
      return;
    }

    let next = null;
    for (let i = index + 1; i < otherNodes.length; i += 1) {
      if (pairedOther.has(otherNodes[i].index)) {
        next = reversePartner.get(otherNodes[i].index);
        break;
      }
    }

    if (next) {
      if (!before.has(next.index)) before.set(next.index, []);
      before.get(next.index).push(...block);
    } else {
      trailing.push(...block);
    }
  });

  for (const node of currentNodes) {
    if (!partner.has(node.index)) {
      outlineSubtreeEntries(node, "current", entries);
      continue;
    }

    if (before.has(node.index)) entries.push(...before.get(node.index));
    entries.push(...blockFor(node));
    if (after.has(node.index)) entries.push(...after.get(node.index));
  }

  entries.push(...trailing);
}

/**
 * Align two heading outlines. Sibling groups are matched by the shape of their
 * whole subtree, so reordered sections still pair with their counterpart, and
 * within each group Needleman–Wunsch keeps the reading order when the shape
 * cannot decide.
 */
function alignOutlines(currentOutline, otherOutline) {
  const entries = [];
  const context = {
    currentOutline,
    otherOutline,
    currentSubtree: outlineSubtreeCounts(currentOutline),
    otherSubtree: outlineSubtreeCounts(otherOutline),
  };

  alignOutlineGroups(
    outlineTree(currentOutline),
    outlineTree(otherOutline),
    entries,
    context
  );

  return entries;
}

/** Cost of leaving one block unmatched on either side. */
const BLOCK_GAP = -1;

/**
 * The words of a block, with case, accents and punctuation flattened so the
 * same name, number or acronym compares equal on both pages.
 */
function textTokens(text) {
  return (text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function blockTokens(node) {
  const text =
    node.tagName === "IMG" ? node.getAttribute("alt") || "" : node.textContent || "";
  return textTokens(text);
}

/**
 * The sentences of a text with their character range, so a repeated sentence
 * can be mapped back to the paragraph that keeps it.
 */
function sentenceSegments(text) {
  const value = text || "";
  if (!value.trim()) return [];

  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    try {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
      const out = [];
      for (const part of segmenter.segment(value)) {
        const raw = part.segment || "";
        if (!raw.trim()) continue;
        const start = part.index + (raw.length - raw.trimStart().length);
        const trimmed = raw.trim();
        out.push({ start, end: start + trimmed.length, text: trimmed });
      }
      if (out.length) return out;
    } catch {
      // Fall through to the punctuation split below.
    }
  }

  const out = [];
  const pattern = /[^.!?]+[.!?]+|[^.!?]+$/g;
  let match;
  while ((match = pattern.exec(value))) {
    const raw = match[0];
    if (!raw.trim()) continue;
    const trimmed = raw.trim();
    const start = match.index + (raw.length - raw.trimStart().length);
    out.push({ start, end: start + trimmed.length, text: trimmed });
  }
  return out.length ? out : [{ start: 0, end: value.length, text: value }];
}

/**
 * The shortest run of sentences in `text` that holds the given words. Used to
 * find which sentence of a paragraph a repeated paragraph restates.
 */
function sentenceSpanFor(text, targetTokens) {
  const segments = sentenceSegments(text);
  const target = new Set(targetTokens || []);
  if (!segments.length || !target.size) return null;

  let best = null;
  for (let start = 0; start < segments.length; start += 1) {
    for (let end = start; end < segments.length; end += 1) {
      const spanText = segments
        .slice(start, end + 1)
        .map((segment) => segment.text)
        .join(" ");
      const words = new Set(textTokens(spanText));
      let found = 0;
      let numbersMatch = true;
      for (const token of target) {
        if (words.has(token)) found += 1;
        // A figure that differs is a real change, not the same wording.
        else if (/^\d+$/.test(token)) numbersMatch = false;
      }
      if (!numbersMatch) continue;

      const coverage = found / target.size;
      if (coverage < 0.85) continue;
      if (
        !best ||
        coverage > best.coverage ||
        (coverage === best.coverage && words.size < best.size)
      ) {
        best = { start, end, coverage, size: words.size };
      }
    }
  }

  return best;
}

/** A DOM range covering characters [start, end) of a node's text. */
function rangeFromText(node, start, end) {
  if (!node?.ownerDocument) return null;
  const doc = node.ownerDocument;
  // NodeFilter.SHOW_TEXT is 4; the constant keeps the function usable where
  // the DOM globals are not on the global object (tests, workers).
  const walker = doc.createTreeWalker(node, 4);
  const range = doc.createRange();
  let offset = 0;
  let started = false;
  let textNode = walker.nextNode();

  while (textNode) {
    const length = textNode.nodeValue ? textNode.nodeValue.length : 0;
    if (!started && start <= offset + length) {
      range.setStart(textNode, Math.max(0, start - offset));
      started = true;
    }
    if (started && end <= offset + length) {
      range.setEnd(textNode, Math.max(0, end - offset));
      return range;
    }
    offset += length;
    textNode = walker.nextNode();
  }

  if (started) {
    range.setEnd(node, node.childNodes.length);
    return range;
  }
  return null;
}

/**
 * The character offsets of the sentence in the paired block that answers the
 * repeated block, so the pane highlights the equivalent sentence instead of the
 * whole paragraph that also holds another sentence. Offsets rather than a DOM
 * range, because the fetched page's nodes are adopted into the live document
 * when the panes render, which detaches a range made beforehand.
 */
function keptSentenceRange(restatedNode, sourceNode, keptNode) {
  if (!restatedNode || !sourceNode || !keptNode) return null;

  const sourceText = sourceNode.textContent || "";
  const keptText = keptNode.textContent || "";
  const span = sentenceSpanFor(sourceText, blockTokens(restatedNode));
  if (!span) return null;

  const sourceSentences = sentenceSegments(sourceText);
  const keptSentences = sentenceSegments(keptText);
  if (!sourceSentences.length || !keptSentences.length) return null;

  let start = span.start;
  let end = span.end;

  if (sourceSentences.length !== keptSentences.length) {
    // Translations rarely reorder sentences; without a one-to-one count, map
    // the position proportionally and keep at least one sentence.
    const first = Math.floor((start / sourceSentences.length) * keptSentences.length);
    const last =
      Math.ceil(((end + 1) / sourceSentences.length) * keptSentences.length) - 1;
    start = first;
    end = Math.max(first, last);
  }

  start = Math.min(Math.max(0, start), keptSentences.length - 1);
  end = Math.min(Math.max(start, end), keptSentences.length - 1);

  return { start: keptSentences[start].start, end: keptSentences[end].end };
}

/** The fragment part of a link, or an empty string when it has none. */
function hrefFragment(href) {
  if (!href) return "";
  const hash = href.indexOf("#");
  if (hash < 0) return "";
  const fragment = href.slice(hash + 1).trim();
  return fragment ? `#${fragment}` : "";
}

/**
 * A language-neutral identity for a block, taken from its own id or from the
 * first link it owns. On canada.ca manuals and tables of contents the same
 * entry keeps its fragment across languages, even when its wording is
 * translated, so it is a much stronger match than the translated text.
 */
function rememberBlockAnchor(node) {
  if (!node.dataset || node.dataset.gcproAnchor) return;

  const id = node.getAttribute("id");
  if (id) {
    node.dataset.gcproAnchor = `#${id}`;
    return;
  }

  const name = node.getAttribute("name");
  if (name) {
    node.dataset.gcproAnchor = `#${name}`;
    return;
  }

  const direct = [...node.children].find(
    (child) => child.tagName === "A" && child.getAttribute("href")
  );
  const link =
    direct ||
    (/^H[1-6]$/.test(node.tagName) ? node.querySelector("a[href]") : null);
  const fragment = hrefFragment(link?.getAttribute("href"));
  if (fragment) node.dataset.gcproAnchor = fragment;
}

function blockAnchorKey(node) {
  return node?.dataset?.gcproAnchor || "";
}

/**
 * Split a fragment into its prefix and trailing number, so two entries can be
 * compared by numbering: #3-82 and #3-83 are neighbours, while #12-1-1 and
 * #12-2-1 are not, because their prefixes differ.
 */
function anchorNumber(anchor) {
  const match = anchor?.match(/^(.*?)(\d+)$/);
  if (!match) return null;
  return { prefix: match[1], value: Number(match[2]) };
}

/**
 * Dice overlap of two blocks' words, trusted only when enough words match.
 * Translated prose shares few words, so it scores zero and stays aligned by
 * position; names, numbers and acronyms survive translation and score high.
 */
function tokenSimilarity(left, right) {
  if (!left.length || !right.length) return 0;

  const a = new Set(left);
  const b = new Set(right);
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;

  const score = (2 * shared) / (a.size + b.size);
  return score >= 0.25 ? score : 0;
}

/**
 * Align the blocks of two paired sections by tag, so the blocks that exist on
 * only one side are the ones marked as the difference. Translated wording
 * cannot be matched, so a different tag is never treated as a pair. Shared
 * wording that survives translation, such as names and numbers, breaks ties
 * and moves a gap to the block that really differs instead of the tail.
 */
function blockKind(node) {
  // The same sentence is sometimes wrapped in a paragraph on one page and
  // written directly inside a definition description on the other, so both
  // forms pair with each other.
  const tag = node?.tagName || "";
  return tag === "P" || tag === "DT" || tag === "DD" ? "text" : tag;
}

function alignBlocks(currentBlocks, otherBlocks, options = {}) {
  const rows = currentBlocks.length;
  const columns = otherBlocks.length;
  const pairs = [];

  if (!rows || !columns) {
    for (let i = 0; i < rows; i += 1) pairs.push({ current: i, other: null });
    for (let j = 0; j < columns; j += 1) pairs.push({ current: null, other: j });
    return pairs;
  }

  const width = columns + 1;
  const scores = new Float64Array((rows + 1) * width);
  const at = (i, j) => i * width + j;

  for (let i = 1; i <= rows; i += 1) scores[at(i, 0)] = i * BLOCK_GAP;
  for (let j = 1; j <= columns; j += 1) scores[at(0, j)] = j * BLOCK_GAP;

  const currentTokens = currentBlocks.map(blockTokens);
  const otherTokens = otherBlocks.map(blockTokens);
  const currentAnchors = currentBlocks.map(blockAnchorKey);
  const otherAnchors = otherBlocks.map(blockAnchorKey);

  // A fragment shared by exactly one block on each side is a reliable pair.
  // Repeating fragments, such as the same section anchor used by every chapter
  // of a table of contents, are left to the text and order.
  const anchorCounts = (anchors) => {
    const counts = new Map();
    for (const anchor of anchors) {
      if (anchor) counts.set(anchor, (counts.get(anchor) || 0) + 1);
    }
    return counts;
  };
  const currentAnchorCounts = anchorCounts(currentAnchors);
  const otherAnchorCounts = anchorCounts(otherAnchors);

  const pairScore = (i, j) => {
    if (blockKind(currentBlocks[i - 1]) !== blockKind(otherBlocks[j - 1])) return -100;
    // Same-tag blocks pair by default; shared wording only moves the gaps to
    // the blocks that really differ.
    let score = 2 + 2 * tokenSimilarity(currentTokens[i - 1], otherTokens[j - 1]);

    const anchor = currentAnchors[i - 1];
    const otherAnchor = otherAnchors[j - 1];
    if (anchor && otherAnchor) {
      const unique =
        currentAnchorCounts.get(anchor) === 1 &&
        otherAnchorCounts.get(otherAnchor) === 1;

      if (anchor === otherAnchor && unique) {
        // Lists are numbered per entry, so a shared fragment is a strong pair.
        // Other blocks use the stronger boost that a page-wide match earns.
        score += options.listAnchors ? 3 : 6;
      } else if (options.listAnchors && unique) {
        // An inserted list entry renumbers the entries after it. Treat a
        // neighbour as likely and a distant number as unrelated, so the gap
        // lands on the entry that really was inserted.
        const left = anchorNumber(anchor);
        const right = anchorNumber(otherAnchor);
        if (left && right && left.prefix === right.prefix) {
          const distance = Math.abs(left.value - right.value);
          if (distance === 1) score += 4;
          else if (distance === 2) score += 1;
        }
      }
    }

    // The last entries of two parallel lists usually correspond; without this,
    // a shifted tail can hide the entry that was actually added.
    if (options.listAnchors && i === rows && j === columns) {
      const left = anchorNumber(currentAnchors[i - 1]);
      const right = anchorNumber(otherAnchors[j - 1]);
      if (
        left &&
        right &&
        left.prefix === right.prefix &&
        Math.abs(left.value - right.value) <= 1
      ) {
        score += 4;
      }
    }

    // When two pairings are otherwise equal, pair the later entry and leave the
    // earlier one as the extra: an inserted entry shifts the numbering of the
    // entries after it, so the unmatched one sits before its neighbours.
    if (options.listAnchors) score += j * 0.001;

    return score;
  };

  for (let i = 1; i <= rows; i += 1) {
    for (let j = 1; j <= columns; j += 1) {
      const pair = scores[at(i - 1, j - 1)] + pairScore(i, j);
      const skipCurrent = scores[at(i - 1, j)] + BLOCK_GAP;
      const skipOther = scores[at(i, j - 1)] + BLOCK_GAP;
      scores[at(i, j)] = Math.max(pair, skipCurrent, skipOther);
    }
  }

  const epsilon = 1e-9;
  let i = rows;
  let j = columns;

  while (i > 0 || j > 0) {
    if (i === 0) {
      j -= 1;
      pairs.push({ current: null, other: j });
      continue;
    }
    if (j === 0) {
      i -= 1;
      pairs.push({ current: i, other: null });
      continue;
    }

    const here = scores[at(i, j)];
    const skipCurrent = scores[at(i - 1, j)] + BLOCK_GAP;
    const skipOther = scores[at(i, j - 1)] + BLOCK_GAP;

    // On a tie, leave the later block unmatched: an added block is usually
    // appended, so the tail of the longer side is the one to mark.
    if (Math.abs(here - skipCurrent) < epsilon) {
      i -= 1;
      pairs.push({ current: i, other: null });
    } else if (Math.abs(here - skipOther) < epsilon) {
      j -= 1;
      pairs.push({ current: null, other: j });
    } else {
      i -= 1;
      j -= 1;
      pairs.push({ current: i, other: j });
    }
  }

  return pairs.reverse();
}

/** The blocks of a paired section that one page has and the other lacks. */
function blockMarks(a, b, pairs = alignBlocks(a.blocks, b.blocks)) {
  const currentMarks = [];
  const otherMarks = [];

  for (const pair of pairs) {
    if (pair.current == null) {
      const node = b.blocks[pair.other];
      if (!blockRepeatSource(node, b.blocks)) otherMarks.push(node);
    } else if (pair.other == null) {
      const node = a.blocks[pair.current];
      if (!blockRepeatSource(node, a.blocks)) currentMarks.push(node);
    }
  }

  return { currentMarks, otherMarks };
}

/**
 * The block on the same page that already holds this block's wording, or null.
 * A block whose wording appears inside another block is a restatement, not
 * content the other language version lacks. The English page of a report
 * sometimes repeats a paragraph under a second label while the French page
 * keeps it once; reporting the repeat as "Missing" on the French page would
 * name words the French page does have. The restated block earns no missing
 * note, though the paragraph count still records the extra block.
 */
function blockRepeatSource(node, blocks) {
  const tag = node?.tagName || "";
  if (tag !== "P" && tag !== "DT" && tag !== "DD" && tag !== "LI") return null;

  const tokens = blockTokens(node);
  // Short labels, boilerplate and numbers are not evidence of a restatement.
  if (tokens.length < 12) return null;

  const unique = new Set(tokens);
  for (const other of blocks) {
    if (!other || other === node) continue;
    const otherTokens = blockTokens(other);
    if (otherTokens.length < tokens.length) continue;

    const pool = new Set(otherTokens);
    let found = 0;
    let numbersMatch = true;
    for (const token of unique) {
      if (pool.has(token)) found += 1;
      // A different figure is a real change, not a restatement.
      else if (/^\d+$/.test(token)) numbersMatch = false;
    }

    if (numbersMatch && found / unique.size >= 0.85) return other;
  }

  return null;
}

/**
 * One-sided blocks that restate wording already on their own page, with the
 * block that repeats them and the paired block on the other page that holds the
 * same wording. The comparison names them in its row and points at them, since
 * they are where the paragraph counts differ.
 */
function restatedBlocks(a, b, pairs) {
  const rows = [];

  const add = (side, blocks, otherBlocks, node) => {
    const source = blockRepeatSource(node, blocks);
    if (!source) return;

    const sourceIndex = blocks.indexOf(source);
    const sourcePair = pairs.find((pair) => pair[side] === sourceIndex);
    const keptIndex =
      sourcePair == null
        ? null
        : side === "current"
          ? sourcePair.other
          : sourcePair.current;

    rows.push({
      side,
      node,
      source,
      kept: keptIndex == null ? null : otherBlocks[keptIndex],
      // Character offsets of the equivalent sentence inside the kept block.
      keptRange:
        keptIndex == null
          ? null
          : keptSentenceRange(node, source, otherBlocks[keptIndex]),
    });
  };

  for (const pair of pairs) {
    if (pair.current == null) {
      add("other", b.blocks, a.blocks, b.blocks[pair.other]);
    } else if (pair.other == null) {
      add("current", a.blocks, b.blocks, a.blocks[pair.current]);
    }
  }

  return rows;
}

/** A block's words, flattened and shortened for a report row. */
function shortBlockText(node, limit = 90) {
  const text = (blockOwnText(node) || node.textContent || "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/**
 * Where a block sits, using its definition term when it has one and the section
 * heading otherwise, so a report can say "under 'Results achieved'".
 */
function blockContextLabel(node) {
  if (!node) return "";
  const clean = (value) => (value || "").replace(/\s+/g, " ").trim();

  const dd = node.closest("dd");
  if (dd) {
    const term = dd.previousElementSibling;
    if (term?.tagName === "DT") {
      return clean(blockOwnText(term) || term.textContent);
    }
  }

  const term = node.previousElementSibling;
  if (term?.tagName === "DT") {
    return clean(blockOwnText(term) || term.textContent);
  }

  const section = node.dataset?.gcproSec;
  if (section != null) {
    const heading = node
      .getRootNode()
      .querySelector?.(
        `[data-gcpro-kind="heading"][data-gcpro-sec="${section}"]`
      );
    if (heading) return clean(heading.textContent);
  }

  return "";
}

/** Name the restated blocks and where the other page keeps the same wording. */
function blockRestatedDetail(restated, currentName, otherName) {
  if (!restated.length) return "";

  const parts = [];
  for (const row of restated.slice(0, 2)) {
    const name = row.side === "current" ? currentName : otherName;
    const keptName = row.side === "current" ? otherName : currentName;
    const where = blockContextLabel(row.node);
    const keptWhere = blockContextLabel(row.kept);

    let sentence = `The ${name} page has an extra paragraph`;
    if (where) sentence += ` under “${where}”`;
    sentence += `: “${shortBlockText(row.node)}”`;
    if (keptWhere) {
      sentence += `; the ${keptName} page keeps the same wording under “${keptWhere}”`;
    } else {
      sentence += `, which repeats wording already on that page`;
    }
    parts.push(`${sentence}.`);
  }

  if (restated.length > 2) {
    parts.push(`${restated.length - 2} more restated paragraphs.`);
  }

  return parts.join(" ");
}

/** Lists directly inside an item, and items directly inside a list. */
function childLists(node) {
  return [...node.children].filter(
    (child) => child.tagName === "UL" || child.tagName === "OL"
  );
}

function childListItems(list) {
  return [...list.children].filter((child) => child.tagName === "LI");
}

/**
 * Align list items for the missing-item diff. Items carrying a
 * language-invariant anchor — a fragment id or a single reference code
 * such as 1A — that occurs once on each side are paired first, and only
 * the stretches between those seeds are aligned by the DP below, so a
 * cascade cannot run past a known counterpart. The DP itself pairs by
 * token overlap plus character-trigram similarity (cognates such as
 * fatigue/fatigue or muscle/musculaires anchor the alignment), and its
 * traceback prefers pairing over gapping, so gaps land where the items
 * really part ways.
 */
function alignListItems(currentItems, otherItems) {
  const rows = currentItems.length;
  const columns = otherItems.length;
  if (!rows || !columns) {
    const pairs = [];
    for (let i = 0; i < rows; i += 1) pairs.push({ current: i, other: null });
    for (let j = 0; j < columns; j += 1) pairs.push({ current: null, other: j });
    return pairs;
  }

  const featuresOf = (node) => {
    const text = blockOwnText(node);
    const normalized = text
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    const trigrams = new Set();
    for (let i = 0; i + 3 <= normalized.length; i += 1) {
      trigrams.add(normalized.slice(i, i + 3));
    }
    return { tokens: new Set(textTokens(text)), trigrams };
  };
  const currentFeatures = currentItems.map(featuresOf);
  const otherFeatures = otherItems.map(featuresOf);

  const dice = (a, b) => {
    if (!a.size || !b.size) return 0;
    let shared = 0;
    for (const token of a) if (b.has(token)) shared += 1;
    return (2 * shared) / (a.size + b.size);
  };
  const similarity = (i, j) =>
    Math.max(
      dice(currentFeatures[i].tokens, otherFeatures[j].tokens),
      dice(currentFeatures[i].trigrams, otherFeatures[j].trigrams)
    );

  const alignRange = (currentStart, currentEnd, otherStart, otherEnd) => {
    const rangeRows = currentEnd - currentStart;
    const rangeColumns = otherEnd - otherStart;
    const pairs = [];
    if (!rangeRows || !rangeColumns) {
      for (let i = currentStart; i < currentEnd; i += 1) {
        pairs.push({ current: i, other: null });
      }
      for (let j = otherStart; j < otherEnd; j += 1) {
        pairs.push({ current: null, other: j });
      }
      return pairs;
    }

    const width = rangeColumns + 1;
    const at = (i, j) => i * width + j;
    const scores = new Float64Array((rangeRows + 1) * width);
    for (let i = 1; i <= rangeRows; i += 1) {
      for (let j = 1; j <= rangeColumns; j += 1) {
        const pair =
          scores[at(i - 1, j - 1)] +
          0.5 +
          similarity(currentStart + i - 1, otherStart + j - 1);
        scores[at(i, j)] = Math.max(pair, scores[at(i - 1, j)], scores[at(i, j - 1)]);
      }
    }

    const epsilon = 1e-9;
    let i = rangeRows;
    let j = rangeColumns;
    const tied = (value, best) => Math.abs(value - best) < epsilon;
    while (i > 0 || j > 0) {
      const diag =
        i > 0 && j > 0
          ? scores[at(i - 1, j - 1)] +
            0.5 +
            similarity(currentStart + i - 1, otherStart + j - 1)
          : -Infinity;
      const skipOther = j > 0 ? scores[at(i, j - 1)] : -Infinity;
      const skipCurrent = i > 0 ? scores[at(i - 1, j)] : -Infinity;
      const best = Math.max(diag, skipOther, skipCurrent);

      // On a tie in the trailing run (no closing anchor beyond this
      // point), the extra items are the trailing ones: gap them first.
      // Between anchors, ties keep pairing diagonally so a mid-list gap
      // falls where the anchors force it.
      const atEdge = i === rangeRows || j === rangeColumns;
      if (atEdge && rangeColumns > rangeRows && tied(skipOther, best)) {
        j -= 1;
        pairs.push({ current: null, other: otherStart + j });
      } else if (atEdge && rangeRows > rangeColumns && tied(skipCurrent, best)) {
        i -= 1;
        pairs.push({ current: currentStart + i, other: null });
      } else if (tied(diag, best)) {
        i -= 1;
        j -= 1;
        pairs.push({ current: currentStart + i, other: otherStart + j });
      } else if (tied(skipOther, best)) {
        j -= 1;
        pairs.push({ current: null, other: otherStart + j });
      } else {
        i -= 1;
        pairs.push({ current: currentStart + i, other: null });
      }
    }
    return pairs.reverse();
  };

  // Unique anchors seed the alignment: a fragment id (or a lone
  // reference code) occurring once on each side is the same entry in
  // both languages. Seeds must keep reading order — the longest
  // increasing chain wins — and the DP fills only between seeds.
  const anchorKeyOf = (node) => {
    const fragment = blockAnchorKey(node);
    if (fragment) return `frag:${fragment}`;
    const codes = referenceCodes(blockOwnText(node));
    return codes.length === 1 ? `code:${codes[0]}` : "";
  };
  const keyCounts = (keys) => {
    const counts = new Map();
    for (const key of keys) {
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  };
  const currentKeys = currentItems.map(anchorKeyOf);
  const otherKeys = otherItems.map(anchorKeyOf);
  const currentCounts = keyCounts(currentKeys);
  const otherCounts = keyCounts(otherKeys);
  const otherIndexByKey = new Map();
  otherKeys.forEach((key, otherIndex) => {
    if (key && otherCounts.get(key) === 1) otherIndexByKey.set(key, otherIndex);
  });
  const candidates = [];
  currentKeys.forEach((key, currentIndex) => {
    if (key && currentCounts.get(key) === 1 && otherIndexByKey.has(key)) {
      candidates.push({ current: currentIndex, other: otherIndexByKey.get(key) });
    }
  });

  const seeds = [];
  if (candidates.length) {
    const lengths = candidates.map(() => 1);
    const previous = candidates.map(() => -1);
    let best = 0;
    for (let i = 0; i < candidates.length; i += 1) {
      for (let k = 0; k < i; k += 1) {
        if (
          candidates[k].other < candidates[i].other &&
          lengths[k] + 1 > lengths[i]
        ) {
          lengths[i] = lengths[k] + 1;
          previous[i] = k;
        }
      }
      if (lengths[i] > lengths[best]) best = i;
    }
    for (let cursor = best; cursor !== -1; cursor = previous[cursor]) {
      seeds.push(candidates[cursor]);
    }
    seeds.reverse();
  }

  if (!seeds.length) return alignRange(0, rows, 0, columns);

  const pairs = [];
  let currentCursor = 0;
  let otherCursor = 0;
  for (const seed of seeds) {
    pairs.push(
      ...alignRange(currentCursor, seed.current, otherCursor, seed.other)
    );
    pairs.push({ current: seed.current, other: seed.other });
    currentCursor = seed.current + 1;
    otherCursor = seed.other + 1;
  }
  pairs.push(...alignRange(currentCursor, rows, otherCursor, columns));
  return pairs;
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

function listName(list, parent, section) {
  if (parent) {
    // Source entries often read "Section 3 Company drill". The page itself is
    // not divided into numbered sections, so drop that invented prefix and
    // keep the entry's own words.
    return blockOwnText(parent).replace(/^Section\s+\d+\s*/i, "") || "nested list";
  }

  const panel = list.closest(".panel");
  const heading = panel?.querySelector(".panel-heading");
  if (heading) return heading.textContent.replace(/\s+/g, " ").trim();

  return section.heading || "page list";
}

/** Chapter number from a panel heading, used to pair each chapter's list. */
function rootListKey(list) {
  const panel = list.closest(".panel");
  const heading = panel?.querySelector(".panel-heading")?.textContent || "";
  const match = heading.match(/(?:Chapter|Chapitre)\s+([0-9]+[A-Z]?)/i);
  return match ? `chapter:${match[1].toUpperCase()}` : "";
}

/** The lists at the top of a section: not nested inside one of its items. */
function sectionRootLists(section) {
  const blocks = new Set(section.blocks);
  const lists = new Set();

  for (const node of section.blocks) {
    if (node.tagName !== "LI") continue;
    const list = node.parentElement;
    if (!list || (list.tagName !== "UL" && list.tagName !== "OL")) continue;

    const parentItem = list.parentElement?.closest("li");
    if (parentItem && blocks.has(parentItem)) continue;
    lists.add(list);
  }

  return [...lists];
}

function pairRootLists(currentLists, otherLists) {
  const pairs = [];
  const usedCurrent = new Set();
  const usedOther = new Set();

  // Chapter-numbered lists pair by their key first, whatever their order.
  currentLists.forEach((currentList, currentIndex) => {
    const key = rootListKey(currentList);
    if (!key) return;
    const index = otherLists.findIndex(
      (list, position) =>
        !usedOther.has(position) && rootListKey(list) === key
    );
    if (index < 0) return;
    usedCurrent.add(currentIndex);
    usedOther.add(index);
    pairs.push([currentList, otherLists[index], currentIndex]);
  });

  // The rest pair by content, best match first. Pairing purely by
  // position shifts every later pairing when one page carries an extra
  // list (a repeated inventory panel, say), which then reports dozens of
  // entries as missing on the wrong side. Word overlap plus a
  // similar-length bonus keeps the natural counterparts together, and
  // position breaks ties.
  const listWords = (list) => new Set(textTokens(list.textContent || ""));
  const similarity = (currentList, otherList) => {
    const currentWords = listWords(currentList);
    const otherWords = listWords(otherList);
    let shared = 0;
    for (const word of currentWords) if (otherWords.has(word)) shared += 1;
    const dice =
      currentWords.size && otherWords.size
        ? (2 * shared) / (currentWords.size + otherWords.size)
        : 0;
    const currentCount = childListItems(currentList).length;
    const otherCount = childListItems(otherList).length;
    const longest = Math.max(currentCount, otherCount);
    const lengthScore = longest ? 1 - Math.abs(currentCount - otherCount) / longest : 1;
    return dice + 0.3 * lengthScore;
  };

  const candidates = [];
  currentLists.forEach((currentList, currentIndex) => {
    if (usedCurrent.has(currentIndex)) return;
    otherLists.forEach((otherList, otherIndex) => {
      if (usedOther.has(otherIndex)) return;
      candidates.push({
        currentIndex,
        otherIndex,
        score: similarity(currentList, otherList),
      });
    });
  });
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      Math.abs(a.currentIndex - a.otherIndex) -
        Math.abs(b.currentIndex - b.otherIndex) ||
      a.currentIndex - b.currentIndex ||
      a.otherIndex - b.otherIndex
  );
  for (const candidate of candidates) {
    if (
      usedCurrent.has(candidate.currentIndex) ||
      usedOther.has(candidate.otherIndex)
    ) {
      continue;
    }
    usedCurrent.add(candidate.currentIndex);
    usedOther.add(candidate.otherIndex);
    pairs.push([
      currentLists[candidate.currentIndex],
      otherLists[candidate.otherIndex],
      candidate.currentIndex,
    ]);
  }

  pairs.sort((a, b) => a[2] - b[2]);

  return {
    pairs: pairs.map(([currentList, otherList]) => [currentList, otherList]),
    complete:
      pairs.length === currentLists.length && pairs.length === otherLists.length,
  };
}

/** A mark that keeps a large nested list from being washed in one colour. */
function listRowMark(node) {
  if (!childLists(node).length) return node;
  return [...node.children].find((child) => child.tagName === "A") || node;
}

/**
 * One row per entry a list holds on only one page. Combining them into a single
 * row hid how many entries were affected and which one a click would reach, so
 * each entry gets its own jumpable row, anchor and filler note.
 */
function listMissingRow(
  item,
  side,
  listLabel,
  pair,
  position,
  currentName,
  otherName
) {
  const name = stripReferenceCodes(blockOwnText(item)) || "entry";
  const short = name.length > 55 ? `${name.slice(0, 52)}…` : name;
  const anchor = blockAnchorKey(item);
  const present = side === "current" ? currentName : otherName;
  const missing = side === "current" ? otherName : currentName;
  const where = anchor ? ` at ${anchor}` : "";

  return {
    kind: "list",
    group: "lists",
    label: `Lists · ${short}`,
    en: side === "current" ? anchor || "present" : "missing",
    fr: side === "other" ? anchor || "present" : "missing",
    detail: `In “${listLabel}”: this entry is on the ${present} page${where} and missing from the ${missing} page.`,
    showDetail: true,
    currentSection: pair.current,
    otherSection: pair.other,
    alignPosition: position,
    currentMarks: side === "current" ? [listRowMark(item)] : [],
    otherMarks: side === "other" ? [listRowMark(item)] : [],
  };
}

/**
 * Reference codes are printed the same way in both languages: 1A, 1A-1,
 * 7-3-24, 12A-1, A1.1, 4.5.2. They identify an entry, so an aligned pair whose
 * codes differ is a real difference even when the wording cannot be compared.
 * Bare numbers are left out: they are too common in translated prose.
 */
function referenceCodePattern() {
  return /(?<!\d)\d{1,4}[A-Z]?(?:-\d+[A-Z]?)+|(?<!\d)\d{1,4}(?:\.\d+){2,}|(?<![A-Za-z])[A-Z]\d+(?:\.\d+)+|(?<!\d)\d{1,4}[A-Z](?![\dA-Z.-])/gi;
}

/**
 * Remove the reference codes from an entry's words, so a row label names the
 * entry instead of repeating the code shown in the value columns.
 */
function stripReferenceCodes(text) {
  const normalized = text.replace(/(\d)-(?=[A-Z](?:-|\.|$))/gi, "$1");
  return normalized
    .replace(referenceCodePattern(), "")
    .replace(/\s+/g, " ")
    .trim();
}

function referenceCodes(text) {
  // French entries sometimes glue the code to the preceding word
  // ("Dispersion12-1-5"), and sometimes split a letter suffix with a hyphen
  // ("14-A-1" for "14A-1"). Normalize both before matching so they do not
  // become false differences.
  const normalized = text.replace(/(\d)-(?=[A-Z](?:-|\.|$))/gi, "$1");
  const codes = new Set();
  for (const match of normalized.matchAll(referenceCodePattern())) {
    const code = match[0].toUpperCase();
    // A date is not a reference code.
    if (/^\d{4}-\d{2}-\d{2}$/.test(code)) continue;
    codes.add(code);
  }
  return [...codes].sort();
}

function referenceCodeDifference(currentItem, otherItem) {
  const current = referenceCodes(blockOwnText(currentItem));
  const other = referenceCodes(blockOwnText(otherItem));
  if (current.join(",") === other.join(",")) return null;
  return { current, other };
}

function describeReferenceCodes(codes) {
  return codes.length ? codes.join(", ") : "no reference code";
}

/**
 * The separators and letters of a code, with the numbers masked: 1-1-2 and
 * 1-1-3 share a shape, while 1A and 1A-1 do not. A shape change is a format
 * problem worth its own row; a same-shape change is usually a renumbered list
 * and is summarized once per list.
 */
function referenceShape(codes) {
  return codes
    .map((code) => code.replace(/\d+/g, "#"))
    .sort()
    .join("|");
}

function referenceRow(diff, pair, position, currentName, otherName) {
  const entryName =
    stripReferenceCodes(blockOwnText(diff.currentItem)) ||
    stripReferenceCodes(blockOwnText(diff.otherItem)) ||
    "entry";
  const shortName =
    entryName.length > 55 ? `${entryName.slice(0, 52)}…` : entryName;
  const anchor =
    blockAnchorKey(diff.currentItem) || blockAnchorKey(diff.otherItem);
  return {
    kind: "reference",
    group: "references",
    label: `Code · ${shortName}`,
    en: describeReferenceCodes(diff.current),
    fr: describeReferenceCodes(diff.other),
    detail: referenceRowDetail(diff, anchor, currentName, otherName),
    showDetail: true,
    currentSection: pair.current,
    otherSection: pair.other,
    alignPosition: position,
    currentMarks: [listRowMark(diff.currentItem)],
    otherMarks: [listRowMark(diff.otherItem)],
  };
}

function referenceSummaryDetail(diffs) {
  const examples = diffs.slice(0, 3).map((diff) => {
    const name =
      stripReferenceCodes(blockOwnText(diff.currentItem)) ||
      stripReferenceCodes(blockOwnText(diff.otherItem)) ||
      "entry";
    const short = name.length > 45 ? `${name.slice(0, 42)}…` : name;
    return `“${short}” ${describeReferenceCodes(
      diff.current
    )} vs ${describeReferenceCodes(diff.other)}`;
  });
  const rest =
    diffs.length > examples.length
      ? `; and ${diffs.length - examples.length} more`
      : "";
  return `${
    diffs.length === 1 ? "1 entry has" : `${diffs.length} entries have`
  } a different code in the same pattern, so this is a renumbering rather than a malformed code: ${examples.join(
    "; "
  )}${rest}.`;
}

function referenceRowDetail(diff, anchor, currentName, otherName) {
  const where = anchor ? `Same entry ${anchor}` : "The same entry";
  const shape = diff.structural
    ? " The code shape differs, which is a formatting problem."
    : "";
  return `${where}: ${describeReferenceCodes(
    diff.current
  )} on the ${currentName} page, ${describeReferenceCodes(
    diff.other
  )} on the ${otherName} page.${shape}`;
}

/**
 * Rows for lists whose item count differs, including nested lists. The
 * page-wide block row can only say that one page has two more list items; this
 * names the chapter or section that actually gained or lost them.
 */
function listCountDifferences(a, b, pair, position, currentName, otherName) {
  const rows = [];
  const currentLists = sectionRootLists(a);
  const otherLists = sectionRootLists(b);
  const rootPairs = pairRootLists(currentLists, otherLists);

  const compare = (currentList, otherList, currentParent) => {
    const currentItems = childListItems(currentList);
    const otherItems = childListItems(otherList);
    const itemPairs = alignListItems(currentItems, otherItems);

    if (currentItems.length !== otherItems.length) {
      const currentOnly = itemPairs
        .filter((item) => item.other == null)
        .map((item) => currentItems[item.current]);
      const otherOnly = itemPairs
        .filter((item) => item.current == null)
        .map((item) => otherItems[item.other]);

      const listLabel = listName(currentList, currentParent, a);
      for (const item of currentOnly) {
        rows.push(
          listMissingRow(
            item,
            "current",
            listLabel,
            pair,
            position,
            currentName,
            otherName
          )
        );
      }
      for (const item of otherOnly) {
        rows.push(
          listMissingRow(
            item,
            "other",
            listLabel,
            pair,
            position,
            currentName,
            otherName
          )
        );
      }
    }

    const codeDiffs = [];
    for (const item of itemPairs) {
      if (item.current == null || item.other == null) continue;

      const currentItem = currentItems[item.current];
      const otherItem = otherItems[item.other];

      // An aligned pair can keep the same number of items and the same
      // position yet print a different reference code, as 1A and 1A-1 do.
      // Only compare entries that share a fragment anchor: that proves they
      // are the same entry, so a code change is real and not a misalignment
      // from a shifted list.
      const currentAnchor = blockAnchorKey(currentItem);
      const otherAnchor = blockAnchorKey(otherItem);
      const codeDiff = referenceCodeDifference(currentItem, otherItem);
      if (codeDiff && currentAnchor && currentAnchor === otherAnchor) {
        codeDiffs.push({
          currentItem,
          otherItem,
          current: codeDiff.current,
          other: codeDiff.other,
          structural:
            referenceShape(codeDiff.current) !== referenceShape(codeDiff.other),
        });
      }

      const currentChildren = childLists(currentItem);
      const otherChildren = childLists(otherItem);
      const shared = Math.min(currentChildren.length, otherChildren.length);

      for (let index = 0; index < shared; index += 1) {
        compare(
          currentChildren[index],
          otherChildren[index],
          currentItem
        );
      }
    }

    // A code whose shape changed (1A vs 1A-1, 8-71 vs 8-7-1) is a format
    // problem and gets its own row. A code that only renumbered keeps its
    // shape, and a list can hold dozens, so summarize those once instead of
    // burying the format problems in a wall of near-identical rows. A single
    // renumbered entry is clearer as its own row.
    for (const diff of codeDiffs.filter((entry) => entry.structural)) {
      rows.push(referenceRow(diff, pair, position, currentName, otherName));
    }

    const shifted = codeDiffs.filter((entry) => !entry.structural);
    if (shifted.length === 1) {
      rows.push(referenceRow(shifted[0], pair, position, currentName, otherName));
    } else if (shifted.length > 1) {
      // Name the list and say how many entries moved, then show the first
      // code pair instead of a comma list that hides where the change starts.
      const first = shifted[0];
      const rest = shifted.length > 1 ? ` +${shifted.length - 1} more` : "";
      const firstCode = (codes) => codes[0] || "no code";
      rows.push({
        kind: "reference",
        group: "references",
        label: `${shifted.length} entries · ${stripReferenceCodes(
          listName(currentList, currentParent, a)
        )}`,
        en: `${firstCode(first.current)}${rest}`,
        fr: `${firstCode(first.other)}${rest}`,
        detail: referenceSummaryDetail(shifted),
        showDetail: true,
        currentSection: pair.current,
        otherSection: pair.other,
        alignPosition: position,
        currentMarks: shifted.map((entry) => listRowMark(entry.currentItem)),
        otherMarks: shifted.map((entry) => listRowMark(entry.otherItem)),
      });
    }
  };

  for (const [currentList, otherList] of rootPairs.pairs) {
    compare(currentList, otherList, null);
  }

  return { rows, complete: rootPairs.complete };
}

/**
 * Links in one block, counted at the block that holds them rather than at a
 * nested block inside it, so a section's blocks add up to its link count.
 */
function blockOwnLinks(node) {
  return [...node.querySelectorAll("a[href], a[data-gcpro-frag]")].filter(
    (anchor) => {
      if (!linkHasContent(anchor)) return false;
      const host = anchor.closest("[data-gcpro-tag]");
      return !host || host === node;
    }
  );
}

function blockLinkCount(node) {
  return blockOwnLinks(node).length;
}

/** The words a reader sees around a link, for naming it in a report. */
function linkContext(anchor) {
  const row = anchor.closest("tr");
  if (row) return row.textContent.replace(/\s+/g, " ").trim();
  const item = anchor.closest("li");
  if (item) return item.textContent.replace(/\s+/g, " ").trim();
  const paragraph = anchor.closest("p");
  if (paragraph) return paragraph.textContent.replace(/\s+/g, " ").trim();
  return anchor.textContent.replace(/\s+/g, " ").trim();
}

/** The same place in a block, so a link in the same table cell pairs up. */
function linkDomKey(anchor, block) {
  const parts = [];
  let node = anchor;
  while (node && node !== block) {
    const parent = node.parentElement;
    if (!parent) break;
    parts.unshift(`${node.tagName}:${[...parent.children].indexOf(node)}`);
    node = parent;
  }
  return parts.join("/");
}

/**
 * The links one block has and its counterpart lacks. Destinations and wording
 * are translated, so links are paired by destination, then by words that
 * survive translation, then by their place in the block. When the pairing is
 * too uncertain, the row falls back to counts instead of naming the wrong
 * links.
 */
function describeLinkExtras(currentBlock, otherBlock, currentName, otherName) {
  const currentLinks = blockOwnLinks(currentBlock);
  const otherLinks = blockOwnLinks(otherBlock);
  const delta = currentLinks.length - otherLinks.length;
  if (!delta) return "";

  const usedCurrent = new Set();
  const usedOther = new Set();

  const pairBest = (score) => {
    let best = null;
    for (let i = 0; i < currentLinks.length; i += 1) {
      if (usedCurrent.has(i)) continue;
      for (let j = 0; j < otherLinks.length; j += 1) {
        if (usedOther.has(j)) continue;
        const value = score(currentLinks[i], otherLinks[j]);
        if (value > 0 && (!best || value > best.value)) {
          best = { i, j, value };
        }
      }
    }
    if (!best) return false;
    usedCurrent.add(best.i);
    usedOther.add(best.j);
    return true;
  };

  // Exact destinations survive translation: PDFs, external sites, and links
  // that already point at the same place in both languages.
  while (
    pairBest((a, b) => {
      const left = a.getAttribute("href") || a.getAttribute("data-gcpro-frag") || "";
      const right = b.getAttribute("href") || b.getAttribute("data-gcpro-frag") || "";
      return left && left === right ? 3 : 0;
    })
  ) {
    // Keep pairing exact destinations.
  }

  // Names, numbers and acronyms survive translation even when the prose does
  // not, so they are the next strongest evidence.
  while (pairBest((a, b) => tokenSimilarity(blockTokens(a), blockTokens(b)))) {
    // Keep pairing shared wording.
  }

  // Finally pair the same place in the block, such as the same table cell.
  const groupByPlace = (links, used, block) => {
    const groups = new Map();
    links.forEach((link, index) => {
      if (used.has(index)) return;
      const key = linkDomKey(link, block);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(index);
    });
    return groups;
  };
  const currentPlaces = groupByPlace(currentLinks, usedCurrent, currentBlock);
  const otherPlaces = groupByPlace(otherLinks, usedOther, otherBlock);
  for (const [place, currentIndexes] of currentPlaces) {
    const otherIndexes = otherPlaces.get(place);
    if (!otherIndexes) continue;
    const count = Math.min(currentIndexes.length, otherIndexes.length);
    for (let index = 0; index < count; index += 1) {
      usedCurrent.add(currentIndexes[index]);
      usedOther.add(otherIndexes[index]);
    }
  }

  const currentExtras = currentLinks.filter((_, index) => !usedCurrent.has(index));
  const otherExtras = otherLinks.filter((_, index) => !usedOther.has(index));

  // If the side with fewer links still has many unpaired links, the block was
  // reordered or rewritten and the extras cannot be named with confidence.
  if (delta > 0 && otherExtras.length > 2) return "";
  if (delta < 0 && currentExtras.length > 2) return "";
  if (currentExtras.length + otherExtras.length > 8) return "";

  const names = (links) => {
    const shown = links.slice(0, 4).map((anchor) => {
      const visible = linkVisibleText(anchor);
      const meaningful = (s) => (s && /[\p{L}\p{N}]/u.test(s) ? s : "");
      const href = anchor.getAttribute("href") || "";
      const value =
        meaningful(visible) ||
        meaningful(linkContext(anchor)) ||
        href.replace(/^https?:\/\//, "").slice(0, 60) ||
        "(empty link text)";
      const short = value.length > 90 ? `${value.slice(0, 89)}…` : value;
      return `“${short}”`;
    });
    if (links.length > 4) shown.push(`and ${links.length - 4} more`);
    return shown.join(", ");
  };

  const parts = [];
  if (currentExtras.length) parts.push(`${currentName}: ${names(currentExtras)}`);
  if (otherExtras.length) parts.push(`${otherName}: ${names(otherExtras)}`);
  return parts.join("; ");
}

function describeLinks(count) {
  return `${count} link${count === 1 ? "" : "s"}`;
}

/** The 1-based position of each table within its section. */
function tableOrder(blocks) {
  const order = new Map();
  let count = 0;
  for (const node of blocks) {
    if (node.tagName === "TABLE") order.set(node, (count += 1));
  }
  return order;
}

/** A table's caption, the most specific name the page gives it. */
function tableCaption(table) {
  const text = (table.caption?.textContent || "").replace(/\s+/g, " ").trim();
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}

/**
 * Paired tables whose row or column count differs. A table is compared as a
 * whole, so a shape mismatch is reported once and both tables are marked.
 */
function tableShapeDifferences(a, b, pairs, section, position) {
  const differences = [];
  const currentOrder = tableOrder(a.blocks);

  // Collect the tables in page order. Languages sometimes list the same tables
  // in a different order (provinces alphabetised per language, for example),
  // so pairing them by position reports shape changes that are not there.
  const currentTables = [];
  const otherTables = [];
  for (const pair of pairs) {
    const currentTable = pair.current == null ? null : a.blocks[pair.current];
    const otherTable = pair.other == null ? null : b.blocks[pair.other];
    if (currentTable?.tagName === "TABLE") currentTables.push(currentTable);
    if (otherTable?.tagName === "TABLE") otherTables.push(otherTable);
  }

  // Match identical shapes first, whatever their position, so only the tables
  // that really have no counterpart are compared.
  const remainingOther = otherTables.slice();
  const unmatchedCurrent = [];
  for (const table of currentTables) {
    const shape = tableShape(table);
    const index = remainingOther.findIndex((candidate) => {
      const otherShape = tableShape(candidate);
      return otherShape.rows === shape.rows && otherShape.columns === shape.columns;
    });
    if (index === -1) unmatchedCurrent.push(table);
    else remainingOther.splice(index, 1);
  }

  const leftoverCount = Math.max(unmatchedCurrent.length, remainingOther.length);
  for (let index = 0; index < leftoverCount; index += 1) {
    const currentTable = unmatchedCurrent[index] || null;
    const otherTable = remainingOther[index] || null;

    // A table on one side only is already counted as a missing block.
    if (!currentTable || !otherTable) continue;

    const currentShape = tableShape(currentTable);
    const otherShape = tableShape(otherTable);
    if (
      currentShape.rows === otherShape.rows &&
      currentShape.columns === otherShape.columns
    ) {
      continue;
    }
    // A header-only or empty table is a placeholder that scripts fill in
    // (the newsroom DataTable, for example); the parsed counterpart has
    // no body rows to compare against the live one.
    const bodyRows = (table) => table.querySelectorAll("tbody tr").length;
    if (!bodyRows(currentTable) || !bodyRows(otherTable)) continue;
    const caption = tableCaption(currentTable);
    const name = caption
      ? `${caption} · ${sectionName(a, section)}`
      : `Table ${currentOrder.get(currentTable) || "?"} · ${sectionName(
          a,
          section
        )}`;

    differences.push({
      kind: "table",
      group: "tables",
      label: name,
      en: describeShape(currentShape),
      fr: describeShape(otherShape),
      detail: `Table has ${describeShape(currentShape)} vs ${describeShape(otherShape)}.`,
      currentSection: section,
      otherSection: section,
      alignPosition: position,
      currentMarks: [currentTable],
      otherMarks: [otherTable],
      showDetail: true,
    });
  }

  return differences;
}

/**
 * Paired blocks whose link counts differ. Destinations are translated
 * ("/en/..." against "/fr/..."), so the address cannot be matched across
 * languages; the count is the language-invariant part, and the block is where
 * the extra or missing link sits. Only used when the page totals differ, so a
 * translation that merely moves a link does not fill the dock.
 */
function linkCountDifferences(current, other, alignment) {
  const differences = [];
  if (current.links === other.links) return differences;

  const currentName = langName(current.lang);
  const otherName = langName(other.lang);

  for (let position = 0; position < alignment.length; position += 1) {
    const pair = alignment[position];
    if (pair.current == null || pair.other == null) continue;

    const a = current.outline[pair.current];
    const b = other.outline[pair.other];

    // When the section's own blocks differ, they are already reported and the
    // block pairs are only approximate, so their link counts would be noise.
    if (blocksPairRoughly(a.counts, b.counts)) continue;

    // A link that only moved between two blocks of the same section leaves its
    // total unchanged; that is translation, not an extra or missing link.
    const aLinks = a.blocks.reduce((sum, node) => sum + blockLinkCount(node), 0);
    const bLinks = b.blocks.reduce((sum, node) => sum + blockLinkCount(node), 0);
    if (aLinks === bLinks) continue;

    for (const blocks of alignBlocks(a.blocks, b.blocks)) {
      if (blocks.current == null || blocks.other == null) continue;

      const currentBlock = a.blocks[blocks.current];
      const otherBlock = b.blocks[blocks.other];
      const en = blockLinkCount(currentBlock);
      const fr = blockLinkCount(otherBlock);
      if (en === fr) continue;

      const extras = describeLinkExtras(
        currentBlock,
        otherBlock,
        currentName,
        otherName
      );
      const more = Math.abs(fr - en);
      const moreName = fr > en ? otherName : currentName;
      const detail = extras
        ? `Extra links — ${extras}.`
        : `The ${moreName} page has ${more} more link${
            more === 1 ? "" : "s"
          } in this block.`;

      differences.push({
        kind: "links",
        group: "links",
        label: sectionName(a, pair.current),
        en: describeLinks(en),
        fr: describeLinks(fr),
        detail,
        showDetail: true,
        currentSection: pair.current,
        otherSection: pair.other,
        alignPosition: position,
        currentMarks: [currentBlock],
        otherMarks: [otherBlock],
        delta: fr - en,
      });
    }
  }

  return differences;
}

/**
 * Links that point at the other language's version. A link *address* cannot
 * be compared between the pages — Canada.ca destinations are translated
 * (/en/public-health/... against /fr/sante-publique/...), so comparing
 * paths would flag every link. What can be checked is the language
 * segment: a French block linking to an /en/ URL (or the reverse) is a
 * leak worth a reviewer's eye. One row per section, all leaking links
 * marked.
 */
function linkLeakDifferences(current, other, alignment) {
  const differences = [];
  const currentName = langName(current.lang);
  const otherName = langName(other.lang);

  const parseHref = (node, base) => {
    try {
      return new URL(node.getAttribute("href") || "", base);
    } catch {
      return null;
    }
  };
  const displayPath = (url) => {
    if (!url) return "—";
    const text = /(^|\.)canada\.ca$/.test(url.hostname)
      ? url.pathname
      : url.href;
    return text.length > 60 ? `${text.slice(0, 57)}…` : text;
  };
  const leaksIn = (block, base, lang) =>
    [...block.querySelectorAll("a[href]")]
      .filter(linkHasContent)
      .map((node) => ({ node, url: parseHref(node, base) }))
      .filter((item) => {
        if (!item.url || !/(^|\.)canada\.ca$/.test(item.url.hostname)) {
          return false;
        }
        const [first] = item.url.pathname.split("/").filter(Boolean);
        return (first === "en" || first === "fr") && first !== lang;
      });
  const listPaths = (items) => {
    const seen = [...new Set(items.map((item) => displayPath(item.url)))];
    const shown = seen.slice(0, 3);
    if (seen.length > 3) shown.push(`+${seen.length - 3} more`);
    return shown.join(", ") || "—";
  };

  for (let position = 0; position < alignment.length; position += 1) {
    const pair = alignment[position];
    if (pair.current == null || pair.other == null) continue;

    const a = current.outline[pair.current];
    const b = other.outline[pair.other];
    if (blocksPairRoughly(a.counts, b.counts)) continue;

    const currentLeaks = [];
    const otherLeaks = [];
    const currentMarks = [];
    const otherMarks = [];

    for (const blocks of alignBlocks(a.blocks, b.blocks)) {
      if (blocks.current == null || blocks.other == null) continue;

      const currentBlock = a.blocks[blocks.current];
      const otherBlock = b.blocks[blocks.other];
      const cur = leaksIn(currentBlock, current.url, current.lang);
      const oth = leaksIn(otherBlock, other.url, other.lang);
      if (cur.length) {
        currentLeaks.push(...cur);
        otherMarks.push(otherBlock);
      }
      if (oth.length) {
        otherLeaks.push(...oth);
        currentMarks.push(currentBlock);
      }
    }

    if (currentLeaks.length || otherLeaks.length) {
      const leakParts = [];
      if (currentLeaks.length) {
        leakParts.push(`${currentName}: ${listPaths(currentLeaks)}`);
      }
      if (otherLeaks.length) {
        leakParts.push(`${otherName}: ${listPaths(otherLeaks)}`);
      }
      const who =
        currentLeaks.length && otherLeaks.length
          ? "Both pages link"
          : currentLeaks.length
            ? `${currentName} page links`
            : `${otherName} page links`;
      differences.push({
        kind: "linkleak",
        group: "links",
        label: sectionName(a, pair.current),
        en: describeLinks(currentLeaks.length),
        fr: describeLinks(otherLeaks.length),
        detail: `${who} to the other language's version — ${leakParts.join("; ")}.`,
        currentSection: pair.current,
        otherSection: pair.other,
        alignPosition: position,
        currentMarks: [...new Set([...currentLeaks.map((item) => item.node), ...currentMarks])],
        otherMarks: [...new Set([...otherLeaks.map((item) => item.node), ...otherMarks])],
      });
    }
  }

  return differences;
}

/**
 * Extra list entries that are links, already named by the list rows. A table of
 * contents is mostly a list of links, so the page-wide link total can point at
 * the entries that differ instead of only saying how many more there are.
 */
function listLinkExtras(differences) {
  const current = [];
  const other = [];
  let row = null;

  const hasLink = (node) =>
    Boolean(node && (node.tagName === "A" || node.querySelector?.("a[href]")));

  for (const diff of differences) {
    if (diff.group !== "lists") continue;
    const currentLinks = (diff.currentMarks || []).filter(hasLink);
    const otherLinks = (diff.otherMarks || []).filter(hasLink);
    if (!currentLinks.length && !otherLinks.length) continue;
    row ||= diff;
    current.push(...currentLinks);
    other.push(...otherLinks);
  }

  return { current, other, row };
}

/** The section a page without a counterpart should show for an aligned diff. */
function alignedSectionNear(position, side) {
  if (!compareAlignment || !Number.isFinite(position)) return null;
  const key = side === "other" ? "other" : "current";

  for (let distance = 1; distance < compareAlignment.length; distance += 1) {
    const before = compareAlignment[position - distance];
    if (before && before[key] != null) return before[key];
    const after = compareAlignment[position + distance];
    if (after && after[key] != null) return after[key];
  }

  return null;
}

/**
 * A deeper heading that the other page keeps inside the section above it: EN
 * gives "Implementation status assessment grid" its own H5, while FR runs the
 * same blocks inside 6.1.2 and uses a paragraph where EN has the heading.
 * Folding the subsection into its parent compares the same content on both
 * sides and reports the heading itself, instead of marking every block of the
 * subsection as missing from the other page.
 */
function subsectionMerges(alignment, current, other) {
  const merges = new Map();

  for (let position = 0; position < alignment.length - 1; position += 1) {
    const pair = alignment[position];
    if (pair.current == null || pair.other == null) continue;

    const following = alignment[position + 1];
    if (following.current != null && following.other != null) continue;

    // A heading level difference is its own report, so folding only applies
    // when the parent sections themselves match.
    if (current.outline[pair.current].level !== other.outline[pair.other].level) continue;

    const side = following.current != null ? "current" : "other";
    const parentIndex = side === "current" ? pair.current : pair.other;
    const extraIndex = side === "current" ? following.current : following.other;
    // Only a subsection that follows its parent directly is folded.
    if (extraIndex !== parentIndex + 1) continue;

    const parent =
      side === "current" ? current.outline[pair.current] : other.outline[pair.other];
    const counterpart =
      side === "current" ? other.outline[pair.other] : current.outline[pair.current];
    const extra = (side === "current" ? current.outline : other.outline)[extraIndex];
    if (!parent || !counterpart || !extra) continue;
    if (extra.level < parent.level || !extra.blocks.length) continue;
    // A same-level heading only folds when it is an unnumbered label; a
    // numbered section is a real sibling that belongs in the outline.
    if (extra.level === parent.level && headingNumbers(extra.heading).length) continue;

    // The counterpart must hold the subsection's blocks. It may need one extra
    // paragraph, which is where it carries the heading's text instead.
    const paragraphs = counterpart.counts.p - parent.counts.p;
    if (paragraphs !== extra.counts.p && paragraphs !== extra.counts.p + 1) continue;
    if (counterpart.counts.li - parent.counts.li !== extra.counts.li) continue;
    if (counterpart.counts.table - parent.counts.table !== extra.counts.table) continue;
    if (counterpart.counts.img - parent.counts.img !== extra.counts.img) continue;

    merges.set(position, {
      side,
      extra,
      extraIndex,
      counterpart,
      headingBlock: paragraphs === extra.counts.p + 1,
    });
  }

  return merges;
}

/**
 * Footnote markers grouped by their visible number. The numbers are the same
 * on both pages even when the note's wording is translated, so a missing or
 * repeated number is the part that can be reported exactly.
 */
function footnoteRefsByLabel(profile) {
  const refs = new Map();
  for (const ref of profile.footnoteRefs || []) {
    if (!refs.has(ref.label)) refs.set(ref.label, []);
    refs.get(ref.label).push(ref);
  }
  return refs;
}

function footnoteLabelOrder(a, b) {
  const left = Number(a);
  const right = Number(b);
  if (Number.isFinite(left) && Number.isFinite(right) && left !== right) {
    return left - right;
  }
  return String(a).localeCompare(String(b));
}

/**
 * The section a marker sits in, named on the page being read where the two
 * sections pair up, so an extra French marker is still located by the English
 * section name the rest of the dock uses.
 */
function footnoteSectionName(profile, ref, side, displayProfile, alignment) {
  const pair = alignment.find((entry) => entry[side] === ref.section);
  const displayIndex = side === "current" ? ref.section : pair?.current;
  const displaySection =
    displayIndex != null ? displayProfile.outline[displayIndex] : null;
  if (displaySection?.heading) {
    return sectionName(displaySection, displayIndex);
  }

  const section = profile.outline[ref.section];
  if (!section) return "";
  return section.heading
    ? sectionName(section, ref.section)
    : `Untitled heading ${ref.section + 1}`;
}

/** "footnote 21 (How to apply)" or a list of several. */
function formatFootnoteList(labels, refs, profile, side, displayProfile, alignment) {
  const items = labels.map((label) => {
    const ref = refs.get(label)?.[0];
    const where = ref
      ? footnoteSectionName(profile, ref, side, displayProfile, alignment)
      : "";
    return `footnote ${label}${where ? ` (${where})` : ""}`;
  });

  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The alignment position of each section, so markers can be matched by section. */
function footnoteSectionPositions(alignment, side) {
  const positions = new Map();
  alignment.forEach((pair, position) => {
    if (pair[side] != null) positions.set(pair[side], position);
  });
  return positions;
}

/** Footnote refs grouped by the aligned section they sit in. */
function footnoteRefsByPosition(refs, positions) {
  const groups = new Map();
  for (const ref of refs) {
    const position = positions.get(ref.section) ?? null;
    if (!groups.has(position)) groups.set(position, []);
    groups.get(position).push(ref);
  }
  return groups;
}

/** Footnote refs grouped by their visible number. */
function groupFootnoteRefs(refs) {
  const groups = new Map();
  for (const ref of refs) {
    if (!groups.has(ref.label)) groups.set(ref.label, []);
    groups.get(ref.label).push(ref);
  }
  return groups;
}

/**
 * A footnote total that differs says nothing on its own: the useful part is
 * which number is extra or missing, and where it sits. The totals stay on the
 * row, the explanation names the marker or the repeated reference, and the
 * marker that differs is marked in its copy so the row can jump to it.
 */
function footnoteDifferences(current, other, alignment) {
  const currentRefs = footnoteRefsByLabel(current);
  const otherRefs = footnoteRefsByLabel(other);
  const labels = [...new Set([...currentRefs.keys(), ...otherRefs.keys()])].sort(
    footnoteLabelOrder
  );

  const currentPositions = footnoteSectionPositions(alignment, "current");
  const otherPositions = footnoteSectionPositions(alignment, "other");
  const extraCurrent = [];
  const extraOther = [];

  /**
   * Markers are matched by the section they sit in first, so a reference that
   * merely moved is not an extra. What is left over is paired by order, and
   * only the surplus is reported.
   */
  for (const label of labels) {
    const enRefs = currentRefs.get(label) || [];
    const frRefs = otherRefs.get(label) || [];
    if (enRefs.length === frRefs.length) continue;

    const enGroups = footnoteRefsByPosition(enRefs, currentPositions);
    const frGroups = footnoteRefsByPosition(frRefs, otherPositions);
    const positions = new Set([...enGroups.keys(), ...frGroups.keys()]);
    const enRemaining = [];
    const frRemaining = [];

    for (const position of positions) {
      const en = enGroups.get(position) || [];
      const fr = frGroups.get(position) || [];
      const paired = Math.min(en.length, fr.length);
      enRemaining.push(...en.slice(paired));
      frRemaining.push(...fr.slice(paired));
    }

    const crossPaired = Math.min(enRemaining.length, frRemaining.length);
    extraCurrent.push(...enRemaining.slice(crossPaired));
    extraOther.push(...frRemaining.slice(crossPaired));
  }

  const totalDiffers = current.footnotes !== other.footnotes;
  if (!extraCurrent.length && !extraOther.length && !totalDiffers) return [];

  const parts = [];
  const currentExtras = groupFootnoteRefs(extraCurrent);
  const otherExtras = groupFootnoteRefs(extraOther);

  /**
   * A marker that only one page has is a new footnote; a marker whose number
   * both pages already use is a second reference to the same note, so both
   * pages' sections are named to show where the repeat sits.
   */
  const describe = (
    extras,
    profile,
    side,
    refs,
    otherProfile,
    otherSide,
    otherLabelRefs,
    sideName,
    otherName
  ) => {
    const fresh = [];
    const sentences = [];

    for (const [label, list] of extras) {
      const otherList = otherLabelRefs.get(label) || [];
      if (!otherList.length) {
        fresh.push(label);
        continue;
      }

      const extraPlaces = [
        ...new Set(
          list
            .map((ref) =>
              footnoteSectionName(profile, ref, side, current, alignment)
            )
            .filter(Boolean)
        ),
      ];
      const otherPlaces = [
        ...new Set(
          otherList
            .map((ref) =>
              footnoteSectionName(otherProfile, ref, otherSide, current, alignment)
            )
            .filter(Boolean)
        ),
      ];
      const extraWhere = extraPlaces.length
        ? ` in ${extraPlaces.join(" and ")}`
        : "";
      const otherWhere = otherPlaces.length
        ? `, in ${otherPlaces.join(" and ")}`
        : "";

      sentences.push(
        `The ${sideName} page references footnote ${label} ${
          list.length === 1 ? "again" : `${list.length} more times`
        }${extraWhere}; the ${otherName} page references it ${
          otherList.length === 1 ? "once" : `${otherList.length} times`
        }${otherWhere}.`
      );
    }

    if (fresh.length) {
      sentences.unshift(
        `The ${sideName} page adds ${formatFootnoteList(
          fresh,
          refs,
          profile,
          side,
          current,
          alignment
        )}.`
      );
    }

    return sentences;
  };

  parts.push(
    ...describe(
      currentExtras,
      current,
      "current",
      currentRefs,
      other,
      "other",
      otherRefs,
      langName(current.lang),
      langName(other.lang)
    ),
    ...describe(
      otherExtras,
      other,
      "other",
      otherRefs,
      current,
      "current",
      currentRefs,
      langName(other.lang),
      langName(current.lang)
    )
  );

  if (!parts.length) {
    const more =
      current.footnotes > other.footnotes ? langName(current.lang) : langName(other.lang);
    const delta = Math.abs(current.footnotes - other.footnotes);
    parts.push(
      `The ${more} page has ${delta} more footnote marker${
        delta === 1 ? "" : "s"
      }; the numbered references that could be matched agree.`
    );
  }

  const currentMarks = extraCurrent.map((ref) => ref.node);
  const otherMarks = extraOther.map((ref) => ref.node);
  const leadSide = extraCurrent.length ? "current" : "other";
  const leadRef = extraCurrent[0] || extraOther[0] || null;
  const pair = leadRef
    ? alignment.find((entry) => entry[leadSide] === leadRef.section) || null
    : null;

  return [
    {
      kind: "footnotes",
      group: "totals",
      label: "Footnotes",
      en: String(current.footnotes),
      fr: String(other.footnotes),
      detail: parts.join(" "),
      showDetail: true,
      currentSection:
        leadSide === "current" ? leadRef?.section ?? null : pair?.current ?? null,
      otherSection:
        leadSide === "other" ? leadRef?.section ?? null : pair?.other ?? null,
      alignPosition: pair ? alignment.indexOf(pair) : undefined,
      currentMarks,
      otherMarks,
    },
  ];
}

/**
 * Sections the two pages keep in a different order, keyed by alignment
 * position. The alignment still pairs a moved section with its counterpart —
 * the blocks under it are the same content, so pairing keeps the counts,
 * formatting and link checks honest — but the move itself is a difference to
 * fix, so each moved section gets its own row instead of being hidden.
 *
 * Within a sibling group the counterparts' indices should grow along the
 * group's own order. The sections outside a longest increasing run are the
 * ones that moved: everything else can stay put while those are reinserted to
 * restore the order, and a section that merely slid over because a neighbour
 * moved is not also blamed. A moved parent carries its subsections with it,
 * so their own groups stay in order and are not reported again.
 */
function sectionOrderDifferences(current, other, alignment) {
  const moved = new Map();
  const partnerByCurrent = new Map();
  const positionByCurrent = new Map();

  alignment.forEach((pair, position) => {
    if (pair.current == null || pair.other == null) return;
    partnerByCurrent.set(pair.current, pair.other);
    positionByCurrent.set(pair.current, position);
  });
  if (partnerByCurrent.size < 2) return moved;

  const siblingGroups = [];
  const collectGroups = (nodes) => {
    if (nodes.length) siblingGroups.push(nodes);
    for (const node of nodes) collectGroups(node.children);
  };
  collectGroups(outlineTree(current.outline));

  // Indices of a longest strictly increasing run of `sequence`.
  const longestRun = (sequence) => {
    const lengths = sequence.map(() => 1);
    const previous = sequence.map(() => -1);
    let best = 0;

    for (let i = 1; i < sequence.length; i += 1) {
      for (let j = 0; j < i; j += 1) {
        if (sequence[j] < sequence[i] && lengths[j] + 1 > lengths[i]) {
          lengths[i] = lengths[j] + 1;
          previous[i] = j;
        }
      }
      if (lengths[i] > lengths[best]) best = i;
    }

    const run = new Set();
    for (let i = best; i !== -1; i = previous[i]) run.add(i);
    return run;
  };

  const follows = (section, fallbackIndex) => {
    const name = section?.heading || `Untitled heading ${fallbackIndex + 1}`;
    return `follows “${name}”`;
  };

  for (const group of siblingGroups) {
    const paired = group
      .map((node) => node.index)
      .filter((index) => partnerByCurrent.has(index));
    if (paired.length < 2) continue;

    const sequence = paired.map((index) => partnerByCurrent.get(index));
    const inOrder = sequence.every(
      (value, i) => i === 0 || value > sequence[i - 1]
    );
    if (inOrder) continue;

    const unmoved = longestRun(sequence);
    const byOther = [...paired].sort(
      (a, b) => partnerByCurrent.get(a) - partnerByCurrent.get(b)
    );

    paired.forEach((currentIndex, i) => {
      if (unmoved.has(i)) return;

      const otherIndex = partnerByCurrent.get(currentIndex);
      const a = current.outline[currentIndex];
      const b = other.outline[otherIndex];
      const otherPosition = byOther.indexOf(currentIndex);
      const beforeCurrent = i > 0 ? current.outline[paired[i - 1]] : null;
      const beforeOther =
        otherPosition > 0
          ? other.outline[partnerByCurrent.get(byOther[otherPosition - 1])]
          : null;

      moved.set(positionByCurrent.get(currentIndex), {
        kind: "order",
        group: "headings",
        label: sectionName(a, currentIndex),
        en: `${i + 1} of ${paired.length}`,
        fr: `${otherPosition + 1} of ${paired.length}`,
        detail:
          `This section is in a different position: on the ${langName(current.lang)} page it ` +
          `${beforeCurrent ? follows(beforeCurrent, paired[i - 1]) : "is the first of these sections"}; ` +
          `on the ${langName(other.lang)} page it ` +
          `${
            beforeOther
              ? follows(beforeOther, partnerByCurrent.get(byOther[otherPosition - 1]))
              : "is the first of these sections"
          }.`,
        showDetail: true,
        currentSection: currentIndex,
        otherSection: otherIndex,
        alignPosition: positionByCurrent.get(currentIndex),
        currentMarks: a?.headingNode ? [a.headingNode] : [],
        otherMarks: b?.headingNode ? [b.headingNode] : [],
      });
    });
  }

  return moved;
}

/**
 * Compare two profiles and return only the differences, each with enough
 * context for the dock to explain it and, where possible, jump to it.
 */
function compareProfiles(current, other) {
  const differences = [];
  const currentName = langName(current.lang);
  const otherName = langName(other.lang);

  for (const [label, key] of [
    ["Last modified", "modified"],
    ["First published", "issued"],
  ]) {
    const a = current[key];
    const b = other[key];
    if (!a && !b) continue;
    if (a === b) continue;

    differences.push({
      kind: "date",
      group: "dates",
      label,
      en: a || "—",
      fr: b || "—",
      detail:
        a && b ? "" : `Only the ${a ? currentName : otherName} page states this date.`,
    });
  }

  const alignment = alignOutlines(current.outline, other.outline);

  // Counterparts at block level, both directions, so text selected in one
  // copy can box its equivalent block in the other.
  const blockPairs = new Map();
  const pairBlocks = (currentNode, otherNode) => {
    if (!currentNode || !otherNode) return;
    blockPairs.set(currentNode, otherNode);
    blockPairs.set(otherNode, currentNode);
  };

  /**
   * A heading with no blocks directly before a paired section, sharing that
   * section's number, is a stacked label: the other page uses a block (often a
   * paragraph) where this page has an extra heading. Report it once, as the
   * paired section's difference, instead of as a whole missing section with
   * the wrong heading marked.
   */
  const stackedHeadings = new Set();
  const stackedMarks = new Map();
  alignment.forEach((pair, position) => {
    if (pair.current != null && pair.other != null) return;

    const side = pair.current != null ? "current" : "other";
    const present = side === "current" ? current.outline[pair.current] : other.outline[pair.other];
    if (!present || present.blocks.length) return;

    const next = alignment[position + 1];
    if (!next || next.current == null || next.other == null) return;

    const presentIndex = side === "current" ? pair.current : pair.other;
    const nextIndex = side === "current" ? next.current : next.other;
    if (nextIndex !== presentIndex + 1) return;

    const nextSection =
      side === "current" ? current.outline[next.current] : other.outline[next.other];
    const otherSection =
      side === "current" ? other.outline[next.other] : current.outline[next.current];
    if (!nextSection || !otherSection) return;

    const numbers = headingNumbers(present.heading);
    if (!numbers.length) return;
    if (!headingNumbers(otherSection.heading).some((value) => numbers.includes(value))) return;

    stackedHeadings.add(position);
    stackedMarks.set(position + 1, { side, node: nextSection.headingNode });
  });

  const merges = subsectionMerges(alignment, current, other);
  const mergedPositions = new Set([...merges.keys()].map((position) => position + 1));
  const movedSections = sectionOrderDifferences(current, other, alignment);

  alignment.forEach((pair, position) => {
    const a = pair.current != null ? current.outline[pair.current] : null;
    const b = pair.other != null ? other.outline[pair.other] : null;

    if (!a || !b) {
      if (stackedHeadings.has(position) || mergedPositions.has(position)) return;

      const present = a || b;
      const index = a ? pair.current : pair.other;
      // The whole missing section is the issue; mark its blocks, or its
      // heading when it holds no blocks.
      const marks = present.blocks.length
        ? present.blocks
        : [present.headingNode].filter(Boolean);
      differences.push({
        kind: "section",
        group: "headings",
        label: sectionName(present, index),
        en: a ? describeCounts(a.counts) : "—",
        fr: b ? describeCounts(b.counts) : "—",
        detail: `This section exists only on the ${a ? currentName : otherName} page.`,
        currentSection: pair.current,
        otherSection: pair.other,
        alignPosition: position,
        currentMarks: a ? marks : [],
        otherMarks: b ? marks : [],
      });
      return;
    }

    // The alignment pairs a moved section with its counterpart so its blocks
    // still compare, but the move itself is reported in reading order here.
    const movedSection = movedSections.get(position);
    if (movedSection) differences.push(movedSection);

    if (a.level !== b.level) {
      differences.push({
        kind: "section",
        group: "headings",
        label: sectionName(a || b, pair.current),
        en: `H${a.level}`,
        fr: `H${b.level}`,
        detail: `Heading level H${a.level} vs H${b.level}.`,
        currentSection: pair.current,
        otherSection: pair.other,
        alignPosition: position,
        currentMarks: a.headingNode ? [a.headingNode] : [],
        otherMarks: b.headingNode ? [b.headingNode] : [],
      });
      // The level is one difference; the content under the two headings is
      // still comparable, so keep going instead of hiding extra or missing
      // blocks behind the heading row.
    }

    // Section numbers survive translation, so a numbering slip (6.1.2 vs
    // 6.1.3) is a real difference even when levels and order match.
    const currentNumbers = headingNumbers(a.heading);
    const otherNumbers = headingNumbers(b.heading);
    const numbersDiffer =
      currentNumbers.some((n) => !otherNumbers.includes(n)) ||
      otherNumbers.some((n) => !currentNumbers.includes(n));
    if (numbersDiffer) {
      differences.push({
        kind: "heading",
        group: "headings",
        label: sectionName(a || b, pair.current),
        en: currentNumbers.join(", ") || "—",
        fr: otherNumbers.join(", ") || "—",
        detail: `Heading numbers differ: EN ${currentNumbers.join(", ") || "—"} vs FR ${otherNumbers.join(", ") || "—"}.`,
        currentSection: pair.current,
        otherSection: pair.other,
        alignPosition: position,
        currentMarks: a.headingNode ? [a.headingNode] : [],
        otherMarks: b.headingNode ? [b.headingNode] : [],
      });
    }

    const merge = merges.get(position);
    if (merge) {
      // The other page holds this subsection's blocks at the end of its
      // section, and may carry the heading's words in a paragraph where this
      // page has the heading. Splitting the counterpart there compares the
      // same content on both sides instead of marking the whole subsection
      // as missing.
      const extrasCurrent = merge.side === "current";
      const headingSize = merge.headingBlock ? 1 : 0;
      const counterpartBlocks = extrasCurrent ? b.blocks : a.blocks;
      const split = Math.max(
        0,
        counterpartBlocks.length - merge.extra.blocks.length - headingSize
      );
      const counterpartParent = counterpartBlocks.slice(0, split);
      const counterpartBody = counterpartBlocks.slice(split + headingSize);
      const headingParagraph = headingSize ? counterpartBlocks[split] : null;

      const mineKey = extrasCurrent ? "current" : "other";
      const counterpartKey = extrasCurrent ? "other" : "current";

      const extraPairs = alignBlocks(merge.extra.blocks, counterpartBody);
      const marks = { current: [], other: [] };
      if (merge.extra.headingNode) marks[mineKey].push(merge.extra.headingNode);
      if (headingParagraph) marks[counterpartKey].push(headingParagraph);
      pairBlocks(
        extrasCurrent ? merge.extra.headingNode : headingParagraph,
        extrasCurrent ? headingParagraph : merge.extra.headingNode
      );
      for (const p of extraPairs) {
        if (p.current == null) marks[counterpartKey].push(counterpartBody[p.other]);
        else if (p.other == null) marks[mineKey].push(merge.extra.blocks[p.current]);
        else if (extrasCurrent) {
          pairBlocks(merge.extra.blocks[p.current], counterpartBody[p.other]);
        } else {
          pairBlocks(counterpartBody[p.other], merge.extra.blocks[p.current]);
        }
      }

      const number = headingNumbers(merge.counterpart.heading)[0];
      const headingValue = `H${merge.extra.level} heading`;
      const otherValue = merge.headingBlock
        ? "paragraph"
        : number
          ? `inside ${number}`
          : "inline";

      differences.push({
        kind: "section",
        group: "headings",
        label: sectionName(merge.extra, merge.extraIndex),
        en: extrasCurrent ? headingValue : otherValue,
        fr: extrasCurrent ? otherValue : headingValue,
        detail: `The ${langName(extrasCurrent ? current.lang : other.lang)} page gives this content its own heading; the ${langName(
          extrasCurrent ? other.lang : current.lang
        )} page keeps it inside ${merge.counterpart.heading || "the section above"}.`,
        currentSection: extrasCurrent ? merge.extraIndex : pair.current,
        otherSection: extrasCurrent ? pair.other : merge.extraIndex,
        alignPosition: position,
        currentMarks: marks.current,
        otherMarks: marks.other,
      });

      // Tables in the subsection and in its parent are still compared by
      // shape; the split only keeps their blocks from being counted missing.
      differences.push(
        ...tableShapeDifferences(
          { heading: merge.extra.heading, blocks: merge.extra.blocks },
          { heading: merge.counterpart.heading, blocks: counterpartBody },
          extraPairs,
          merge.extraIndex,
          position
        )
      );

      const currentParent = extrasCurrent ? a.blocks : counterpartParent;
      const otherParent = extrasCurrent ? counterpartParent : b.blocks;
      const parentPairs = alignBlocks(currentParent, otherParent);
      for (const p of parentPairs) {
        if (p.current != null && p.other != null) {
          pairBlocks(currentParent[p.current], otherParent[p.other]);
        }
      }
      differences.push(
        ...tableShapeDifferences(
          { heading: a.heading, blocks: currentParent },
          { heading: b.heading, blocks: otherParent },
          parentPairs,
          pair.current,
          position
        )
      );
      return;
    }

    const changed = differingCounts(a.counts, b.counts);
    const pairs = alignBlocks(a.blocks, b.blocks);
    pairBlocks(a.headingNode, b.headingNode);
    for (const p of pairs) {
      if (p.current != null && p.other != null) {
        pairBlocks(a.blocks[p.current], b.blocks[p.other]);
      }
    }

    // Name the list that gained or lost items, instead of only the page-wide
    // total. Each row marks the entries that one page has and the other lacks.
    // Aligned entries are also checked for reference-code changes, which can
    // happen even when both lists hold the same number of items.
    const listDiff = listCountDifferences(
      a,
      b,
      pair,
      position,
      currentName,
      otherName
    );
    differences.push(...listDiff.rows);

    // When every differing list is named above and list items are the only
    // change, the aggregate row would just repeat them and wash the same
    // entries again.
    const listOnly =
      changed.length === 1 &&
      a.counts.li !== b.counts.li &&
      a.counts.p === b.counts.p &&
      a.counts.table === b.counts.table &&
      a.counts.img === b.counts.img;
    const listExplained =
      listOnly && listDiff.complete && listDiff.rows.length > 0;

    // Mark the blocks that only one side has, not the section heading.
    if (changed.length && !listExplained) {
      const marks = blockMarks(a, b, pairs);
      const restated = restatedBlocks(a, b, pairs);

      const stacked = stackedMarks.get(position);
      if (stacked?.node) {
        if (stacked.side === "current") marks.currentMarks.push(stacked.node);
        else marks.otherMarks.push(stacked.node);
      }

      const restatedCurrent = restated
        .filter((row) => row.side === "current")
        .map((row) => row.node);
      const restatedOther = restated
        .filter((row) => row.side === "other")
        .map((row) => row.node);

      // Jump both panes to the paragraph that holds the restated wording, so a
      // row about a repeated paragraph lands on it instead of the section top.
      // The kept block carries the range of the equivalent sentence when the
      // paragraph holds more than that sentence.
      const jumpCurrent = [
        ...restated
          .filter((row) => row.side === "current")
          .map((row) => ({ node: row.node, range: null })),
        ...restated
          .filter((row) => row.side === "other" && row.kept)
          .map((row) => ({ node: row.kept, range: row.keptRange || null })),
      ];
      const jumpOther = [
        ...restated
          .filter((row) => row.side === "other")
          .map((row) => ({ node: row.node, range: null })),
        ...restated
          .filter((row) => row.side === "current" && row.kept)
          .map((row) => ({ node: row.kept, range: row.keptRange || null })),
      ];

      differences.push({
        kind: "section",
        group: "blocks",
        label: sectionName(a, pair.current),
        en: describeCounts(a.counts),
        fr: describeCounts(b.counts),
        detail: [
          `${changed.join("; ")}.`,
          blockRestatedDetail(restated, currentName, otherName),
        ]
          .filter(Boolean)
          .join(" "),
        showDetail: restated.length > 0,
        currentSection: pair.current,
        otherSection: pair.other,
        alignPosition: position,
        currentMarks: marks.currentMarks,
        otherMarks: marks.otherMarks,
        restatedCurrent,
        restatedOther,
        jumpCurrent,
        jumpOther,
      });
    }

    // A table can change shape without changing the section's block counts,
    // so paired tables are checked on every section.
    differences.push(
      ...tableShapeDifferences(a, b, pairs, pair.current, position)
    );

    // Lists whose total item count matches can still indent their items
    // differently. A differing total is already part of the section row above.
    if (a.counts.li === b.counts.li) {
      const structureDiff = listStructureDifference(
        a,
        b,
        currentName,
        otherName
      );
      if (structureDiff) {
        differences.push({
          kind: "list",
          group: "format",
          label: `Lists · ${sectionName(a, pair.current)}`,
          ...structureDiff,
          currentSection: pair.current,
          otherSection: pair.other,
          alignPosition: position,
        });
      }
    }

    // Inline and block formatting can differ while the section's block counts
    // match, such as a label bolded on one page but not the other.
    differences.push(
      ...formattingDifferences(
        a,
        a.headingNode,
        b.headingNode,
        current.format?.[pair.current],
        other.format?.[pair.other],
        pair.current,
        pair.other,
        position,
        a.blocks,
        b.blocks,
        pairs
      )
    );

    // Numbers survive translation, so a differing number in a paired block
    // (74°C vs 71°, a wrong year or amount) is a content error a word-by-word
    // diff between languages cannot show.
    differences.push(...numberDifferences(a, b, pair, position, pairs, current.lang, other.lang));

    // Image alt text is invisible in the rendered page but is the text
    // assistive tech and search get; a missing alt on one side, or an
    // identical alt on both, is worth a reviewer's eye.
    differences.push(...imageAltDifferences(a, b, pair, position, pairs));
  });

  // A link total that differs is reported on the blocks that carry it, so the
  // row can be jumped to. The total stays as a fallback for links that sit
  // outside the paired blocks.
  const linkRows = linkCountDifferences(current, other, alignment);
  differences.push(...linkRows);
  differences.push(...linkLeakDifferences(current, other, alignment));

  const linkDelta = other.links - current.links;
  const explained = linkRows.reduce((sum, row) => sum + row.delta, 0);
  if (linkDelta !== 0 && explained !== linkDelta) {
    const remaining = linkDelta - explained;
    const rest = Math.abs(remaining);
    const moreOn = remaining > 0 ? otherName : currentName;

    // Name the extra entries the list rows already found, so the total is not
    // just a number. They are links themselves on a table of contents.
    const extras = listLinkExtras(differences);
    const names = (nodes) => {
      const values = nodes.map(blockOwnText).filter(Boolean);
      const shown = values.slice(0, 10).map((value) => {
        const short = value.length > 70 ? `${value.slice(0, 67)}…` : value;
        return `“${short}”`;
      });
      if (values.length > 10) shown.push(`and ${values.length - 10} more`);
      return shown.join(", ");
    };
    const extraParts = [];
    if (extras.current.length) {
      extraParts.push(`${currentName}: ${names(extras.current)}`);
    }
    if (extras.other.length) {
      extraParts.push(`${otherName}: ${names(extras.other)}`);
    }

    let detail = `The ${moreOn} page has ${rest} more link${
      rest === 1 ? "" : "s"
    }${linkRows.length ? " outside the blocks listed above" : ""}.`;
    if (extraParts.length) {
      detail += ` Entries that differ — ${extraParts.join("; ")}.`;
    }

    differences.push({
      kind: "count",
      group: "totals",
      label: "Links",
      en: String(current.links),
      fr: String(other.links),
      detail,
      showDetail: true,
      currentSection: extras.row?.currentSection,
      otherSection: extras.row?.otherSection,
      alignPosition: extras.row?.alignPosition,
      currentMarks: extras.current,
      otherMarks: extras.other,
    });
  }

  differences.push(...footnoteDifferences(current, other, alignment));

  return { differences, alignment, blockPairs };
}

/* --------------------------------------------------- comparison panel UI */

function createEl(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function ensureComparePanel() {
  if (comparePanel) return comparePanel;

  const panel = createEl("div", "gcpro-compare");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", "EN / FR content comparison");

  const head = createEl("header", "gcpro-compare-head");
  const titles = createEl("div", "gcpro-compare-titles");
  titles.append(createEl("h2", "gcpro-compare-title", "Content comparison"));
  const beta = createEl("span", "gcpro-compare-beta", "Beta");
  beta.title = "Beta: works, but may still change";
  titles.append(beta);

  panel.dataset.tags = compareTagMode;

  const viewWrap = createEl("div", "gcpro-compare-view-wrap");
  const viewButton = createEl("button", "gcpro-compare-view-btn");
  viewButton.type = "button";
  viewButton.setAttribute("aria-haspopup", "true");
  viewButton.setAttribute("aria-expanded", "false");
  viewButton.append(
    createSvg(COMPARE_VIEW_ICON, 15),
    createEl("span", "", "Viewing options")
  );
  viewButton.addEventListener("click", toggleCompareViewMenu);

  const viewMenu = createEl("div", "gcpro-compare-view-menu");
  viewMenu.hidden = true;
  viewMenu.setAttribute("role", "menu");
  viewMenu.setAttribute("aria-label", "Viewing options");

  const viewRow = (title, description, options, pressedValue, btnClass, dataKey, onPick, stacked = false) => {
    const row = createEl(
      "div",
      stacked ? "gcpro-compare-view-row gcpro-compare-view-row-stacked" : "gcpro-compare-view-row"
    );
    const text = createEl("div", "gcpro-compare-view-row-text");
    text.append(
      createEl("span", "gcpro-compare-view-title", title),
      createEl("span", "gcpro-compare-view-desc", description)
    );

    const seg = createEl("div", "gcpro-compare-view-seg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", title);
    for (const [value, label, optionTitle] of options) {
      const button = createEl(
        "button",
        `gcpro-compare-tags-btn ${btnClass}`,
        label
      );
      button.type = "button";
      button.dataset[dataKey] = value;
      if (optionTitle) button.title = optionTitle;
      button.setAttribute("aria-pressed", String(value === pressedValue));
      button.addEventListener("click", () => onPick(value));
      seg.append(button);
    }

    row.append(text, seg);
    return row;
  };

  viewMenu.append(
    viewRow(
      "Margin labels",
      "Names each block's HTML element in the margin",
      [
        ["off", "Hide"],
        ["outline", "Headings only"],
        ["all", "All blocks"],
      ],
      compareTagMode,
      "gcpro-compare-view-tags-btn",
      "tagMode",
      setCompareTagMode
    ),
    viewRow(
      "Scrolling",
      "How the copies follow each other while scrolling",
      [
        ["position", "Same spot", "Both copies keep the same place in their own pages"],
        ["counterpart", "Match section", "Scrolling one copy moves the other to the matching section"],
        ["off", "Independent", "The copies scroll independently"],
      ],
      compareSyncMode,
      "gcpro-compare-view-sync-btn",
      "syncMode",
      setCompareSyncMode
    ),
    viewRow(
      "Equivalent highlight",
      "Hovering boxes the same block in the other copy",
      [
        ["on", "Show", "Hovering or selecting text boxes the equivalent block in the other copy"],
        ["off", "Hide", "Hovering or selecting text does not box the equivalent block"],
      ],
      compareHighlightEnabled ? "on" : "off",
      "gcpro-compare-view-highlight-btn",
      "highlightMode",
      (value) => setCompareHighlightEnabled(value === "on"),
      true
    ),
    viewRow(
      "Explanations",
      "How difference notes appear on the page",
      [
        ["off", "Info icons", "Show a small info button on each difference; hover, focus or click it for the explanation"],
        ["on", "Always show", "Always show the explanation text next to each difference"],
      ],
      compareLabelsAlways ? "on" : "off",
      "gcpro-compare-view-labels-btn",
      "labelsMode",
      (value) => setCompareLabelsAlways(value === "on"),
      true
    )
  );

  const viewFoot = createEl("div", "gcpro-compare-view-foot");
  const presets = createEl("div", "gcpro-compare-view-presets");
  presets.setAttribute("role", "group");
  presets.setAttribute("aria-label", "View presets");
  for (const [preset, label, presetTitle] of [
    ["review", "Review preset", "Labels on headings, same-spot scrolling, highlight on"],
    ["reading", "Reading preset", "Labels hidden, match-section scrolling, highlight off"],
  ]) {
    const button = createEl("button", "gcpro-compare-view-preset", label);
    button.type = "button";
    button.dataset.preset = preset;
    button.title = presetTitle;
    button.addEventListener("click", () => applyCompareViewPreset(preset));
    presets.append(button);
  }
  viewFoot.append(
    presets,
    createEl("span", "gcpro-compare-view-remembered", "Choices are remembered next time")
  );
  viewMenu.append(viewFoot);

  viewWrap.append(viewButton, viewMenu);
  updateCompareViewButton();

  const close = createEl("button", "gcpro-compare-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close comparison");
  close.addEventListener("click", closeComparePanel);
  head.append(titles, viewWrap, close);

  const panes = createEl("div", "gcpro-compare-panes");
  const dock = createEl("footer", "gcpro-compare-dock");
  panel.append(head, panes, dock);

  document.body.append(panel);
  document.documentElement.classList.add("gcpro-compare-open");
  comparePanel = panel;
  comparePreviousFocus = document.activeElement;
  close.focus({ preventScroll: true });

  compareKeyHandler = (event) => {
    if (!comparePanel) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (compareViewMenuOpen) {
        setCompareViewMenuOpen(false);
        panel.querySelector(".gcpro-compare-view-btn")?.focus();
        return;
      }
      closeComparePanel();
      return;
    }
    if (event.key === "Tab") trapCompareFocus(event, comparePanel);
  };
  document.addEventListener("keydown", compareKeyHandler);
  document.addEventListener("click", onCompareViewDocumentClick);
  updateCompareViewButton();

  return panel;
}

function setCompareTagMode(mode) {
  if (!COMPARE_TAG_MODES.some(([value]) => value === mode)) return;

  compareTagMode = mode;
  const panel = ensureComparePanel();
  panel.dataset.tags = mode;

  for (const button of panel.querySelectorAll(".gcpro-compare-view-tags-btn")) {
    button.setAttribute("aria-pressed", String(button.dataset.tagMode === mode));
  }
  // A hover label belongs to the pointer, not to the new mode.
  for (const label of panel.querySelectorAll(".gcpro-compare-tag.is-shown")) {
    label.classList.remove("is-shown");
  }
  // Turning the gutter on or off changes the page width, so re-measure now
  // rather than waiting for the resize observer.
  for (const place of compareTagPlacers) place();
  layoutAnnotations();
  rememberCompareViewSettings();
  updateCompareViewButton();
}

function setCompareSyncMode(mode) {
  if (!COMPARE_SYNC_MODES.some(([value]) => value === mode)) return;

  compareSyncMode = mode;
  const panel = ensureComparePanel();

  for (const button of panel.querySelectorAll(".gcpro-compare-view-sync-btn")) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.syncMode === mode)
    );
  }

  // Line the other copy up with the English one in the new mode at once, so
  // switching modes is visible instead of waiting for the next scroll.
  if (mode !== "off") {
    const scrollers = [...panel.querySelectorAll(".gcpro-compare-scroll")];
    if (scrollers.length === 2) {
      const top = mappedScrollTop(scrollers[0], scrollers[1]);
      scrollers[1].scrollTop = top;
      compareJumpTargets.set(scrollers[1], top);
    }
  }
  refreshComparePanes();
  rememberCompareViewSettings();
  updateCompareViewButton();
}

function setCompareHighlightEnabled(enabled) {
  compareHighlightEnabled = Boolean(enabled);
  const panel = ensureComparePanel();

  for (const button of panel.querySelectorAll(".gcpro-compare-view-highlight-btn")) {
    button.setAttribute(
      "aria-pressed",
      String((button.dataset.highlightMode === "on") === compareHighlightEnabled)
    );
  }

  const panes = panel.querySelector(".gcpro-compare-panes");
  if (panes) {
    if (compareHighlightEnabled) {
      wireSelectionHighlight(panes);
    } else {
      stopSelectionHighlight();
    }
  }
  rememberCompareViewSettings();
  updateCompareViewButton();
}

function setCompareLabelsAlways(enabled) {
  compareLabelsAlways = Boolean(enabled);
  const panel = ensureComparePanel();
  panel.classList.toggle(
    "gcpro-compare-labels-always",
    compareLabelsAlways
  );

  for (const button of panel.querySelectorAll(".gcpro-compare-view-labels-btn")) {
    button.setAttribute(
      "aria-pressed",
      String((button.dataset.labelsMode === "on") === compareLabelsAlways)
    );
  }

  if (!compareLabelsAlways) closeOpenAnnotations();
  layoutAnnotations();
  rememberCompareViewSettings();
  updateCompareViewButton();
}

/** The View button's tooltip: the choices in plain words. */
function updateCompareViewButton() {
  const button = comparePanel?.querySelector(".gcpro-compare-view-btn");
  if (!button) return;

  const tags = { off: "labels hidden", outline: "headings only", all: "all blocks" }[
    compareTagMode
  ];
  const sync = {
    position: "same spot",
    counterpart: "match section",
    off: "independent",
  }[compareSyncMode];
  button.title = `Viewing options — labels: ${tags} · scrolling: ${sync} · highlight: ${
    compareHighlightEnabled ? "show" : "hide"
  } · explanations: ${compareLabelsAlways ? "always show" : "info icons"}`;
}

function refreshCompareViewButtons() {
  if (!comparePanel) return;

  for (const button of comparePanel.querySelectorAll(".gcpro-compare-view-tags-btn")) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.tagMode === compareTagMode)
    );
  }
  for (const button of comparePanel.querySelectorAll(".gcpro-compare-view-sync-btn")) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.syncMode === compareSyncMode)
    );
  }
  for (const button of comparePanel.querySelectorAll(".gcpro-compare-view-highlight-btn")) {
    button.setAttribute(
      "aria-pressed",
      String((button.dataset.highlightMode === "on") === compareHighlightEnabled)
    );
  }
  for (const button of comparePanel.querySelectorAll(".gcpro-compare-view-labels-btn")) {
    button.setAttribute(
      "aria-pressed",
      String((button.dataset.labelsMode === "on") === compareLabelsAlways)
    );
  }
  updateCompareViewButton();
}

/** Remember the View choices so the next comparison opens with them. */
function rememberCompareViewSettings() {
  try {
    const pending = browser.storage?.local?.set?.({
      compareTags: compareTagMode,
      compareSync: compareSyncMode,
      compareHighlight: compareHighlightEnabled,
      compareLabelsAlways,
    });
    if (pending?.catch) pending.catch(() => {});
  } catch {
    // Storage can be unavailable in private windows; the choices then last
    // only as long as the page does.
  }
}

/** Load the remembered View choices once per page, before Compare opens. */
function loadCompareViewSettings() {
  if (compareViewSettingsReady) return compareViewSettingsReady;

  compareViewSettingsReady = (async () => {
    try {
      const stored = await browser.storage.local.get({
        compareTags: "outline",
        compareSync: "position",
        compareHighlight: true,
        compareLabelsAlways: false,
      });
      if (COMPARE_TAG_MODES.some(([value]) => value === stored.compareTags)) {
        compareTagMode = stored.compareTags;
      }
      if (COMPARE_SYNC_MODES.some(([value]) => value === stored.compareSync)) {
        compareSyncMode = stored.compareSync;
      }
      if (typeof stored.compareHighlight === "boolean") {
        compareHighlightEnabled = stored.compareHighlight;
      }
      if (typeof stored.compareLabelsAlways === "boolean") {
        compareLabelsAlways = stored.compareLabelsAlways;
      }
    } catch {
      // Fall back to the defaults above.
    }

    if (comparePanel) {
      comparePanel.dataset.tags = compareTagMode;
      comparePanel.classList.toggle(
        "gcpro-compare-labels-always",
        compareLabelsAlways
      );
      refreshCompareViewButtons();
    }
  })();

  return compareViewSettingsReady;
}

function setCompareViewMenuOpen(open) {
  const menu = comparePanel?.querySelector(".gcpro-compare-view-menu");
  const button = comparePanel?.querySelector(".gcpro-compare-view-btn");
  if (!menu || !button) return;

  menu.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
  compareViewMenuOpen = open;
}

function toggleCompareViewMenu() {
  setCompareViewMenuOpen(!compareViewMenuOpen);
}

function onCompareViewDocumentClick(event) {
  if (!compareViewMenuOpen || !comparePanel) return;
  const wrap = comparePanel.querySelector(".gcpro-compare-view-wrap");
  if (wrap && !wrap.contains(event.target)) setCompareViewMenuOpen(false);
}

function applyCompareViewPreset(preset) {
  if (preset === "review") {
    setCompareTagMode("outline");
    setCompareSyncMode("position");
    setCompareHighlightEnabled(true);
  } else if (preset === "reading") {
    setCompareTagMode("off");
    setCompareSyncMode("counterpart");
    setCompareHighlightEnabled(false);
  }
}

function trapCompareFocus(event, panel) {
  const focusable = [
    ...panel.querySelectorAll(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ),
  ].filter((node) => node.getClientRects().length > 0);

  if (!focusable.length) return;

  const first = focusable[0];
  const last = focusable[focusable.length - 1];

  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function closeComparePanel() {
  if (!comparePanel) return;

  exitSpotlight();
  clearDiffAnnotations();
  compareToken += 1;
  comparePanel.remove();
  comparePanel = null;
  document.documentElement.classList.remove("gcpro-compare-open");

  if (compareKeyHandler) document.removeEventListener("keydown", compareKeyHandler);
  document.removeEventListener("click", onCompareViewDocumentClick);
  compareViewMenuOpen = false;
  compareKeyHandler = null;

  for (const timer of compareFlashTimers) clearTimeout(timer);
  compareFlashTimers.clear();
  if (compareRangeFlashTimer) {
    clearTimeout(compareRangeFlashTimer);
    compareRangeFlashTimer = null;
  }
  if (typeof CSS !== "undefined" && CSS.highlights) {
    CSS.highlights.delete(COMPARE_RANGE_FLASH);
  }
  stopPaneSync();
  stopSelectionHighlight();
  stopPaneTags();
  compareAlignment = null;
  compareBlockPairs = new Map();
  compareDifferences = [];
  compareExportInfo = null;
  compareDiffNav = [];
  compareDiffNavIndex = -1;

  if (comparePreviousFocus?.focus) {
    comparePreviousFocus.focus({ preventScroll: true });
  }
  comparePreviousFocus = null;
}

function panelParts() {
  const panel = ensureComparePanel();
  return {
    panel,
    panes: panel.querySelector(".gcpro-compare-panes"),
    dock: panel.querySelector(".gcpro-compare-dock"),
  };
}

function dockBar(tone, mark, text) {
  const bar = createEl("div", "gcpro-compare-dock-bar");
  bar.dataset.tone = tone;
  const summary = createEl("p", "gcpro-compare-dock-summary", text);
  summary.setAttribute("role", "status");
  summary.setAttribute("aria-live", "polite");
  bar.append(createEl("span", "gcpro-compare-mark", mark), summary);
  return bar;
}

function statusBox(tone, message, url) {
  const box = createEl("div", "gcpro-compare-status");
  box.dataset.tone = tone;
  box.append(createEl("span", "gcpro-compare-mark", tone === "error" ? "!" : ""));

  const text = createEl("div", "gcpro-compare-status-text");
  text.append(createEl("p", "", message));
  if (url) {
    const link = createEl("a", "", url);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    text.append(link);
  }
  box.append(text);
  return box;
}

function renderCompareLoading(url) {
  const { panes, dock } = panelParts();
  stopPaneSync();
  stopSelectionHighlight();
  stopPaneTags();
  compareAlignment = null;
  compareBlockPairs = new Map();
  compareDifferences = [];
  compareExportInfo = null;
  compareDiffNav = [];
  compareDiffNavIndex = -1;
  panes.replaceChildren(statusBox("loading", "Fetching the other language page…", url));

  dock.dataset.tone = "loading";
  dock.dataset.open = "true";
  dock.replaceChildren(dockBar("loading", "", "Fetching the other language page…"));
}

function fetchErrorMessage(code) {
  if (code === "timeout") return "The other page took too long to respond.";
  if (code === "unsupported-url") return "That page is not on canada.ca.";
  if (code === "not-html") return "That page did not return an HTML document.";
  if (typeof code === "string" && code.startsWith("http-")) {
    return `The other page returned HTTP ${code.slice(5)}.`;
  }
  return "Could not load the other language page.";
}

function renderCompareError(url, message) {
  const { panes, dock } = panelParts();
  stopPaneSync();
  stopSelectionHighlight();
  stopPaneTags();
  compareAlignment = null;
  compareBlockPairs = new Map();
  compareDifferences = [];
  compareExportInfo = null;
  compareDiffNav = [];
  compareDiffNavIndex = -1;
  panes.replaceChildren(statusBox("error", message, null));

  const body = createEl("div", "gcpro-compare-dock-body");
  const actions = createEl("div", "gcpro-compare-dock-actions");

  if (url) {
    const open = createEl(
      "a",
      "gcpro-compare-button",
      `Open ${langName(otherLang(pageLang(document)))} page`
    );
    open.href = url;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    actions.append(open);
  }

  const retry = createEl("button", "gcpro-compare-button is-secondary", "Try again");
  retry.type = "button";
  retry.addEventListener("click", () => startCompare());
  actions.append(retry);
  body.append(actions);

  if (!url) {
    body.append(
      createEl("p", "gcpro-compare-note", "This page has no language link in its source.")
    );
  }

  dock.dataset.tone = "error";
  dock.dataset.open = "true";
  dock.replaceChildren(dockBar("error", "!", message), body);
}

/* ------------------------------------------------ page copies and diffing */

function absoluteUrl(value, baseUrl) {
  try {
    return new URL(value, baseUrl).href;
  } catch {
    return value;
  }
}

function absoluteSrcset(value, baseUrl) {
  return value
    .split(",")
    .map((candidate) => {
      const parts = candidate.trim().split(/\s+/);
      if (!parts[0]) return "";
      parts[0] = absoluteUrl(parts[0], baseUrl);
      return parts.join(" ");
    })
    .filter(Boolean)
    .join(", ");
}

/**
 * Whether a <sup> is a footnote reference. A reference points at a note
 * ("#fn1"); the note's return marker points back at the reference
 * ("#fn1-rf"), so it is not counted twice.
 */
function isFootnoteRef(node) {
  if (node.id && /^fn/i.test(node.id)) return true;
  const link = node.querySelector('a[href^="#fn"]');
  if (!link) return false;
  return !/-rf$/i.test(link.getAttribute("href") || "");
}

/** The visible number of a footnote marker, without its hidden label. */
function footnoteLabel(node) {
  const link = node.querySelector('a[href^="#fn"]') || node;
  const copy = link.cloneNode(true);
  for (const hidden of copy.querySelectorAll(".wb-inv")) hidden.remove();
  const text = copy.textContent.replace(/\s+/g, " ").trim();
  const label = text.replace(/^(?:footnote|note de bas de page)\s*/i, "").trim();
  if (label) return label;
  if (text) return text;

  const target = link.getAttribute?.("href") || node.id || "";
  return target.replace(/^#/, "").replace(/^fn/i, "").replace(/-rf$/i, "");
}

/**
 * Copy the page's content into a detached tree that is safe to display. The
 * copy loses ids and scripts so it cannot collide with, or run in, the live
 * page; links and images are made absolute so they work from either pane.
 */
function sanitizeContent(doc, baseUrl) {
  const source = contentRoot(doc);
  if (!source) return null;

  const root = source.cloneNode(true);

  for (const node of root.querySelectorAll(COMPARE_EXCLUDE)) node.remove();

  // Keep the footnote markers' labels before ids and fragment links are
  // stripped, so the two pages' numbering can still be compared.
  for (const node of root.querySelectorAll("sup")) {
    if (!isFootnoteRef(node)) continue;
    const label = footnoteLabel(node);
    if (label) node.dataset.gcproFn = label;
  }

  // The same entry usually keeps its fragment across the two languages. Save
  // it before ids and fragment links are removed, so the comparison can pair
  // translated list entries by identity instead of by wording.
  for (const node of root.querySelectorAll(
    "h1, h2, h3, h4, h5, h6, p, li, table, img"
  )) {
    rememberBlockAnchor(node);
  }

  for (const node of root.querySelectorAll("[id]")) node.removeAttribute("id");
  for (const node of root.querySelectorAll("a[name]")) node.removeAttribute("name");

  // The link checker's marks describe the live page, not the copy being
  // compared; keep them out of the comparison panes.
  for (const node of root.querySelectorAll("[data-gcpro-link]")) {
    node.removeAttribute("data-gcpro-link");
  }

  for (const node of root.querySelectorAll("*")) {
    for (const attr of [...node.attributes]) {
      if (/^on/i.test(attr.name) || attr.name === "srcdoc") {
        node.removeAttribute(attr.name);
      } else if (/href$/i.test(attr.name) && /^\s*javascript:/i.test(attr.value)) {
        node.removeAttribute(attr.name);
      }
    }
  }

  for (const anchor of root.querySelectorAll("a[href]")) {
    const href = anchor.getAttribute("href");
    if (!href || href.startsWith("#")) {
      // Fragment links cannot navigate inside the detached pane, but they are
      // still real links on the page and must keep counting as links.
      if (href) anchor.dataset.gcproFrag = href;
      anchor.removeAttribute("href");
      continue;
    }

    try {
      const url = new URL(href, baseUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        anchor.removeAttribute("href");
        continue;
      }
      anchor.setAttribute("href", url.href);
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    } catch {
      anchor.removeAttribute("href");
    }
  }

  for (const image of root.querySelectorAll("img")) {
    const src = image.getAttribute("src");
    if (src) image.setAttribute("src", absoluteUrl(src, baseUrl));
    const srcset = image.getAttribute("srcset");
    if (srcset) image.setAttribute("srcset", absoluteSrcset(srcset, baseUrl));
    image.setAttribute("loading", "lazy");
  }

  for (const sourceNode of root.querySelectorAll("source[srcset]")) {
    sourceNode.setAttribute(
      "srcset",
      absoluteSrcset(sourceNode.getAttribute("srcset"), baseUrl)
    );
  }

  return root;
}

/**
 * Mark the blocks that collectOutline counts, plus line breaks, so a
 * difference can be scrolled to and highlighted in both copies of the page and
 * every structural element can carry a margin label.
 */
function tagBlocks(root) {
  let section = -1;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (isExcluded(node)) return NodeFilter.FILTER_REJECT;

      const tag = node.tagName;
      if (/^H[1-6]$/.test(tag)) return NodeFilter.FILTER_ACCEPT;
      if (tag === "P" && !node.closest("li")) return NodeFilter.FILTER_ACCEPT;
      if (holdsOwnTextBlock(node)) return NodeFilter.FILTER_ACCEPT;
      if (tag === "LI" || tag === "TABLE" || tag === "IMG" || tag === "BR") {
        return NodeFilter.FILTER_ACCEPT;
      }
      if (tag === "SUP" && node.dataset.gcproFn) return NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_SKIP;
    },
  });

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const tag = node.tagName;

    if (/^H[1-6]$/.test(tag)) {
      section += 1;
      node.dataset.gcproSec = String(section);
      node.dataset.gcproKind = "heading";
      node.dataset.gcproTag = tag;
      continue;
    }

    // A footnote marker belongs to the section it sits in, so a jump can land
    // on the marker itself rather than on the heading above it.
    if (tag === "SUP") {
      node.dataset.gcproSec = String(Math.max(0, section));
      node.dataset.gcproKind = "fn";
      continue;
    }

    if (section < 0) section = 0;
    node.dataset.gcproSec = String(section);
    node.dataset.gcproTag = tag;

    if (tag === "IMG") {
      node.dataset.gcproKind = "img";
    } else if (tag === "TABLE") {
      node.dataset.gcproKind = "table";
    } else if (tag === "LI") {
      node.dataset.gcproKind = "li";
    } else if (tag === "BR") {
      node.dataset.gcproKind = "br";
    } else {
      node.dataset.gcproKind = "p";
    }
  }
}

function paneTitle(doc) {
  const heading = contentRoot(doc)?.querySelector("h1");
  const text = heading?.textContent || doc.title || "";
  return text.trim().replace(/\s+/g, " ").slice(0, 120);
}

function buildPane(doc, baseUrl) {
  const root = sanitizeContent(doc, baseUrl);
  if (!root) return null;

  tagBlocks(root);

  return {
    lang: pageLang(doc),
    title: paneTitle(doc),
    url: baseUrl,
    root,
    profile: collectProfile(doc, root),
  };
}

/* ---------------------------------------------------- translating the French */

/** A text node split into its surrounding whitespace and its words. */
function edgeSpace(text) {
  const lead = (text.match(/^\s+/) || [""])[0];
  const trail = (text.match(/\s+$/) || [""])[0];
  return {
    lead,
    // One line per node: line breaks inside a text node render as spaces, and
    // the answer is mapped back by line, so they must not split the request.
    core: text
      .slice(lead.length, text.length - trail.length)
      .replace(/\s+/g, " ")
      .trim(),
    trail,
  };
}

/**
 * Text nodes whose words can be translated, leaving code and hidden text alone.
 * With `onlyOwn`, text that belongs to a nested separate block — a list item or
 * table inside the one being translated, or a heading — is left out, so that
 * block keeps its own translation. Inline marks (a footnote number, an image)
 * stay with the words around them, and a paragraph in a table cell stays with
 * the table.
 */
function translatableTextNodes(roots, onlyOwn = false) {
  const nodes = [];
  const skip =
    "script, style, noscript, code, pre, textarea, svg, [hidden], .wb-inv, .gcpro-compare-missing";

  for (const root of roots) {
    if (!root) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || parent.closest(skip)) return NodeFilter.FILTER_REJECT;

        if (onlyOwn) {
          const owner = parent.closest("[data-gcpro-tag]");
          if (owner && owner !== root) {
            const ownerTag = (owner.dataset.gcproTag || owner.tagName || "").toUpperCase();
            if (/^(LI|TABLE|H[1-6])$/.test(ownerTag)) return NodeFilter.FILTER_REJECT;
          }
        }

        // An English passage inside the French page is already in the target
        // language, so it is left as written. A block this extension already
        // translated is marked, so its lang="en" does not hide nested blocks.
        const lang = parent.closest("[lang]:not([data-gcpro-translated])");
        if (lang && !/^fr\b/i.test(lang.getAttribute("lang") || "")) {
          return NodeFilter.FILTER_REJECT;
        }

        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
  }

  return nodes;
}

/** Split a long text into sentence-sized pieces that fit one request. */
function sentenceChunks(text, max) {
  if (text.length <= max) return [text];

  const chunks = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(". ", max);
    if (cut < max / 2) cut = rest.lastIndexOf("; ", max);
    if (cut < max / 2) cut = rest.lastIndexOf(", ", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max - 1;
    chunks.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

function rememberTranslation(source, translated) {
  if (!translated) return;
  if (translateCache.size >= 4000) translateCache.clear();
  translateCache.set(source, translated);
}

async function requestTranslation(lines, from, to) {
  const response = await browser.runtime.sendMessage({
    type: "gcpro:translate",
    text: lines.join("\n"),
    from,
    to,
  });
  if (!response?.ok) throw new Error(response?.error || "network");

  const parts = String(response.text)
    .replace(/\r\n?/g, "\n")
    .replace(/\n+$/, "")
    .split("\n");
  // A single long piece can come back split into sentences on several lines;
  // put it back together rather than failing the whole translation.
  if (lines.length === 1) return [parts.join(" ")];
  if (parts.length !== lines.length) throw new Error("shape");
  return parts;
}

/**
 * Translate the pane's text in place. Each text node is sent as its own line,
 * so links and inline formatting keep their place; a batch of lines goes in one
 * request, and the answer is split back on the same line breaks.
 */
async function translateRoots(roots, from, to, state, onlyOwn = false) {
  const nodes = translatableTextNodes(roots, onlyOwn);
  const pending = [];
  let changed = 0;

  for (const node of nodes) {
    const edge = edgeSpace(node.nodeValue);
    // Leave punctuation, numbers and other language-neutral text untouched.
    if (!edge.core || !/\p{L}/u.test(edge.core)) continue;
    const cached = translateCache.get(edge.core);
    if (cached != null) {
      state.originals.set(node, node.nodeValue);
      node.nodeValue = edge.lead + cached + edge.trail;
      changed += 1;
    } else {
      pending.push({ node, edge });
    }
  }

  let index = 0;
  while (index < pending.length) {
    const batch = [];
    let length = 0;
    while (index < pending.length) {
      const item = pending[index];
      const size = item.edge.core.length;
      if (size > TRANSLATE_BATCH_CHARS) break;
      if (batch.length && length + size + 1 > TRANSLATE_BATCH_CHARS) break;
      batch.push(item);
      length += size + 1;
      index += 1;
    }

    if (!batch.length) {
      const item = pending[index];
      index += 1;
      const pieces = sentenceChunks(item.edge.core, TRANSLATE_BATCH_CHARS);
      const translated = [];
      for (const piece of pieces) {
        const [part] = await requestTranslation([piece], from, to);
        translated.push(part);
      }
      const joined = translated.join(" ").trim();
      if (!joined) continue;
      rememberTranslation(item.edge.core, joined);
      state.originals.set(item.node, item.node.nodeValue);
      item.node.nodeValue = item.edge.lead + joined + item.edge.trail;
      changed += 1;
      continue;
    }

    const results = await requestTranslation(
      batch.map((item) => item.edge.core),
      from,
      to
    );
    let applied = 0;
    results.forEach((result, i) => {
      const item = batch[i];
      const translated = result.trim();
      if (!translated) return;
      rememberTranslation(item.edge.core, translated);
      state.originals.set(item.node, item.node.nodeValue);
      item.node.nodeValue = item.edge.lead + translated + item.edge.trail;
      applied += 1;
    });
    changed += applied;
  }

  return changed;
}

async function requestTranslateAccess() {
  if (!browser.permissions?.request) return true;
  try {
    return await browser.permissions.request({
      origins: TRANSLATE_ORIGINS,
      data_collection: ["websiteContent"],
    });
  } catch {
    return false;
  }
}

/** What the Translate button calls the block the pointer is on. */
function blockLabel(block) {
  const tag = (block.dataset.gcproTag || block.tagName || "").toLowerCase();
  if (/^h[1-6]$/.test(tag)) return "heading";
  if (tag === "p") return "paragraph";
  if (tag === "li") return "list item";
  if (tag === "table") return "table";
  if (tag === "sup") return "footnote";
  return "block";
}

/** Blocks with no words of their own: images, line breaks and footnote marks. */
function hasTranslatableText(block) {
  const tag = (block.dataset.gcproTag || block.tagName || "").toUpperCase();
  return tag !== "IMG" && tag !== "BR" && tag !== "SUP";
}

/**
 * Translate one block at a time. Hovering or focusing a tagged block in the
 * French pane marks it and shows a small Translate button at its top-right,
 * so the button can be clicked without leaving the block. Only that block — a
 * paragraph, a heading, a table or a single list item — is translated.
 */
function addBlockTranslator(info, scroll, page) {
  const button = createEl("button", "gcpro-compare-block-translate", "Translate");
  button.type = "button";
  button.hidden = true;
  button.setAttribute("aria-pressed", "false");
  button.setAttribute("aria-label", "Translate this block");
  page.append(button);

  const note = createEl("p", "gcpro-compare-translate-note");
  note.hidden = true;
  note.setAttribute("role", "status");
  note.setAttribute("aria-live", "polite");
  info.append(note);

  /** Per-block originals, so each block restores on its own. */
  const blocks = new WeakMap();
  const translated = new Set();
  let active = null;
  let busy = false;

  const blockState = (block) => {
    let state = blocks.get(block);
    if (!state) {
      state = {
        originals: new Map(),
        translated: false,
        lang: block.getAttribute("lang"),
      };
      blocks.set(block, state);
    }
    return state;
  };

  const updateNote = () => {
    // No standing attribution line while blocks are translated; the note is
    // kept only for the error messages below.
    if (note.dataset.tone === "info") {
      note.hidden = true;
      note.textContent = "";
    }
  };

  const syncButton = () => {
    if (busy || !active) return;

    const state = blocks.get(active);
    const done = Boolean(state?.translated);
    const label = blockLabel(active);
    button.setAttribute("aria-pressed", String(done));
    button.textContent = done ? "Show original" : "Translate";
    button.title = done
      ? `Show the original French ${label}`
      : `Translate this ${label} with Google Translate`;
    button.setAttribute(
      "aria-label",
      done ? `Show the original French ${label}` : `Translate this ${label}`
    );
  };

  /** Pin the button to the block's top-right, inside the visible pane. */
  const placeButton = () => {
    if (!active) return;

    const pageRect = page.getBoundingClientRect();
    const scrollRect = scroll.getBoundingClientRect();
    const blockRect = active.getBoundingClientRect();

    // Nothing to pin to once the block has been scrolled out of the pane.
    // (A zero-height pane, as in a headless test, keeps the last position.)
    if (
      scrollRect.height > 0 &&
      (blockRect.bottom <= scrollRect.top + 2 || blockRect.top >= scrollRect.bottom - 2)
    ) {
      button.hidden = true;
      return;
    }

    const top = Math.max(
      blockRect.top - pageRect.top + 2,
      scrollRect.top - pageRect.top + 4
    );
    const left = Math.min(
      blockRect.right - pageRect.left - 2,
      scrollRect.right - pageRect.left - 4
    );

    button.style.top = `${Math.round(top)}px`;
    button.style.left = `${Math.round(left)}px`;
    button.hidden = false;
  };

  const clearActive = () => {
    if (!active) return;
    active.classList.remove("gcpro-compare-block-active");
    active = null;
    button.hidden = true;
  };

  const setActive = (block) => {
    if (block === active) {
      // The pointer moved within the same block; keep the button aligned.
      placeButton();
      return;
    }

    active?.classList.remove("gcpro-compare-block-active");
    active = block;
    active?.classList.add("gcpro-compare-block-active");
    syncButton();
    placeButton();
  };

  const restoreBlock = (block) => {
    const state = blocks.get(block);
    if (!state) return;

    for (const [node, text] of state.originals) node.nodeValue = text;
    state.originals.clear();
    state.translated = false;
    translated.delete(block);

    if (state.lang == null) block.removeAttribute("lang");
    else block.setAttribute("lang", state.lang);
    delete block.dataset.gcproTranslated;

    updateNote();
    syncButton();
    placeButton();
  };

  const fail = (message) => {
    note.dataset.tone = "error";
    note.textContent = message;
    note.hidden = false;
  };

  button.addEventListener("click", async () => {
    if (busy || !active) return;

    const block = active;
    const state = blockState(block);

    if (state.translated) {
      restoreBlock(block);
      return;
    }

    busy = true;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "Translating…";
    note.hidden = true;

    // Ask while the click still counts as user input. This also covers the
    // network origins, so the background can reach the translation service.
    const granted = await requestTranslateAccess();
    if (!granted) {
      busy = false;
      button.disabled = false;
      button.removeAttribute("aria-busy");
      fail("Translation needs permission to reach Google Translate.");
      syncButton();
      return;
    }

    try {
      const changed = await translateRoots([block], "fr", "en", state, true);
      if (!changed) {
        fail("No translatable text was found in this block.");
        return;
      }

      block.setAttribute("lang", "en");
      block.dataset.gcproTranslated = "";
      state.translated = true;
      translated.add(block);
      updateNote();
    } catch {
      for (const [node, text] of state.originals) node.nodeValue = text;
      state.originals.clear();
      fail("Translation is unavailable right now. Try again later.");
    } finally {
      busy = false;
      button.disabled = false;
      button.removeAttribute("aria-busy");
      syncButton();
      // The English wording can change the block's height, so re-pin the
      // button to its new top-right corner.
      placeButton();
    }
  });

  const blockAt = (event) => {
    if (!(event.target instanceof Element)) return null;
    let block = event.target.closest("[data-gcpro-tag]");
    if (!block || !page.contains(block)) return null;

    // An image, line break or footnote mark has no words of its own; use the
    // paragraph or list item around it, so pointing at it translates the text.
    while (block && !hasTranslatableText(block)) {
      block = block.parentElement?.closest("[data-gcpro-tag]") || null;
    }
    if (!block || !page.contains(block)) return null;
    return block;
  };

  page.addEventListener("pointerover", (event) => {
    const block = blockAt(event);
    if (block) setActive(block);
  });
  page.addEventListener("focusin", (event) => {
    const block = blockAt(event);
    if (block) setActive(block);
  });
  page.addEventListener("pointerleave", clearActive);
  scroll.addEventListener("scroll", placeButton, { passive: true });
}

function renderPane(pane, side) {
  const section = createEl("section", "gcpro-compare-pane");
  section.dataset.side = side;
  section.setAttribute("aria-label", `${langName(pane.lang)} page`);

  const head = createEl("header", "gcpro-compare-pane-head");
  const info = createEl("div", "gcpro-compare-pane-info");
  const title = createEl(
    "p",
    "gcpro-compare-pane-title",
    pane.title || `${langName(pane.lang)} page`
  );
  info.append(title);

  const meta = createEl("p", "gcpro-compare-pane-meta");
  const link = createEl("a", "", pane.url);
  link.href = pane.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  meta.append(link);
  if (pane.profile.modified) meta.append(` · Modified ${pane.profile.modified}`);
  info.append(meta);

  const now = createEl("p", "gcpro-compare-pane-now");
  const nowText = createEl("span", "gcpro-compare-pane-now-text", "Top of page");
  const diverged = createEl(
    "span",
    "gcpro-compare-pane-diverged",
    "Different section"
  );
  diverged.hidden = true;
  now.append(nowText, diverged);
  info.append(now);

  const badge = createEl(
    "span",
    "gcpro-compare-lang-badge",
    pane.lang.toUpperCase()
  );
  badge.dataset.lang = pane.lang;
  head.append(badge, info);

  const scroll = createEl("div", "gcpro-compare-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("aria-label", `${langName(pane.lang)} page content`);

  const page = createEl("div", "gcpro-compare-page");
  page.lang = pane.lang;
  const content = createEl("div", "gcpro-compare-content");
  while (pane.root.firstChild) content.append(pane.root.firstChild);
  page.append(content);
  scroll.append(page);

  section.append(head, scroll);
  if (pane.lang === "fr") addBlockTranslator(info, scroll, page);

  return section;
}

/**
 * One line per difference: label, the two values, and a chevron when the row
 * jumps to the section. The whole row is the jump target. A row that cannot
 * jump keeps its explanation underneath, and a row can ask for its explanation
 * to stay visible with `showDetail`.
 */
function diffRow(diff) {
  const item = createEl("li", "gcpro-compare-diff");
  item.dataset.kind = diff.kind;
  item.dataset.group = diff.group || "other";

  const jumpable = diff.currentSection != null || diff.otherSection != null;
  const main = createEl(jumpable ? "button" : "div", "gcpro-compare-diff-main");

  if (jumpable) {
    main.type = "button";
    main.setAttribute(
      "aria-label",
      `Show ${diff.label}: EN ${diff.en}, FR ${diff.fr}${
        diff.detail ? `. ${diff.detail}` : ""
      }`
    );
    main.addEventListener("click", () => {
      noteCompareDiffJump(diff);
      jumpToDifference(diff);
    });
  }

  main.append(createEl("span", "gcpro-compare-diff-label", diff.label));

  const values = createEl("span", "gcpro-compare-diff-values");
  values.append(
    createEl("span", "gcpro-compare-lang", "EN"),
    ` ${diff.en} `,
    createEl("span", "gcpro-compare-sep", "·"),
    createEl("span", "gcpro-compare-lang", "FR"),
    ` ${diff.fr}`
  );
  main.append(values);

  if (jumpable) {
    const go = createEl("span", "gcpro-compare-diff-go", "→");
    go.setAttribute("aria-hidden", "true");
    main.append(go);
  }

  item.append(main);

  // Show what the difference sits in, so the row explains itself without a
  // click; clicking still jumps to the marked blocks either way.
  if (jumpable) {
    const excerpt =
      compareDiffExcerpt(diff, "current") || compareDiffExcerpt(diff, "other");
    if (excerpt) {
      item.append(
        createEl(
          "p",
          "gcpro-compare-diff-snippet",
          excerpt.length > 180 ? `${excerpt.slice(0, 177)}…` : excerpt
        )
      );
    }
  }

  if (diff.detail && (!jumpable || diff.showDetail)) {
    item.append(createEl("p", "gcpro-compare-diff-detail", diff.detail));
  }

  return item;
}

/** Issue groups, in the order the dock shows them. */
const DIFF_GROUPS = [
  ["dates", "Dates", "Last modified and first published dates."],
  [
    "headings",
    "Headings",
    "Heading levels, sections kept in a different order, and headings one page renders as a paragraph.",
  ],
  [
    "blocks",
    "Blocks",
    "Sections with extra or missing paragraphs, lists, tables or images, differing numbers, or image alt text problems.",
  ],
  [
    "lists",
    "Lists",
    "Lists with a different number of items. Each entry that only one page has gets its own row.",
  ],
  [
    "references",
    "References",
    "The printed code on the same entry, such as 1A vs 1A-1 or 8-71 vs 8-7-1. A changed code shape gets its own row; renumbered lists are grouped.",
  ],
  [
    "format",
    "Formatting",
    "Bold, italic and other formatting counts, and lists nested differently.",
  ],
  ["tables", "Tables", "Tables with a different number of rows or columns."],
  ["links", "Links", "Blocks where one page has more or fewer links, or links that point at the other language's version; each extra link is named."],
  [
    "totals",
    "Totals",
    "Page-wide counts, and links that sit outside the paired blocks.",
  ],
];

/**
 * The dock's issue tabs: one button per group, with the number of issues beside
 * its name, and one panel of rows shown at a time. Every group keeps its tab;
 * groups with nothing to report move to a Success section on the right, so the
 * full set of checks stays visible instead of disappearing. The tab bar stays
 * at the top of the dock while the rows scroll. Tabs are chosen with the mouse
 * or with the arrow keys, Home and End.
 */
function renderDiffTabs(groups) {
  const wrap = createEl("div", "gcpro-compare-tabs-wrap");
  const bar = createEl("div", "gcpro-compare-tabs");
  bar.setAttribute("role", "tablist");
  bar.setAttribute("aria-label", "Issue types");

  const panels = createEl("div", "gcpro-compare-tab-panels");
  const entries = [];

  function select(index, focus) {
    entries.forEach((entry, i) => {
      const on = i === index;
      entry.tab.setAttribute("aria-selected", String(on));
      entry.tab.tabIndex = on ? 0 : -1;
      entry.panel.hidden = !on;
    });
    if (focus) entries[index].tab.focus();
    const body = wrap.closest(".gcpro-compare-dock-body");
    if (body) body.scrollTop = 0;
  }

  function addTab(group, host) {
    const { key, label, description, rows } = group;
    const empty = !rows.length;
    const tabId = `gcpro-compare-tab-${key}`;
    const panelId = `${tabId}-panel`;

    const tab = createEl("button", "gcpro-compare-tab");
    tab.type = "button";
    tab.id = tabId;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", panelId);
    if (description) tab.title = description;
    tab.dataset.group = key;
    if (empty) tab.dataset.success = "true";

    const dot = createEl("span", "gcpro-compare-tab-dot");
    dot.setAttribute("aria-hidden", "true");
    tab.append(
      dot,
      createEl("span", "gcpro-compare-tab-label", label),
      createEl(
        "span",
        "gcpro-compare-tab-count",
        empty ? "✓" : String(rows.length)
      )
    );

    const panel = createEl("div", "gcpro-compare-tab-panel");
    panel.id = panelId;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tabId);
    panel.tabIndex = 0;

    if (empty) {
      panel.append(
        createEl(
          "p",
          "gcpro-compare-tab-empty",
          "No differences in this category."
        )
      );
    } else {
      // Say what this tab checks, so a row's short label makes sense on its own.
      if (description) {
        panel.append(createEl("p", "gcpro-compare-tab-intro", description));
      }
      const list = createEl("ul", "gcpro-compare-tab-list");
      for (const diff of rows) list.append(diffRow(diff));
      panel.append(list);
    }

    const index = entries.length;
    tab.addEventListener("click", () => select(index, false));
    tab.addEventListener("keydown", (event) => {
      let next = null;
      if (event.key === "ArrowRight") next = (index + 1) % entries.length;
      else if (event.key === "ArrowLeft") next = (index - 1 + entries.length) % entries.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = entries.length - 1;
      if (next === null) return;
      event.preventDefault();
      select(next, true);
    });

    entries.push({ tab, panel });
    host.append(tab);
    panels.append(panel);
  }

  const active = groups.filter((group) => group.rows.length);
  const success = groups.filter((group) => !group.rows.length);

  for (const group of active) addTab(group, bar);

  if (success.length) {
    const successGroup = createEl("div", "gcpro-compare-tabs-success");
    successGroup.setAttribute("role", "group");
    successGroup.setAttribute("aria-label", "Success: no differences");
    if (active.length) {
      successGroup.dataset.separated = "true";
      successGroup.style.marginLeft = "auto";
    }
    successGroup.append(
      createEl("span", "gcpro-compare-tabs-success-label", "Success")
    );
    for (const group of success) addTab(group, successGroup);
    bar.append(successGroup);
  }

  wrap.append(bar, panels);
  select(0, false);
  return wrap;
}

/**
 * The findings as a plain markdown note a coder can be handed: both page
 * addresses, then every difference grouped as in the dock, with its EN and FR
 * values, the sections involved and its explanation. Nothing here fixes
 * anything; it only notes down what differs so the fix can be made in the
 * source pages.
 */
function buildCompareReportText() {
  const info = compareExportInfo;
  if (!info) return "";

  const lines = [
    `# EN/FR comparison: ${info.current.title || info.current.url}`,
    "",
    `- English: ${info.current.url}`,
  ];
  if (info.other.title && info.other.title !== info.current.title) {
    lines.push(`- French title: ${info.other.title}`);
  }
  lines.push(
    `- French: ${info.other.url}`,
    `- Generated: ${info.generatedAt.toISOString()}`,
    `- Differences: ${compareDifferences.length}`,
    ""
  );

  if (!compareDifferences.length) {
    lines.push("No structural differences found.", "");
    return lines.join("\n");
  }

  const groupLabel = (key) =>
    DIFF_GROUPS.find(([value]) => value === key)?.[1] || "Other";
  const sectionNameAt = (names, index) =>
    index == null ? null : names[index] || `section ${index + 1}`;

  const groups = [];
  for (const diff of compareDifferences) {
    const key = diff.group || "other";
    if (!groups.some(([value]) => value === key)) groups.push([key, []]);
    groups.find(([value]) => value === key)[1].push(diff);
  }
  const ordered = [
    ...DIFF_GROUPS.map(([key]) => key).filter((key) =>
      groups.some(([value]) => value === key)
    ),
    ...groups.map(([key]) => key).filter(
      (key) => !DIFF_GROUPS.some(([value]) => value === key)
    ),
  ];

  for (const key of ordered) {
    const rows = groups.find(([value]) => value === key)[1];
    lines.push(`## ${groupLabel(key)} (${rows.length})`, "");

    rows.forEach((diff, index) => {
      lines.push(`${index + 1}. ${diff.label}`);
      lines.push(`   - EN: ${diff.en}`);
      lines.push(`   - FR: ${diff.fr}`);
      const enSection = sectionNameAt(info.currentSections, diff.currentSection);
      const frSection = sectionNameAt(info.otherSections, diff.otherSection);
      if (enSection || frSection) {
        lines.push(
          `   - Section: EN ${enSection || "—"} / FR ${frSection || "—"}`
        );
      }
      if (diff.detail) lines.push(`   - Detail: ${diff.detail}`);
      lines.push("");
    });
  }

  return lines.join("\n");
}

/* ------------------------------------------------- Word report (.docx) */

/**
 * The findings as a Word document a coder can be handed: a title and summary,
 * then one marked-up table per difference — the EN and FR values highlighted,
 * the sections involved, the explanation, and the marked blocks' own text as
 * context. The document is built directly as OpenXML in a stored (not
 * deflated) zip, so no library or network is needed.
 */
const CRC32_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32Of(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Zip entries with no compression: simplest layout Word accepts. */
function zipStore(entries) {
  const encoder = new TextEncoder();
  const now = new Date();
  const dosTime =
    ((now.getHours() & 31) << 11) |
    ((now.getMinutes() & 63) << 5) |
    (Math.floor(now.getSeconds() / 2) & 31);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) |
    (((now.getMonth() + 1) & 15) << 5) |
    (now.getDate() & 31);

  const chunks = [];
  const central = [];
  let offset = 0;
  const emit = (bytes) => {
    chunks.push(bytes);
    offset += bytes.length;
  };

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data =
      typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const crc = crc32Of(data);
    const localOffset = offset;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    emit(new Uint8Array(local.buffer));
    emit(nameBytes);
    emit(data);

    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 20, true);
    header.setUint16(10, 0, true);
    header.setUint16(12, dosTime, true);
    header.setUint16(14, dosDate, true);
    header.setUint32(16, crc, true);
    header.setUint32(20, data.length, true);
    header.setUint32(24, data.length, true);
    header.setUint16(28, nameBytes.length, true);
    header.setUint32(42, localOffset, true);
    central.push(new Uint8Array(header.buffer), nameBytes);
  }

  const centralStart = offset;
  let centralSize = 0;
  for (const chunk of central) {
    emit(chunk);
    centralSize += chunk.length;
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, centralStart, true);
  emit(new Uint8Array(end.buffer));

  const out = new Uint8Array(offset);
  let position = 0;
  for (const chunk of chunks) {
    out.set(chunk, position);
    position += chunk.length;
  }
  return out;
}

function xmlEscapeText(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function docxRun(text, opts = {}) {
  const props = [];
  if (opts.bold) props.push("<w:b/>");
  if (opts.italic) props.push("<w:i/>");
  if (opts.highlight) props.push(`<w:highlight w:val="${opts.highlight}"/>`);
  if (opts.color) props.push(`<w:color w:val="${opts.color}"/>`);
  if (opts.size) props.push(`<w:sz w:val="${opts.size}"/>`);
  return `<w:r>${props.length ? `<w:rPr>${props.join("")}</w:rPr>` : ""}<w:t xml:space="preserve">${xmlEscapeText(text)}</w:t></w:r>`;
}

function docxPara(content, opts = {}) {
  const runs = opts.raw ? content : docxRun(content, opts);
  const props = [];
  if (opts.style) props.push(`<w:pStyle w:val="${opts.style}"/>`);
  if (opts.spacingBefore || opts.spacingAfter) {
    props.push(
      `<w:spacing w:before="${opts.spacingBefore || 0}" w:after="${opts.spacingAfter || 0}"/>`
    );
  }
  return `<w:p>${props.length ? `<w:pPr>${props.join("")}</w:pPr>` : ""}${runs}</w:p>`;
}

function docxCell(content, { width = 7200, shading = null, span = 1 } = {}) {
  return `<w:tc><w:tcPr>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ""}<w:tcW w:w="${width}" w:type="dxa"/>${shading ? `<w:shd w:val="clear" w:color="auto" w:fill="${shading}"/>` : ""}</w:tcPr>${content}</w:tc>`;
}

function docxTable(rows, widths) {
  const border = (tag) =>
    `<w:${tag} w:val="single" w:sz="4" w:space="0" w:color="B0B7C3"/>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>` +
    ["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("") +
    `</w:tblBorders></w:tblPr><w:tblGrid>` +
    widths.map((width) => `<w:gridCol w:w="${width}"/>`).join("") +
    `</w:tblGrid>` +
    rows.map((cells) => `<w:tr>${cells.join("")}</w:tr>`).join("") +
    `</w:tbl>`
  );
}

/** The text of the blocks a difference marks, as context for the coder. */
function compareDiffExcerpt(diff, side) {
  const marks = (side === "current" ? diff.currentMarks : diff.otherMarks) || [];
  const texts = [];

  for (const node of marks.slice(0, 3)) {
    if (!node) continue;
    let raw;
    if (node.tagName === "TD" || node.tagName === "TH") {
      const cellText = (node.textContent || "").trim().replace(/\s+/g, " ");
      const firstCell = node.closest("tr")?.cells?.[0];
      const rowText =
        firstCell && firstCell !== node
          ? (firstCell.textContent || "").trim().replace(/\s+/g, " ")
          : "";
      raw = rowText ? `${rowText} — ${cellText}` : cellText;
    } else {
      const item =
        node.closest?.("[data-gcpro-tag]") || node.closest?.("li") || node;
      raw =
        item.tagName === "IMG"
          ? item.getAttribute("alt") || ""
          : item.textContent || "";
    }
    const text = raw.trim().replace(/\s+/g, " ");
    if (text && !texts.includes(text)) texts.push(text);
  }

  const joined = texts.join(" • ");
  return joined.length > 420 ? `${joined.slice(0, 417)}…` : joined;
}

function buildCompareReportDocx() {
  const info = compareExportInfo;
  if (!info) return null;

  const body = [];
  body.push(
    docxPara(`EN/FR comparison: ${info.current.title || info.current.url}`, {
      style: "Title",
    })
  );
  body.push(docxPara(`English: ${info.current.url}`));
  if (info.other.title && info.other.title !== info.current.title) {
    body.push(docxPara(`French title: ${info.other.title}`));
  }
  body.push(docxPara(`French: ${info.other.url}`));
  body.push(docxPara(`Generated: ${info.generatedAt.toISOString()}`));
  body.push(
    docxPara(`Differences: ${compareDifferences.length}`, { spacingAfter: 200 })
  );

  if (!compareDifferences.length) {
    body.push(docxPara("No structural differences found."));
  } else {
    const groups = [];
    for (const diff of compareDifferences) {
      const key = diff.group || "other";
      if (!groups.some(([value]) => value === key)) groups.push([key, []]);
      groups.find(([value]) => value === key)[1].push(diff);
    }
    const ordered = [
      ...DIFF_GROUPS.map(([key]) => key).filter((key) =>
        groups.some(([value]) => value === key)
      ),
      ...groups.map(([key]) => key).filter(
        (key) => !DIFF_GROUPS.some(([value]) => value === key)
      ),
    ];
    const groupLabel = (key) =>
      DIFF_GROUPS.find(([value]) => value === key)?.[1] || "Other";
    const sectionNameAt = (names, index) =>
      index == null ? null : names[index] || `section ${index + 1}`;

    body.push(docxPara("Summary", { style: "Heading1" }));
    body.push(
      docxTable(
        [
          [
            docxCell(docxPara("Type", { bold: true }), {
              width: 7000,
              shading: "D9E2F3",
            }),
            docxCell(docxPara("Count", { bold: true }), {
              width: 2360,
              shading: "D9E2F3",
            }),
          ],
          ...ordered.map((key) => [
            docxCell(docxPara(groupLabel(key)), { width: 7000 }),
            docxCell(
              docxPara(String(groups.find(([value]) => value === key)[1].length)),
              { width: 2360 }
            ),
          ]),
        ],
        [7000, 2360]
      )
    );

    for (const key of ordered) {
      const rows = groups.find(([value]) => value === key)[1];
      body.push(docxPara(`${groupLabel(key)} (${rows.length})`, { style: "Heading1" }));

      rows.forEach((diff, index) => {
        body.push(docxPara(`${index + 1}. ${diff.label}`, { style: "Heading2" }));

        const tableRows = [
          [
            docxCell(docxPara("EN", { bold: true }), { shading: "D9E2F3" }),
            docxCell(docxPara("FR", { bold: true }), { shading: "D9E2F3" }),
          ],
          [
            docxCell(
              docxPara(
                docxRun(diff.en, {
                  highlight: diff.en !== "—" ? "yellow" : null,
                  bold: true,
                }),
                { raw: true }
              )
            ),
            docxCell(
              docxPara(
                docxRun(diff.fr, {
                  highlight: diff.fr !== "—" ? "yellow" : null,
                  bold: true,
                }),
                { raw: true }
              )
            ),
          ],
        ];

        const enSection = sectionNameAt(info.currentSections, diff.currentSection);
        const frSection = sectionNameAt(info.otherSections, diff.otherSection);
        if (enSection || frSection) {
          tableRows.push([
            docxCell(docxPara(enSection || "—", { italic: true, size: 20 })),
            docxCell(docxPara(frSection || "—", { italic: true, size: 20 })),
          ]);
        }

        const enExcerpt = compareDiffExcerpt(diff, "current");
        const frExcerpt = compareDiffExcerpt(diff, "other");
        const showEnExcerpt = enExcerpt && enExcerpt !== enSection;
        const showFrExcerpt = frExcerpt && frExcerpt !== frSection;
        if (showEnExcerpt || showFrExcerpt) {
          tableRows.push([
            docxCell(
              docxPara(
                showEnExcerpt
                  ? docxRun(enExcerpt, { italic: true, color: "44515F" })
                  : docxRun("—", { italic: true }),
                { raw: true }
              ),
              { shading: "F2F2F2" }
            ),
            docxCell(
              docxPara(
                showFrExcerpt
                  ? docxRun(frExcerpt, { italic: true, color: "44515F" })
                  : docxRun("—", { italic: true }),
                { raw: true }
              ),
              { shading: "F2F2F2" }
            ),
          ]);
        }

        if (diff.detail) {
          tableRows.push([
            docxCell(docxPara(diff.detail), { span: 2, width: 14400 }),
          ]);
        }

        body.push(docxTable(tableRows, [7200, 7200]));
        body.push(docxPara("", { spacingAfter: 160 }));
      });
    }
  }

  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${body.join("")}` +
    `<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>` +
    `</w:body></w:document>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="1F3864"/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="2E5496"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>` +
    `</w:styles>`;

  const stamp = info.generatedAt.toISOString().replace(/\.\d+Z$/, "Z");
  const coreXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${xmlEscapeText(`EN/FR comparison: ${info.current.title || info.current.url}`)}</dc:title>` +
    `<dc:creator>GCPro</dc:creator>` +
    `<cp:lastModifiedBy>GCPro</cp:lastModifiedBy>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified>` +
    `</cp:coreProperties>`;

  return zipStore([
    {
      name: "[Content_Types].xml",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
        `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
        `</Types>`,
    },
    {
      name: "_rels/.rels",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
        `</Relationships>`,
    },
    {
      name: "word/_rels/document.xml.rels",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `</Relationships>`,
    },
    { name: "word/document.xml", data: documentXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "docProps/core.xml", data: coreXml },
  ]);
}

function compareExportFilename() {
  const source =
    compareExportInfo?.current.title || compareExportInfo?.current.url || "comparison";
  const slug = source
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const stamp = new Date().toISOString().slice(0, 10);
  return `gcpro-compare-${slug || "comparison"}-${stamp}.docx`;
}

function downloadCompareReport() {
  const bytes = buildCompareReportDocx();
  if (!bytes) return;

  const blob = new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = compareExportFilename();
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderDock(result) {
  const { dock } = panelParts();
  const count = result.differences.length;
  const tone = count ? "diff" : "ok";

  const bar = dockBar(
    tone,
    count ? "!" : "✓",
    count
      ? `${count} difference${count === 1 ? "" : "s"} between the two pages`
      : "No structural differences found"
  );

  const toggle = createEl("button", "gcpro-compare-dock-toggle", "Hide differences");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "true");
  toggle.addEventListener("click", () => {
    const open = dock.dataset.open !== "false";
    dock.dataset.open = String(!open);
    toggle.textContent = open ? "Show differences" : "Hide differences";
    toggle.setAttribute("aria-expanded", String(!open));
  });

  const jumpable = result.differences.some(
    (diff) => diff.currentSection != null || diff.otherSection != null
  );
  const previous = createEl("button", "gcpro-compare-dock-toggle", "← Prev diff");
  previous.type = "button";
  previous.title = "Previous difference";
  previous.disabled = !jumpable;
  previous.addEventListener("click", () => jumpToNeighboringDifference(-1));

  const next = createEl("button", "gcpro-compare-dock-toggle", "Next diff →");
  next.type = "button";
  next.title = "Next difference";
  next.disabled = !jumpable;
  next.addEventListener("click", () => jumpToNeighboringDifference(1));

  const copy = createEl("button", "gcpro-compare-dock-toggle", "Copy report");
  copy.type = "button";
  copy.title = "Copy every difference as a markdown note";
  copy.addEventListener("click", async () => {
    const copied = await writeClipboard(buildCompareReportText());
    copy.textContent = copied ? "Copied" : "Copy failed";
    setTimeout(() => {
      copy.textContent = "Copy report";
    }, 1600);
  });

  const download = createEl("button", "gcpro-compare-dock-toggle", "Download .docx");
  download.type = "button";
  download.title = "Download every difference as a Word document";
  download.addEventListener("click", downloadCompareReport);

  bar.append(previous, next, copy, download, toggle);

  const body = createEl("div", "gcpro-compare-dock-body");
  const groups = [];
  const shown = new Set();

  for (const [key, label, description] of DIFF_GROUPS) {
    const rows = result.differences.filter((diff) => diff.group === key);
    shown.add(key);
    groups.push({ key, label, description, rows });
  }

  // A difference added without a group still has to appear somewhere.
  const rest = result.differences.filter((diff) => !shown.has(diff.group));
  if (rest.length) {
    groups.push({
      key: "other",
      label: "Other",
      description: "Differences that do not fit another tab.",
      rows: rest,
    });
  }

  // Default view: every difference in page (reading) order, matching the
  // Prev/Next diff walk, so a reviewer scans the page top to bottom in one
  // pass instead of reassembling findings tab by tab.
  const ordered = result.differences
    .map((diff, index) => ({ diff, index }))
    .sort(
      (x, y) =>
        (x.diff.alignPosition ?? Number.MAX_SAFE_INTEGER) -
          (y.diff.alignPosition ?? Number.MAX_SAFE_INTEGER) ||
        (DIFF_GROUP_RANK.get(x.diff.group) ?? 99) -
          (DIFF_GROUP_RANK.get(y.diff.group) ?? 99) ||
        x.index - y.index
    )
    .map((entry) => entry.diff);
  groups.unshift({
    key: "all",
    label: "All issues",
    description: "Every difference, in page order.",
    rows: ordered,
  });

  body.append(renderDiffTabs(groups));

  dock.dataset.tone = tone;
  dock.dataset.open = "true";
  dock.replaceChildren(bar, body);
}

/** Open collapsed details around a mark, so the difference can be seen. */
function revealMark(node) {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === "DETAILS") parent.open = true;
  }
}

/**
 * Which issue group owns a block when more than one points at it. The more
 * specific structural finding wins, so the Totals link fallback cannot repaint
 * an entry that a Lists row already explains.
 */
const DIFF_GROUP_RANK = new Map(
  [
    "dates",
    "headings",
    "blocks",
    "lists",
    "references",
    "format",
    "tables",
    "links",
    "totals",
  ].map((key, index) => [key, index])
);

function applyDifferenceMarks(differences) {
  const owned = new Map();

  for (const diff of differences) {
    const group = diff.group || "issue";
    const rank = DIFF_GROUP_RANK.has(group) ? DIFF_GROUP_RANK.get(group) : 99;

    for (const node of [
      ...(diff.currentMarks || []),
      ...(diff.otherMarks || []),
      ...(diff.restatedCurrent || []),
      ...(diff.restatedOther || []),
    ]) {
      if (!node?.isConnected) continue;
      revealMark(node);
      const known = owned.get(node);
      if (known != null && known <= rank) continue;
      owned.set(node, rank);
      node.dataset.gcproDiff = group;
    }
  }
}

/** Groups whose one-sided entries get a filler note on the page that lacks them. */
const MISSING_PLACEHOLDER_GROUPS = new Set([
  "lists",
  "blocks",
  "headings",
  "references",
]);

/**
 * A difference is one-sided when it marks blocks on one page but none on the
 * other. The page without marks is the one that needs the filler note.
 */
function oneSidedDifference(diff) {
  const current = diff.currentMarks || [];
  const other = diff.otherMarks || [];
  if ((current.length > 0) === (other.length > 0)) return null;

  const presentSide = current.length ? "current" : "other";
  return {
    presentSide,
    missingSide: presentSide === "current" ? "other" : "current",
    marks: current.length ? current : other,
    presentSection:
      presentSide === "current" ? diff.currentSection : diff.otherSection,
    missingSection:
      presentSide === "current" ? diff.otherSection : diff.currentSection,
  };
}

/** The section on the other page that lines up with this one. */
function counterpartSection(section, presentSide, alignment) {
  if (section == null) return null;

  const missingSide = presentSide === "current" ? "other" : "current";
  const pairs = alignment || [];

  const exact = pairs.find((pair) => pair[presentSide] === section);
  if (exact && exact[missingSide] != null) return exact[missingSide];

  // The section itself may be missing; use the nearest aligned section so the
  // filler still sits in the right part of the page.
  let nearest = null;
  for (const pair of pairs) {
    if (pair[missingSide] == null) continue;
    const distance = Math.abs((pair[presentSide] ?? 0) - section);
    if (!nearest || distance < nearest.distance) {
      nearest = { distance, section: pair[missingSide] };
    }
  }
  return nearest ? nearest.section : null;
}

/** Lists inside one section, in document order. */
function sectionLists(profile, index) {
  const section = profile?.outline?.[index];
  if (!section) return [];

  const lists = [];
  for (const node of section.blocks) {
    if (node.tagName !== "LI") continue;
    const list = node.parentElement;
    if (!list || (list.tagName !== "UL" && list.tagName !== "OL")) continue;
    if (!lists.includes(list)) lists.push(list);
  }
  return lists;
}

function sectionPlaceholderAnchor(content, section) {
  if (section != null) {
    const heading = content.querySelector(
      `[data-gcpro-kind="heading"][data-gcpro-sec="${section}"]`
    );
    if (heading) return heading;
    const node = content.querySelector(`[data-gcpro-sec="${section}"]`);
    if (node) return node;
  }
  return content.firstElementChild;
}

/**
 * The nearest block before the missing one, so a filler note lands at the gap
 * rather than at the top of a long section. Falls back to the section heading.
 */
function blockPlaceholderAnchor(content, section, mark) {
  const fallback = sectionPlaceholderAnchor(content, section);
  const number = anchorNumber(blockAnchorKey(mark));
  if (!number || section == null) return fallback;

  let best = null;
  for (const node of content.querySelectorAll(
    `[data-gcpro-sec="${section}"][data-gcpro-tag]`
  )) {
    const nodeNumber = anchorNumber(blockAnchorKey(node));
    if (!nodeNumber || nodeNumber.prefix !== number.prefix) continue;
    if (nodeNumber.value >= number.value) continue;
    if (!best || nodeNumber.value > best.value) {
      best = { value: nodeNumber.value, node };
    }
  }
  return best ? best.node : fallback;
}

function missingEntryText(profile, nodes) {
  const source = langName(profile.lang);
  const names = [];

  for (const node of nodes) {
    const item = node.closest?.("li") || node;
    const raw = blockOwnText(item) || (item.textContent || "").trim();
    if (!raw) continue;

    const name = stripReferenceCodes(raw) || raw;
    const short = name.length > 90 ? `${name.slice(0, 87)}…` : name;
    const anchor = blockAnchorKey(item);
    names.push(anchor ? `“${short}” (${anchor})` : `“${short}”`);
  }

  if (!names.length) return "";
  const shown = names.slice(0, 2);
  if (names.length > 2) shown.push(`and ${names.length - 2} more`);
  return `Only on the ${source} page: ${shown.join(", ")}.`;
}

function missingPlaceholder(diff, profile, nodes, listItem) {
  const text = missingEntryText(profile, nodes);
  if (!text) return null;

  const placeholder = createEl(
    listItem ? "li" : "div",
    "gcpro-compare-missing"
  );
  placeholder.textContent = text;
  placeholder.dataset.gcproMissing = "true";
  placeholder.dataset.gcproDiff = diff.group || "other";
  placeholder.setAttribute("role", "note");
  placeholder.setAttribute("aria-label", `Missing from this page. ${text}`);
  return placeholder;
}

/**
 * Fill the page that lacks a one-sided entry with a note where the entry would
 * sit. List entries go inside the matching list at the gap their anchor numbers
 * point to; everything else goes after the aligned section heading. The note is
 * also added to the difference's marks, so clicking the row scrolls both pages
 * to the same place.
 */
function renderMissingPlaceholders(current, other, result, panes) {
  // Called with pane objects in the report, but accept plain profiles too.
  const profiles = {
    current: current.profile || current,
    other: other.profile || other,
  };
  const contents = {
    current: panes.querySelector(
      '.gcpro-compare-pane[data-side="current"] .gcpro-compare-content'
    ),
    other: panes.querySelector(
      '.gcpro-compare-pane[data-side="other"] .gcpro-compare-content'
    ),
  };
  if (!contents.current || !contents.other) return;

  const seen = new Set();

  for (const diff of result.differences) {
    if (!MISSING_PLACEHOLDER_GROUPS.has(diff.group)) continue;

    const side = oneSidedDifference(diff);
    if (!side) continue;

    const presentProfile = profiles[side.presentSide];
    const missingProfile = profiles[side.missingSide];
    const missingContent = contents[side.missingSide];
    if (!presentProfile || !missingProfile || !missingContent) continue;

    const presentSection =
      side.presentSection ??
      Number(
        side.marks[0]?.closest?.("[data-gcpro-sec]")?.dataset.gcproSec ?? 0
      );
    const missingSection =
      side.missingSection ??
      counterpartSection(presentSection, side.presentSide, result.alignment);

    const marksKey =
      side.missingSide === "current" ? "currentMarks" : "otherMarks";

    const listMarks = [];
    const blockMarks = [];

    for (const mark of side.marks) {
      const item = diff.kind === "list" ? mark.closest?.("li") : null;
      if (item) listMarks.push(item);
      else blockMarks.push(mark);
    }

    if (listMarks.length) {
      const presentLists = sectionLists(presentProfile, presentSection);
      const missingLists = sectionLists(missingProfile, missingSection);

      for (const item of listMarks) {
        const list = item.parentElement;
        const index = list ? presentLists.indexOf(list) : -1;
        const target = index >= 0 ? missingLists[index] : null;

        if (!target) {
          blockMarks.push(item);
          continue;
        }

        const anchor = blockAnchorKey(item);
        const number = anchorNumber(anchor);
        const key = `${side.missingSide}:list:${anchor}:${blockOwnText(item)}`;
        if (seen.has(key)) continue;

        const placeholder = missingPlaceholder(
          diff,
          presentProfile,
          [item],
          true
        );
        if (!placeholder) continue;

        // Put the note between the two neighbouring entries, using the same
        // trailing number the list uses for its anchors.
        let after = null;
        if (number) {
          for (const sibling of childListItems(target)) {
            const siblingNumber = anchorNumber(blockAnchorKey(sibling));
            if (!siblingNumber || siblingNumber.prefix !== number.prefix) {
              continue;
            }
            if (siblingNumber.value < number.value) after = sibling;
            else break;
          }
        }

        if (after) after.after(placeholder);
        else if (number) target.prepend(placeholder);
        else target.append(placeholder);

        seen.add(key);
        diff[marksKey]?.push(placeholder);
      }
    }

    if (!blockMarks.length) continue;

    const key = `${side.missingSide}:block:${missingSection}:${blockMarks
      .map((node) => blockOwnText(node))
      .join("|")}`;
    if (seen.has(key)) continue;

    const placeholder = missingPlaceholder(
      diff,
      presentProfile,
      blockMarks,
      false
    );
    if (!placeholder) continue;

    const anchor = blockPlaceholderAnchor(
      missingContent,
      missingSection,
      blockMarks[0]
    );
    if (anchor) anchor.after(placeholder);
    else missingContent.prepend(placeholder);

    seen.add(key);
    diff[marksKey]?.push(placeholder);
  }
}

function flashNodes(nodes) {
  for (const node of nodes) {
    node.classList.remove("gcpro-compare-flash");
    // Restart the animation when the same block is shown again.
    void node.offsetWidth;
    node.classList.add("gcpro-compare-flash");

    const timer = setTimeout(() => {
      node.classList.remove("gcpro-compare-flash");
      compareFlashTimers.delete(timer);
    }, 1600);
    compareFlashTimers.add(timer);
  }
}

/**
 * Flash text ranges with the Custom Highlight API, so only the equivalent
 * sentence is washed inside a paragraph. Returns false when the browser cannot
 * paint ranges, letting the caller fall back to the whole block.
 */
function flashRanges(ranges) {
  const list = ranges.filter(Boolean);
  if (
    !list.length ||
    typeof CSS === "undefined" ||
    !CSS.highlights ||
    typeof Highlight === "undefined"
  ) {
    return false;
  }

  try {
    if (compareRangeFlashTimer) clearTimeout(compareRangeFlashTimer);
    const highlight = new Highlight(...list);
    CSS.highlights.set(COMPARE_RANGE_FLASH, highlight);
    compareRangeFlashTimer = setTimeout(() => {
      if (CSS.highlights.get(COMPARE_RANGE_FLASH) === highlight) {
        CSS.highlights.delete(COMPARE_RANGE_FLASH);
      }
      compareRangeFlashTimer = null;
    }, 1600);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where each heading sits inside a pane's scroll content, used to keep the
 * same place in both copies while scrolling.
 */
function scrollAnchorList(scroller) {
  const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
  const anchors = [];
  const seen = new Set();

  for (const node of scroller.querySelectorAll(
    '[data-gcpro-kind="heading"][data-gcpro-sec]'
  )) {
    const section = Number(node.dataset.gcproSec);
    if (!Number.isFinite(section) || seen.has(section)) continue;
    seen.add(section);
    anchors.push({ section, offset: node.getBoundingClientRect().top - base });
  }

  return anchors;
}

/**
 * Map a scroll position to the matching section on the other page. Each
 * stretch follows its own counterpart section to that section's end on the
 * other page and only jumps when the next heading is reached. This is the
 * opt-in counterpart sync mode; the default position mode below never skips
 * to a counterpart, so a reordered section stays visibly different.
 */
function mappedScrollTopByCounterpart(from, to) {
  const fromMax = Math.max(0, from.scrollHeight - from.clientHeight);
  const toMax = Math.max(0, to.scrollHeight - to.clientHeight);
  const position = Math.min(Math.max(from.scrollTop, 0), fromMax);

  const targetAnchors = scrollAnchorList(to)
    .map((anchor) => ({ section: anchor.section, offset: Math.min(anchor.offset, toMax) }))
    .sort((a, b) => a.offset - b.offset);
  const toBySection = new Map(
    targetAnchors.map((anchor) => [anchor.section, anchor.offset])
  );

  const fromSide =
    from.closest(".gcpro-compare-pane")?.dataset.side === "other" ? "other" : "current";
  const toSide = fromSide === "current" ? "other" : "current";
  const partner = new Map();
  if (compareAlignment) {
    for (const pair of compareAlignment) {
      if (pair[fromSide] != null && pair[toSide] != null) {
        partner.set(pair[fromSide], pair[toSide]);
      }
    }
  }

  const points = [{ from: 0, to: 0 }];

  for (const anchor of scrollAnchorList(from)) {
    const targetSection = partner.size ? partner.get(anchor.section) : anchor.section;
    if (targetSection == null) continue;
    const target = toBySection.get(targetSection);
    if (target == null) continue;
    if (anchor.offset <= points[points.length - 1].from) continue;
    points.push({ from: anchor.offset, to: target });
  }

  if (points[points.length - 1].from < fromMax) {
    points.push({ from: fromMax, to: toMax });
  } else {
    points[points.length - 1].to = toMax;
  }

  let index = 0;
  while (index < points.length - 2 && points[index + 1].from <= position) {
    index += 1;
  }

  const before = points[index];
  const after = points[index + 1] || before;
  const span = after.from - before.from;
  const progress = span > 0 ? (position - before.from) / span : 0;

  const tail = index === points.length - 2 && after.from === fromMax;
  let endTo = toMax;
  if (!tail) {
    const next = targetAnchors.find((anchor) => anchor.offset > before.to);
    if (next) endTo = next.offset;
  }

  const mapped = before.to + progress * (endTo - before.to);

  return Math.max(0, Math.min(toMax, Math.round(mapped)));
}

/**
 * Map a scroll position in one pane to the same place in the other.
 * Headings paired by the alignment line up by their rank in each page's own
 * order, and the position between two of them is carried across in proportion,
 * so the mapping grows steadily from the top of both pages to the bottom.
 * Sections that exist on only one side are left out of the ranks, so an
 * inserted section stretches the stretch around it instead of shifting every
 * later heading.
 *
 * The panes follow document order, not section identity: when the two pages
 * keep their sections in a different order, scrolling one pane does not skip
 * to the counterpart section on the other page. The copies sit at the same
 * place in their own pages and show different sections there, which is the
 * difference the dock's section-order rows report. Clicking such a row still
 * jumps each pane to its own copy of the heading.
 */
function mappedScrollTop(from, to) {
  if (compareSyncMode === "counterpart") {
    return mappedScrollTopByCounterpart(from, to);
  }

  const fromMax = Math.max(0, from.scrollHeight - from.clientHeight);
  const toMax = Math.max(0, to.scrollHeight - to.clientHeight);
  const position = Math.min(Math.max(from.scrollTop, 0), fromMax);

  let fromAnchors = scrollAnchorList(from);
  let toAnchors = scrollAnchorList(to);

  // Keep only headings the alignment paired, on both sides, so a section
  // present on one page only does not shift the ranks of the headings after
  // it. The pairs are then matched by rank in each page's own order rather
  // than by identity, keeping the mapping in document order.
  if (compareAlignment?.length) {
    const fromSide =
      from.closest(".gcpro-compare-pane")?.dataset.side === "other" ? "other" : "current";
    const toSide = fromSide === "current" ? "other" : "current";
    const pairedFrom = new Set();
    const pairedTo = new Set();

    for (const pair of compareAlignment) {
      if (pair[fromSide] == null || pair[toSide] == null) continue;
      pairedFrom.add(pair[fromSide]);
      pairedTo.add(pair[toSide]);
    }

    const keptFrom = fromAnchors.filter((anchor) => pairedFrom.has(anchor.section));
    const keptTo = toAnchors.filter((anchor) => pairedTo.has(anchor.section));
    if (keptFrom.length && keptTo.length) {
      fromAnchors = keptFrom;
      toAnchors = keptTo;
    }
  }

  // One point per rank: the i-th paired heading here lines up with the i-th
  // paired heading there, in each page's own order. Both axes grow, so a
  // position between two points always maps between their counterparts and
  // the other pane never jumps.
  const points = [{ from: 0, to: 0 }];
  const pairs = Math.min(fromAnchors.length, toAnchors.length);

  for (let i = 0; i < pairs; i += 1) {
    const point = {
      from: Math.min(Math.max(fromAnchors[i].offset, 0), fromMax),
      to: Math.min(Math.max(toAnchors[i].offset, 0), toMax),
    };
    if (
      point.from <= points[points.length - 1].from ||
      point.to < points[points.length - 1].to
    ) {
      continue;
    }
    points.push(point);
  }

  if (points[points.length - 1].from < fromMax) {
    points.push({ from: fromMax, to: toMax });
  } else {
    points[points.length - 1].to = toMax;
  }

  let index = 0;
  while (index < points.length - 2 && points[index + 1].from <= position) {
    index += 1;
  }

  const before = points[index];
  const after = points[index + 1] || before;
  const span = after.from - before.from;
  const progress = span > 0 ? (position - before.from) / span : 0;

  const mapped = before.to + progress * (after.to - before.to);

  return Math.max(0, Math.min(toMax, Math.round(mapped)));
}

/**
 * Headings in a pane with their level, text and place in the scroll content,
 * in document order.
 */
function paneHeadingList(scroller) {
  const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
  const headings = [];
  const seen = new Set();

  for (const node of scroller.querySelectorAll(
    '[data-gcpro-kind="heading"][data-gcpro-sec]'
  )) {
    const section = Number(node.dataset.gcproSec);
    if (!Number.isFinite(section) || seen.has(section)) continue;
    seen.add(section);

    const level = Number(String(node.dataset.gcproTag || "").slice(1)) || 6;
    headings.push({
      section,
      level,
      text: (node.textContent || "").trim().replace(/\s+/g, " "),
      offset: node.getBoundingClientRect().top - base,
      // Distance below the pane's top edge, in the same units for every pane
      // whatever scale the copied page is drawn at.
      viewportTop:
        node.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
    });
  }

  return headings;
}

/**
 * The heading at the top of a pane, with the top-level section it belongs to
 * (itself or its nearest H1/H2 ancestor). Two panes are showing the same part
 * of the page when their top-level sections are counterparts, even if one is
 * a little further into a subsection than the other.
 */
function paneTopSection(scroller, headings = paneHeadingList(scroller)) {
  let top = null;
  const stack = [];

  for (const heading of headings) {
    while (stack.length && stack[stack.length - 1].level >= heading.level) {
      stack.pop();
    }

    // The heading at the top is the last one at or just below the pane's top
    // edge: a jump lands a little above its heading, and a heading that has
    // just entered the pane reads as the section now being viewed.
    if (heading.viewportTop <= 120) {
      const root =
        [...stack].reverse().find((ancestor) => ancestor.level <= 2) ||
        (heading.level <= 2 ? heading : null);
      top = { ...heading, rootSection: root ? root.section : heading.section };
    }

    stack.push(heading);
  }

  return top;
}

function comparePartnerMaps() {
  const byCurrent = new Map();
  const byOther = new Map();

  if (compareAlignment) {
    for (const pair of compareAlignment) {
      if (pair.current == null || pair.other == null) continue;
      byCurrent.set(pair.current, pair.other);
      byOther.set(pair.other, pair.current);
    }
  }

  return { byCurrent, byOther };
}

/**
 * Refresh each pane header's "now viewing" line and the ruler's viewport
 * windows. When the sections at the top of the two panes are not counterparts
 * at the top level, both headers carry a "Different section" chip: the panes
 * are showing different parts of their pages, which the dock reports as an
 * order difference instead of the sync covering it up.
 */
function refreshComparePanes() {
  if (!comparePanel) return;

  const scrollers = [
    ...comparePanel.querySelectorAll(".gcpro-compare-scroll"),
  ];
  if (scrollers.length !== 2) return;

  const tops = scrollers.map((scroller) => paneTopSection(scroller));
  const { byCurrent, byOther } = comparePartnerMaps();
  let diverged = false;

  if (tops[0] && tops[1]) {
    const sideOf = (scroller) =>
      scroller.closest(".gcpro-compare-pane")?.dataset.side === "other"
        ? "other"
        : "current";
    const partnerOfFirst =
      sideOf(scrollers[0]) === "other" ? byOther : byCurrent;
    const expected = partnerOfFirst.get(tops[0].rootSection);
    diverged = expected != null && expected !== tops[1].rootSection;
  }

  scrollers.forEach((scroller, index) => {
    const pane = scroller.closest(".gcpro-compare-pane");
    const text = pane?.querySelector(".gcpro-compare-pane-now-text");
    const chip = pane?.querySelector(".gcpro-compare-pane-diverged");
    if (text) {
      const label = tops[index] ? `Now: ${tops[index].text}` : "Top of page";
      if (text.textContent !== label) text.textContent = label;
      text.title = tops[index]?.text || "";
    }
    if (chip) chip.hidden = !diverged;
    if (pane) pane.dataset.diverged = String(diverged);
  });

  refreshCompareRuler(scrollers);
}

/**
 * Place the ruler's viewport windows and difference markers for the panes'
 * current scroll positions. The ruler stands vertically between the panes, or
 * horizontally between them when they stack, and the same fractions are used
 * either way.
 */
function refreshCompareRuler(scrollers) {
  const ruler = comparePanel?.querySelector(".gcpro-compare-ruler");
  if (!ruler || !scrollers?.length) return;

  const horizontal = ruler.clientHeight > 0 && ruler.clientWidth > ruler.clientHeight;
  const bySide = new Map(
    scrollers.map((scroller) => [
      scroller.closest(".gcpro-compare-pane")?.dataset.side || "current",
      scroller,
    ])
  );

  for (const track of ruler.querySelectorAll(".gcpro-compare-ruler-track")) {
    const scroller = bySide.get(track.dataset.side);
    if (!scroller) continue;

    const total = Math.max(1, scroller.scrollHeight);
    const windowEl = track.querySelector(".gcpro-compare-ruler-window");
    if (windowEl) {
      const start = `${(scroller.scrollTop / total) * 100}%`;
      const size = `${(scroller.clientHeight / total) * 100}%`;
      if (horizontal) {
        windowEl.style.left = start;
        windowEl.style.width = size;
        windowEl.style.top = "0";
        windowEl.style.height = "100%";
      } else {
        windowEl.style.top = start;
        windowEl.style.height = size;
        windowEl.style.left = "0";
        windowEl.style.width = "100%";
      }
    }

    for (const marker of track.querySelectorAll(".gcpro-compare-ruler-marker")) {
      const at = `${Number(marker.dataset.fraction || 0) * 100}%`;
      if (horizontal) {
        marker.style.left = at;
        marker.style.top = "50%";
      } else {
        marker.style.top = at;
        marker.style.left = "50%";
      }
    }
  }
}

/**
 * The nodes a difference actually marks in one pane: its marks plus the
 * blocks its row would jump to, limited to nodes in that pane's copy.
 */
function diffMarkNodes(diff, side, scroller) {
  if (!scroller) return [];

  const marks = (side === "current" ? diff.currentMarks : diff.otherMarks) || [];
  const jumps = (side === "current" ? diff.jumpCurrent : diff.jumpOther) || [];
  return [
    ...marks,
    ...jumps.map((entry) => (entry && entry.node ? entry.node : entry)),
  ].filter((node) => node && scroller.contains(node));
}

/** A node's place in its pane as a fraction of the pane's scrollable height. */
function nodeFraction(node, scroller) {
  const offset =
    node.getBoundingClientRect().top -
    (scroller.getBoundingClientRect().top - scroller.scrollTop);
  const fraction = offset / Math.max(1, scroller.scrollHeight);
  return Math.max(0, Math.min(1, fraction));
}

/**
 * Where a difference sits in one pane, as a fraction of the pane's full
 * scrollable height: its first marked block, else the block a row would jump
 * to, else its section heading.
 */
function diffFraction(diff, side, scroller) {
  if (!scroller) return null;

  const section = side === "current" ? diff.currentSection : diff.otherSection;
  let node = diffMarkNodes(diff, side, scroller)[0] || null;
  if (!node && section != null) {
    node =
      scroller.querySelector(
        `[data-gcpro-kind="heading"][data-gcpro-sec="${section}"]`
      ) || scroller.querySelector(`[data-gcpro-sec="${section}"]`);
  }
  if (!node) return null;

  return nodeFraction(node, scroller);
}

/**
 * Where a difference's markup sits in one pane: the earliest marked block.
 * Null when the difference marks nothing on this side, so the ruler draws
 * no dot there — a dot with no markup at its spot reads as a broken map.
 * (Prev/Next navigation still falls back to the section heading.)
 */
function diffMarksFraction(diff, side, scroller) {
  const nodes = diffMarkNodes(diff, side, scroller);
  if (!nodes.length) return null;

  let earliest = Infinity;
  for (const node of nodes) {
    const fraction = nodeFraction(node, scroller);
    if (fraction < earliest) earliest = fraction;
  }
  return earliest;
}

/** The ruler between the panes: one track per copy, windows and markers. */
function renderCompareRuler() {
  const ruler = createEl("div", "gcpro-compare-ruler");
  ruler.setAttribute("aria-label", "Difference map");

  for (const side of ["current", "other"]) {
    const track = createEl("div", "gcpro-compare-ruler-track");
    track.dataset.side = side;
    track.append(createEl("div", "gcpro-compare-ruler-window"));
    ruler.append(track);
  }

  return ruler;
}

/**
 * Put a clickable marker on each ruler track for every difference, and build
 * the reading-order list prev/next steps through. A marker is drawn only on
 * a side that actually marks the difference; the nav list keeps the section
 * heading fallback so unmarked sides can still be reached in order. Runs
 * after the panes are in the document, when their offsets can be measured.
 */
function placeCompareRulerMarkers() {
  if (!comparePanel) return;

  const ruler = comparePanel.querySelector(".gcpro-compare-ruler");
  const scrollers = [
    ...comparePanel.querySelectorAll(".gcpro-compare-scroll"),
  ];
  if (!ruler || scrollers.length !== 2) return;

  const bySide = new Map(
    scrollers.map((scroller) => [
      scroller.closest(".gcpro-compare-pane")?.dataset.side || "current",
      scroller,
    ])
  );
  const tracks = new Map(
    [...ruler.querySelectorAll(".gcpro-compare-ruler-track")].map((track) => [
      track.dataset.side,
      track,
    ])
  );

  for (const marker of ruler.querySelectorAll(".gcpro-compare-ruler-marker")) {
    marker.remove();
  }

  const nav = [];

  for (const diff of compareDifferences) {
    const fractions = {};
    for (const side of ["current", "other"]) {
      const fraction = diffFraction(diff, side, bySide.get(side));
      fractions[side] = fraction;

      const markerFraction = diffMarksFraction(diff, side, bySide.get(side));
      if (markerFraction == null) continue;

      const marker = createEl("button", "gcpro-compare-ruler-marker");
      marker.type = "button";
      marker.dataset.group = diff.group || "other";
      marker.dataset.fraction = String(markerFraction);
      const label = `${diff.label}: EN ${diff.en}, FR ${diff.fr}`;
      marker.title = label;
      marker.setAttribute("aria-label", `Show difference: ${label}`);
      marker.addEventListener("click", () => {
        noteCompareDiffJump(diff);
        jumpToDifference(diff);
      });
      tracks.get(side)?.append(marker);
    }

    if (fractions.current != null || fractions.other != null) {
      nav.push({ diff, ...fractions });
    }
  }

  nav.sort(
    (a, b) =>
      (a.current ?? a.other ?? 0) - (b.current ?? b.other ?? 0) ||
      compareDifferences.indexOf(a.diff) - compareDifferences.indexOf(b.diff)
  );
  compareDiffNav = nav;
  compareDiffNavIndex = -1;

  refreshComparePanes();

  renderDiffAnnotations();

  // Open on the first difference already spotlighted, so the explanation
  // banner and labels are visible without hunting for a ruler dot first.
  if (!spotAutoShown && compareDiffNav.length) {
    spotAutoShown = true;
    const first = compareDiffNav[0].diff;
    noteCompareDiffJump(first);
    requestAnimationFrame(() => enterSpotlight(first));
  }
}

function noteCompareDiffJump(diff) {
  const index = compareDiffNav.findIndex((entry) => entry.diff === diff);
  if (index >= 0) compareDiffNavIndex = index;
}

/** Step to the next or previous difference in reading order, wrapping round. */
function jumpToNeighboringDifference(direction) {
  if (!compareDiffNav.length) return;

  const count = compareDiffNav.length;
  const next =
    direction > 0
      ? (compareDiffNavIndex + 1) % count
      : (compareDiffNavIndex - 1 + count) % count;
  compareDiffNavIndex = next;
  jumpToDifference(compareDiffNav[next].diff);
}

/**
 * Hovering or selecting text in one copy boxes the block under the pointer
 * (as the French pane's translator already does) and boxes its equivalent in
 * the other copy with the same outline. The pairing is the comparison's own
 * block alignment, so the box lands on the paragraph, list item, heading or
 * table that holds the equivalent wording — whole-block, since wording itself
 * is translated. When the pointer or selection moves to a new block, the
 * other pane scrolls its box into view once things settle, without the scroll
 * sync pulling the source pane along.
 */
function clearSelectionHighlight() {
  if (!compareSelectionHighlight) return;
  compareSelectionHighlight.classList.remove("gcpro-compare-counterpart");
  compareSelectionHighlight = null;
}

function clearHoverBlock() {
  if (!compareHoverBlock) return;
  compareHoverBlock.classList.remove("gcpro-compare-block-active");
  compareHoverBlock = null;
}

function stopSelectionHighlight() {
  if (compareSelectionCleanup) compareSelectionCleanup();
  compareSelectionCleanup = null;
  clearSelectionHighlight();
  clearHoverBlock();
}

function wireSelectionHighlight(panel) {
  stopSelectionHighlight();

  let scrollTimer = 0;
  let hoverSource = null;

  const scrollCounterpartIntoView = (counterpart, sourcePane) => {
    const sourceScroller = sourcePane?.querySelector(".gcpro-compare-scroll");
    const sourceTop = sourceScroller?.scrollTop;
    const documentTop = window.scrollY;

    compareCounterpartScrollLockUntil = Date.now() + 350;
    counterpart.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });

    if (window.scrollY !== documentTop) {
      window.scrollTo({ top: documentTop, behavior: "auto" });
    }
    if (sourceScroller && sourceTop != null && sourceScroller.scrollTop !== sourceTop) {
      sourceScroller.scrollTop = sourceTop;
    }
    refreshComparePanes();
  };

  const showCounterpart = (counterpart, sourcePane, sourceBlock = null) => {
    if (!counterpart || counterpart === compareSelectionHighlight) return;

    clearSelectionHighlight();
    clearHoverBlock();
    counterpart.classList.add("gcpro-compare-counterpart");
    compareSelectionHighlight = counterpart;
    if (sourceBlock) {
      sourceBlock.classList.add("gcpro-compare-block-active");
      compareHoverBlock = sourceBlock;
    }

    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      if (compareSelectionHighlight === counterpart) {
        scrollCounterpartIntoView(counterpart, sourcePane);
      }
    }, 250);
  };

  const counterpartFor = (startElement) => {
    const pane = startElement?.closest?.(".gcpro-compare-pane");
    if (!pane || !panel.contains(pane)) return null;

    const source = startElement?.closest?.("[data-gcpro-tag]");
    const counterpart = source ? compareBlockPairs.get(source) : null;
    if (!counterpart || !counterpart.isConnected || !panel.contains(counterpart)) {
      return null;
    }
    return { counterpart, pane, source };
  };

  const selectionCounterpart = () => {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;

    const start = selection.getRangeAt(0).startContainer;
    const startElement =
      start.nodeType === Node.TEXT_NODE ? start.parentElement : start;
    return counterpartFor(startElement);
  };

  const onSelectionChange = () => {
    // While the pointer rests on a block, the hover box wins over an older
    // selection elsewhere; leaving the panes falls back to that selection.
    if (hoverSource) return;

    const found = selectionCounterpart();
    if (!found) {
      clearSelectionHighlight();
      clearHoverBlock();
      return;
    }
    showCounterpart(found.counterpart, found.pane, found.source);
  };

  const onPointerOver = (event) => {
    const target =
      event.target instanceof Element ? event.target : event.target?.parentElement;
    const pane = target?.closest?.(".gcpro-compare-pane");
    if (!pane || !panel.contains(pane)) return;

    const found = counterpartFor(target);
    if (!found) {
      const source = target.closest("[data-gcpro-tag]");
      if (source !== hoverSource) {
        hoverSource = source;
        clearTimeout(scrollTimer);
        clearSelectionHighlight();
        clearHoverBlock();
      }
      return;
    }

    const source = target.closest("[data-gcpro-tag]");
    if (source === hoverSource) return;
    hoverSource = source;
    showCounterpart(found.counterpart, found.pane, found.source);
  };

  const onPointerLeave = () => {
    hoverSource = null;
    const found = selectionCounterpart();
    if (found) {
      showCounterpart(found.counterpart, found.pane, found.source);
    } else {
      clearTimeout(scrollTimer);
      clearSelectionHighlight();
      clearHoverBlock();
    }
  };

  document.addEventListener("selectionchange", onSelectionChange);
  panel.addEventListener("pointerover", onPointerOver);
  panel.addEventListener("pointerleave", onPointerLeave);
  compareSelectionCleanup = () => {
    document.removeEventListener("selectionchange", onSelectionChange);
    panel.removeEventListener("pointerover", onPointerOver);
    panel.removeEventListener("pointerleave", onPointerLeave);
    clearTimeout(scrollTimer);
  };
}

function stopPaneSync() {
  if (comparePaneSyncCleanup) comparePaneSyncCleanup();
  comparePaneSyncCleanup = null;
  compareJumpTargets.clear();
}

/**
 * Keep the two copies at the same place, in whichever sync mode is chosen:
 * by position in their own pages (the default), by counterpart section, or
 * not at all. The pane headers and ruler are refreshed on every scroll so a
 * divergence between the copies is shown rather than smoothed over.
 */
function wirePaneSync(panel) {
  stopPaneSync();

  const scrollers = [...panel.querySelectorAll(".gcpro-compare-scroll")];
  if (scrollers.length !== 2) return;

  // The position we last set on the other pane, so its own scroll event does
  // not bounce back and move the pane the user is actually scrolling.
  let echo = null;

  const onScroll = (event) => {
    const scroller = event.currentTarget;

    // The headers and ruler follow both panes, including a pane moved by the
    // other one's sync or by a jump, whose own event arrives next.
    refreshComparePanes();

    // A selection just scrolled its counterpart into view; do not let that
    // move sync the pane the reader selected text in.
    if (Date.now() < compareCounterpartScrollLockUntil) return;

    if (compareSyncMode === "off") return;

    // Our own jump: leave both panes where they were put.
    const expected = compareJumpTargets.get(scroller);
    if (expected != null) {
      if (Math.abs(scroller.scrollTop - expected) <= 2) return;
      compareJumpTargets.delete(scroller);
    }

    if (echo) {
      if (echo.scroller === scroller && Math.abs(scroller.scrollTop - echo.top) <= 2) {
        echo = null;
        return;
      }
      echo = null;
    }

    const other = scrollers[0] === scroller ? scrollers[1] : scrollers[0];
    const top = mappedScrollTop(scroller, other);
    if (Math.abs(other.scrollTop - top) <= 1) return;

    echo = { scroller: other, top };
    other.scrollTop = top;
    refreshComparePanes();
  };

  for (const scroller of scrollers) {
    scroller.addEventListener("scroll", onScroll, { passive: true });
  }
  window.addEventListener("resize", refreshComparePanes, { passive: true });

  comparePaneSyncCleanup = () => {
    for (const scroller of scrollers) {
      scroller.removeEventListener("scroll", onScroll);
    }
    window.removeEventListener("resize", refreshComparePanes);
    echo = null;
  };

  refreshComparePanes();
}

function stopPaneTags() {
  if (compareTagCleanup) compareTagCleanup();
  compareTagCleanup = null;
}

/**
 * Name each block's HTML element in the margin beside it, so the two copies
 * can be compared by structure at a glance. Blocks in a side panel are
 * labelled beside that panel; the rest sit in the page's left gutter.
 * Positions are measured from the page copy and refreshed when images load or
 * the pane changes size.
 */
function wirePaneTags(panel) {
  stopPaneTags();

  const pages = [...panel.querySelectorAll(".gcpro-compare-page")];
  if (!pages.length) return;

  const cleanups = [];

  for (const page of pages) {
    const items = [...page.querySelectorAll("[data-gcpro-tag]")].map((node) => {
      const kind = node.dataset.gcproKind || "";
      const label = createEl("span", "gcpro-compare-tag", node.dataset.gcproTag);
      label.dataset.kind = kind;
      // Paragraph, list and line break labels wait for a hover; the rest form
      // the outline.
      if (kind === "p" || kind === "li" || kind === "br") {
        label.classList.add("gcpro-compare-tag-hover");
      }
      label.setAttribute("aria-hidden", "true");
      page.append(label);
      return { node, label, kind };
    });

    const byNode = new Map(items.map((item) => [item.node, item]));

    // A line break has no area of its own to point at, so its label appears
    // with the block that contains it.
    const breaksByHost = new Map();
    for (const item of items) {
      if (item.kind !== "br") continue;
      const host = item.node.parentElement?.closest("[data-gcpro-tag]");
      const hostItem = host ? byNode.get(host) : null;
      if (!hostItem) continue;
      if (!breaksByHost.has(hostItem)) breaksByHost.set(hostItem, []);
      breaksByHost.get(hostItem).push(item);
    }

    let shown = [];

    const hideTag = () => {
      if (!shown.length) return;
      for (const item of shown) item.label.classList.remove("is-shown");
      shown = [];
    };

    const showTag = (item) => {
      if (!item || compareTagMode !== "outline") return;

      const next = [];
      if (item.label.classList.contains("gcpro-compare-tag-hover")) next.push(item);
      for (const br of breaksByHost.get(item) || []) next.push(br);

      if (!next.length) {
        hideTag();
        return;
      }
      if (next.every((entry) => entry.label.classList.contains("is-shown"))) return;

      hideTag();
      for (const entry of next) entry.label.classList.add("is-shown");
      shown = next;
    };

    const taggedAt = (target) =>
      target instanceof Element
        ? byNode.get(target.closest("[data-gcpro-tag]")) || null
        : null;

    const onPointerOver = (event) => {
      const item = taggedAt(event.target);
      if (item) showTag(item);
      else hideTag();
    };

    const onFocusIn = (event) => showTag(taggedAt(event.target));

    const onFocusOut = (event) => {
      if (
        shown.length &&
        event.relatedTarget instanceof Node &&
        shown.some((item) => item.node.contains(event.relatedTarget))
      ) {
        return;
      }
      hideTag();
    };

    page.addEventListener("pointerover", onPointerOver);
    page.addEventListener("pointerleave", hideTag);
    page.addEventListener("focusin", onFocusIn);
    page.addEventListener("focusout", onFocusOut);

    const scroller = page.closest(".gcpro-compare-scroll");
    if (scroller) scroller.addEventListener("scroll", hideTag, { passive: true });

    const place = () => {
      const pageRect = page.getBoundingClientRect();
      // Chips are anchored by their right edge; leave a gap wide enough to
      // clear the 10px overhang of a highlighted block.
      const rowGap = items.length
        ? Math.max(14, (items[0].label.offsetHeight || 16) + 2)
        : 16;

      // The main text column is the leftmost tagged block. Anything further
      // right is a side panel, and its labels belong beside that panel.
      let contentLeft = Number.POSITIVE_INFINITY;
      for (const { node } of items) {
        const rect = node.getBoundingClientRect();
        if (rect.width || rect.height) contentLeft = Math.min(contentLeft, rect.left);
      }
      if (!Number.isFinite(contentLeft)) contentLeft = pageRect.left;

      // Labels are nudged apart only within the same column, so a block in a
      // side panel cannot push the main column's labels down the page.
      const columns = new Map();
      const columnLefts = new Map();

      for (const item of items) {
        const rect = item.node.getBoundingClientRect();
        if (!rect.width && !rect.height) {
          item.label.style.display = "none";
          continue;
        }
        item.label.style.display = "";

        let columnLeft;
        if (item.kind === "br") {
          // A line break has no width of its own, so it belongs to the block
          // that contains it and lines up with that block's column.
          const host = item.node.parentElement?.closest("[data-gcpro-tag]");
          if (host && page.contains(host)) columnLeft = columnLefts.get(host);
        }
        if (columnLeft == null) {
          columnLeft = contentLeft;
          for (let el = item.node; el && el !== page; el = el.parentElement) {
            const left = el.getBoundingClientRect().left;
            if (left > contentLeft + 96) columnLeft = left;
          }
        }
        columnLefts.set(item.node, columnLeft);

        const left = Math.max(0, Math.round(columnLeft - pageRect.left - 12));
        const top = Math.round(rect.top - pageRect.top);
        if (!columns.has(left)) columns.set(left, []);
        columns.get(left).push({ ...item, left, top });
      }

      for (const column of columns.values()) {
        column.sort((a, b) => a.top - b.top);
        let previous = Number.NEGATIVE_INFINITY;
        for (const item of column) {
          let top = item.top;
          // Keep chips from overlapping when two blocks start on the same line.
          if (top - previous < rowGap) top = previous + rowGap;
          previous = top;
          item.label.style.left = `${item.left}px`;
          item.label.style.top = `${top}px`;
        }
      }
    };

    compareTagPlacers.add(place);
    place();

    let timer = 0;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(place, 60);
    };

    let observer = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(schedule);
      observer.observe(page);
    }

    const images = [...page.querySelectorAll("img")];
    for (const image of images) {
      image.addEventListener("load", schedule);
      image.addEventListener("error", schedule);
    }

    cleanups.push(() => {
      clearTimeout(timer);
      if (observer) observer.disconnect();
      for (const image of images) {
        image.removeEventListener("load", schedule);
        image.removeEventListener("error", schedule);
      }
      page.removeEventListener("pointerover", onPointerOver);
      page.removeEventListener("pointerleave", hideTag);
      page.removeEventListener("focusin", onFocusIn);
      page.removeEventListener("focusout", onFocusOut);
      if (scroller) scroller.removeEventListener("scroll", hideTag);
      compareTagPlacers.delete(place);
      for (const { label } of items) label.remove();
    });
  }

  compareTagCleanup = () => {
    for (const cleanup of cleanups) cleanup();
  };
}

function jumpToDifference(diff) {
  const wasSpotSame = spotDiff === diff;
  if (wasSpotSame) exitSpotlight();

  const { panel } = panelParts();
  const scrollers = [...panel.querySelectorAll(".gcpro-compare-scroll")];
  const documentTop = window.scrollY;

  if (diff.currentSection == null && diff.otherSection == null) {
    for (const scroll of scrollers) {
      scroll.scrollTo({ top: 0, behavior: "auto" });
      compareJumpTargets.set(scroll, 0);
    }
    return;
  }

  const flashes = [];
  const rangeFlashes = [];
  for (const scroll of scrollers) {
    const side =
      scroll.closest(".gcpro-compare-pane")?.dataset.side === "other" ? "other" : "current";
    const section = side === "other" ? diff.otherSection : diff.currentSection;
    const marks = (side === "other" ? diff.otherMarks : diff.currentMarks) || [];
    const jumps = (side === "other" ? diff.jumpOther : diff.jumpCurrent) || [];
    const marked = marks.filter((node) => scroll.contains(node));
    const jumped = jumps
      .map((entry) => (entry && entry.node ? entry : { node: entry, range: null }))
      .filter((entry) => entry.node && scroll.contains(entry.node));
    const targets = [...marked, ...jumped.map((entry) => entry.node)];

    // Go straight to the differing block when one is marked; otherwise a
    // section that exists on only one page still scrolls the other pane to the
    // nearest aligned section, so both stay in context.
    let target = targets[0];
    if (!target) {
      const targetSection =
        section != null ? section : alignedSectionNear(diff.alignPosition, side);
      if (targetSection == null) continue;
      target =
        scroll.querySelector(`[data-gcpro-kind="heading"][data-gcpro-sec="${targetSection}"]`) ||
        scroll.querySelector(`[data-gcpro-sec="${targetSection}"]`);
    }
    if (!target) continue;

    // The copied page is drawn at 80% scale, so distances measured inside the
    // pane and positions inside its content use different units.
    // scrollIntoView works in the browser's own layout units and lands on the
    // block in either copy; the lift leaves the mark below the pane's edge and
    // room for images above it to settle without hiding the block.
    target.scrollIntoView({ block: "start", inline: "nearest", behavior: "auto" });
    scroll.scrollTop = Math.max(0, scroll.scrollTop - 64);
    compareJumpTargets.set(scroll, scroll.scrollTop);

    if (targets.length) {
      flashes.push(...marked);
      for (const entry of jumped) {
        if (entry.range) rangeFlashes.push(entry);
        else if (!marked.includes(entry.node)) flashes.push(entry.node);
      }
    } else if (section != null && diff.kind === "section") {
      // A missing section has no block to mark, so the whole section is the
      // difference. A list or format row with no mark on this side only needs
      // the scroll for context; washing the section would point at the wrong
      // content.
      flashes.push(...scroll.querySelectorAll(`[data-gcpro-sec="${section}"]`));
    }
  }

  // scrollIntoView also walks up to the page behind the panel; put it back.
  if (window.scrollY !== documentTop) {
    window.scrollTo({ top: documentTop, behavior: "auto" });
  }

  refreshComparePanes();

  const ranges = [];
  for (const entry of rangeFlashes) {
    if (entry.range && Number.isFinite(entry.range.start)) {
      const range = rangeFromText(entry.node, entry.range.start, entry.range.end);
      if (range) {
        ranges.push(range);
        continue;
      }
    }
    // No usable offset: fall back to washing the whole block.
    if (!flashes.includes(entry.node)) flashes.push(entry.node);
  }

  if (ranges.length && !flashRanges(ranges)) {
    // No Custom Highlight API: fall back to washing the whole blocks.
    for (const entry of rangeFlashes) {
      if (!flashes.includes(entry.node)) flashes.push(entry.node);
    }
  }
  flashNodes(flashes);

  if (!wasSpotSame) {
    requestAnimationFrame(() => enterSpotlight(diff));
  }
}

/**
 * Spotlight mode for one difference: the marked blocks get outlines.
 * Sentence labels for *every* difference float above their first marked
 * block in each pane and stay visible while scrolling, so each wash is
 * explained in place without any clicking. Spotlight (outlines) is
 * entered from any jump (dock row, ruler dot, Prev/Next, and automatically
 * on open for the first difference); Esc or re-clicking the same row
 * exits the outlines, but the labels stay. A color wash alone does not
 * tell a first-time reader what is wrong — the label does.
 */
let spotDiff = null;
let spotLabels = [];
let annoIdCounter = 0;
/* Whether the opening spotlight has been shown for this report yet, so an
   explicit exit is not overridden when marker placement re-runs. */
let spotAutoShown = false;

function spotlightText(diff) {
  const sentence = (diff.detail || "").split(". ")[0]?.trim();
  const text = sentence && sentence.length > 12 ? sentence : diff.label || "";
  return text.length > 170 ? `${text.slice(0, 167)}…` : text;
}

/** Floating-label wording for one pane; numbers/formatting are per-block. */
function annotationTextFor(diff, side, block, marks) {
  const cap = (text) =>
    text.length > 170 ? `${text.slice(0, 167)}…` : text;

  if (diff.kind === "numbers") {
    const markTexts =
      side === "other" ? diff.numberOtherMarkTexts : diff.numberCurrentMarkTexts;
    if (Array.isArray(markTexts) && block) {
      const index = (marks || []).findIndex(
        (mark) => mark === block || mark?.contains?.(block)
      );
      const text = index >= 0 ? markTexts[index] : "";
      if (text) return cap(text);
    }
    if (
      Array.isArray(diff.numberCurrentValues) ||
      Array.isArray(diff.numberOtherValues)
    ) {
      const own =
        side === "other"
          ? diff.numberOtherValues || []
          : diff.numberCurrentValues || [];
      const other =
        side === "other"
          ? diff.numberCurrentValues || []
          : diff.numberOtherValues || [];
      let text;
      if (own.length && other.length) {
        text = `Numbers don't match here: this page says ${own.join(", ")}; the other page says ${other.join(", ")}.`;
      } else if (own.length) {
        text = `This page has a number here that the other page doesn't: ${own.join(", ")}.`;
      } else if (other.length) {
        text = `The other page has a number here that this page doesn't: ${other.join(", ")}.`;
      } else {
        return spotlightText(diff);
      }
      return cap(text);
    }
  }

  if (
    diff.kind === "format" &&
    (diff.formatCurrentExtra || diff.formatOtherExtra)
  ) {
    const own =
      side === "other" ? diff.formatOtherExtra || 0 : diff.formatCurrentExtra || 0;
    const other =
      side === "other" ? diff.formatCurrentExtra || 0 : diff.formatOtherExtra || 0;
    const noun = (count) =>
      count === 1 ? diff.formatOne || "" : diff.formatMany || diff.formatOne || "";
    const name = diff.formatName || "Formatting";
    let text;
    if (own && other) {
      text = `${name} doesn't match here: this page has ${own} extra ${noun(own)} here; the other page has ${other} extra ${noun(other)}.`;
    } else if (own) {
      text = `${name} differs here: this page has ${own} extra ${noun(own)} here; the other page matches.`;
    } else {
      text = `${name} differs here: the other page has ${other} extra ${noun(other)} here; this page matches.`;
    }
    return cap(text);
  }

  return spotlightText(diff);
}

function positionSpotLabels() {
  const placed = [];
  for (const entry of spotLabels) {
    const { el, block, scroller } = entry;
    if (!block.isConnected) continue;
    const brect = block.getBoundingClientRect();
    const srect = scroller.getBoundingClientRect();
    const labelW = el.offsetWidth;
    const labelH = el.offsetHeight;
    if (!labelW || !labelH) continue;
    let x = brect.left - srect.left + scroller.scrollLeft + 4;
    x = Math.max(
      scroller.scrollLeft + 4,
      Math.min(x, scroller.scrollLeft + scroller.clientWidth - labelW - 4)
    );
    const blockTop = brect.top - srect.top + scroller.scrollTop;
    let y = blockTop - labelH - 8;
    const below = y < scroller.scrollTop + 4;
    if (below) y = blockTop + brect.height + 8;
    placed.push({ ...entry, x, y, labelW, labelH, blockTop });
  }

  // Labels for neighbouring blocks must never sit on top of each other:
  // push any later label that would overlap an earlier one down until it
  // clears it, within its own pane.
  placed.sort((a, b) => a.y - b.y || a.x - b.x);
  const rectsByScroller = new Map();
  for (const item of placed) {
    const rects = rectsByScroller.get(item.scroller) || [];
    let moved = true;
    while (moved) {
      moved = false;
      for (const rect of rects) {
        const overlapsX =
          item.x < rect.x + rect.width + 4 && rect.x < item.x + item.labelW + 4;
        const overlapsY =
          item.y < rect.y + rect.height + 4 && rect.y < item.y + item.labelH + 4;
        if (overlapsX && overlapsY) {
          item.y = rect.y + rect.height + 4;
          moved = true;
        }
      }
    }
    rects.push({ x: item.x, y: item.y, width: item.labelW, height: item.labelH });
    rectsByScroller.set(item.scroller, rects);
    item.el.classList.toggle("is-below", item.y > item.blockTop);
    item.el.style.left = `${item.x}px`;
    item.el.style.top = `${item.y}px`;
  }
}

/** Close every open explanation popover. Returns whether any was open. */
function closeOpenAnnotations() {
  let closed = false;
  for (const entry of spotLabels) {
    if (!entry.el.classList.contains("is-open")) continue;
    entry.pinned = false;
    entry.tempOpen = false;
    entry.el.classList.remove("is-open");
    entry.btn?.setAttribute("aria-expanded", "false");
    closed = true;
  }
  return closed;
}

function onAnnotationKeydown(event) {
  if (event.key !== "Escape" || compareLabelsAlways) return;
  if (closeOpenAnnotations()) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function openAnnotation(entry) {
  if (compareLabelsAlways) return;
  entry.tempOpen = true;
  entry.el.classList.add("is-open");
  entry.btn.setAttribute("aria-expanded", "true");
  placeAnnotationPopover(entry);
}

function closeAnnotationTemp(entry) {
  entry.tempOpen = false;
  if (entry.pinned || compareLabelsAlways) return;
  entry.el.classList.remove("is-open");
  entry.btn.setAttribute("aria-expanded", "false");
}

function toggleAnnotationPin(entry) {
  entry.pinned = !entry.pinned;
  if (entry.pinned) {
    entry.el.classList.add("is-open");
    entry.btn.setAttribute("aria-expanded", "true");
    placeAnnotationPopover(entry);
  } else {
    entry.el.classList.remove("is-open");
    entry.btn.setAttribute("aria-expanded", "false");
  }
}

/** Place one popover above its block (below at the pane top), clearing others. */
function placeAnnotationPopover(entry) {
  const { el, block, scroller } = entry;
  if (!block.isConnected || !el.isConnected) return;
  const brect = block.getBoundingClientRect();
  const srect = scroller.getBoundingClientRect();
  const labelW = el.offsetWidth;
  const labelH = el.offsetHeight;
  if (!labelW || !labelH) return;
  let x = brect.right - srect.left + scroller.scrollLeft - labelW - 4;
  x = Math.max(
    scroller.scrollLeft + 4,
    Math.min(x, scroller.scrollLeft + scroller.clientWidth - labelW - 4)
  );
  const blockTop = brect.top - srect.top + scroller.scrollTop;
  let y = blockTop - labelH - 8;
  if (y < scroller.scrollTop + 4) y = blockTop + brect.height + 8;

  let moved = true;
  while (moved) {
    moved = false;
    for (const other of spotLabels) {
      if (other === entry || other.scroller !== scroller) continue;
      if (!other.el.classList.contains("is-open")) continue;
      const ox = parseFloat(other.el.style.left) || 0;
      const oy = parseFloat(other.el.style.top) || 0;
      const ow = other.el.offsetWidth;
      const oh = other.el.offsetHeight;
      if (!ow || !oh) continue;
      if (
        x < ox + ow + 4 &&
        ox < x + labelW + 4 &&
        y < oy + oh + 4 &&
        oy < y + labelH + 4
      ) {
        y = oy + oh + 4;
        moved = true;
      }
    }
  }
  el.classList.toggle("is-below", y > blockTop);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

/** Pin each info button inside its block's top-left corner, stacked if crowded. */
function positionAnnotationButtons() {
  const placed = [];
  for (const entry of spotLabels) {
    const { btn, block, scroller } = entry;
    if (!btn || !block.isConnected) continue;
    const brect = block.getBoundingClientRect();
    const srect = scroller.getBoundingClientRect();
    const size = 22;
    let x = brect.right - srect.left + scroller.scrollLeft - size - 4;
    x = Math.max(
      scroller.scrollLeft + 4,
      Math.min(x, scroller.scrollLeft + scroller.clientWidth - size - 4)
    );
    const blockTop = brect.top - srect.top + scroller.scrollTop;
    let y = blockTop - size - 6;
    if (y < scroller.scrollTop + 4) y = blockTop + brect.height + 6;
    placed.push({ entry, x, y, size });
  }

  placed.sort((a, b) => a.y - b.y || a.x - b.x);
  const rectsByScroller = new Map();
  for (const item of placed) {
    const rects = rectsByScroller.get(item.entry.scroller) || [];
    let moved = true;
    while (moved) {
      moved = false;
      for (const rect of rects) {
        if (
          item.x < rect.x + rect.width + 2 &&
          rect.x < item.x + item.size + 2 &&
          item.y < rect.y + rect.height + 2 &&
          rect.y < item.y + item.size + 2
        ) {
          item.y = rect.y + rect.height + 2;
          moved = true;
        }
      }
    }
    rects.push({ x: item.x, y: item.y, width: item.size, height: item.size });
    rectsByScroller.set(item.entry.scroller, rects);
    item.entry.btn.style.left = `${item.x}px`;
    item.entry.btn.style.top = `${item.y}px`;
  }
}

function layoutAnnotations() {
  if (compareLabelsAlways) positionSpotLabels();
  else positionAnnotationButtons();
}

function onSpotKeydown(event) {
  if (event.key === "Escape") {
    if (!compareLabelsAlways && closeOpenAnnotations()) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    exitSpotlight();
  }
}

function exitSpotlight() {
  if (!comparePanel) {
    spotDiff = null;
    return;
  }
  spotDiff = null;
  comparePanel.classList.remove("gcpro-compare-spotlighting");
  comparePanel
    .querySelectorAll(".gcpro-compare-spotlit")
    .forEach((node) => node.classList.remove("gcpro-compare-spotlit"));
  document.removeEventListener("keydown", onSpotKeydown, true);
}

/** Remove every floating difference label and the resize repositioning. */
function clearDiffAnnotations() {
  for (const { el, btn } of spotLabels) {
    el.remove();
    btn?.remove();
  }
  spotLabels = [];
  window.removeEventListener("resize", layoutAnnotations);
  document.removeEventListener("keydown", onAnnotationKeydown, true);
}

function isCompareMissingNote(node) {
  return Boolean(
    node?.classList?.contains("gcpro-compare-missing") ||
      node?.closest?.(".gcpro-compare-missing")
  );
}

/**
 * One floating sentence label per difference per pane, above its first
 * marked block. Labels live in the scroller's content coordinates, so
 * they travel with the page as it scrolls — every difference explains
 * itself in place, no clicking required. Missing-entry filler notes
 * already explain themselves, so they (and list-missing rows, which are
 * dense) get no floating label.
 */
function renderDiffAnnotations() {
  clearDiffAnnotations();
  if (!comparePanel) return;
  comparePanel.classList.toggle(
    "gcpro-compare-labels-always",
    compareLabelsAlways
  );

  const scrollers = [...comparePanel.querySelectorAll(".gcpro-compare-scroll")];
  for (const diff of compareDifferences) {
    const allMarks = [...(diff.currentMarks || []), ...(diff.otherMarks || [])];
    // A list entry that exists on only one page already has a filler note
    // on the page lacking it; a floating box on either side just repeats
    // that and tends to collide with neighbouring entries.
    if (diff.group === "lists" && allMarks.some(isCompareMissingNote)) continue;
    for (const scroller of scrollers) {
      const side =
        scroller.closest(".gcpro-compare-pane")?.dataset.side === "other"
          ? "other"
          : "current";
      const marks = (side === "other" ? diff.otherMarks : diff.currentMarks) || [];
      // The pane carrying a filler note needs no extra explanation box.
      if (marks.some(isCompareMissingNote)) continue;
      const jumps = (side === "other" ? diff.jumpOther : diff.jumpCurrent) || [];
      const nodes = [
        ...marks,
        ...jumps.map((entry) => (entry && entry.node ? entry.node : entry)),
      ].filter(
        (node) => node && scroller.contains(node) && !isCompareMissingNote(node)
      );

      let block = null;
      for (const node of nodes) {
        block = node.closest?.("[data-gcpro-tag]") || node;
        break;
      }
      if (!block && diff.kind === "section") {
        const section = side === "other" ? diff.otherSection : diff.currentSection;
        if (section != null) {
          block = scroller.querySelector(`[data-gcpro-sec="${section}"]`);
        }
      }
      if (!block) continue;

      const text = annotationTextFor(diff, side, block, marks);
      if (!text) continue;
      const el = createEl("div", "gcpro-compare-anno", text);
      el.id = `gcpro-anno-${++annoIdCounter}`;
      el.setAttribute("role", "note");
      const btn = createEl("button", "gcpro-compare-anno-btn", "i");
      btn.type = "button";
      btn.setAttribute("aria-label", `About this difference: ${text}`);
      btn.setAttribute("aria-expanded", "false");
      btn.setAttribute("aria-controls", el.id);
      const entry = { el, btn, block, scroller, pinned: false, tempOpen: false };
      btn.addEventListener("mouseenter", () => openAnnotation(entry));
      btn.addEventListener("mouseleave", () => closeAnnotationTemp(entry));
      btn.addEventListener("focus", () => openAnnotation(entry));
      btn.addEventListener("blur", () => closeAnnotationTemp(entry));
      btn.addEventListener("click", () => toggleAnnotationPin(entry));
      scroller.append(btn, el);
      spotLabels.push(entry);
    }
  }

  window.addEventListener("resize", layoutAnnotations);
  document.addEventListener("keydown", onAnnotationKeydown, true);
  layoutAnnotations();
}

function enterSpotlight(diff) {
  exitSpotlight();
  if (!comparePanel) return;
  spotDiff = diff;

  const panel = comparePanel;
  panel.classList.add("gcpro-compare-spotlighting");

  const scrollers = [...panel.querySelectorAll(".gcpro-compare-scroll")];
  for (const scroller of scrollers) {
    const side =
      scroller.closest(".gcpro-compare-pane")?.dataset.side === "other"
        ? "other"
        : "current";
    const marks = (side === "other" ? diff.otherMarks : diff.currentMarks) || [];
    const jumps = (side === "other" ? diff.jumpOther : diff.jumpCurrent) || [];
    const nodes = [
      ...marks,
      ...jumps.map((entry) => (entry && entry.node ? entry.node : entry)),
    ].filter((node) => node && scroller.contains(node));

    for (const node of nodes) {
      node.classList.add("gcpro-compare-spotlit");
      (node.closest?.("[data-gcpro-tag]") || node).classList.add(
        "gcpro-compare-spotlit"
      );
    }
    if (!nodes.length && diff.kind === "section") {
      const section = side === "other" ? diff.otherSection : diff.currentSection;
      if (section != null) {
        for (const block of scroller.querySelectorAll(`[data-gcpro-sec="${section}"]`)) {
          block.classList.add("gcpro-compare-spotlit");
        }
      }
    }
  }

  document.addEventListener("keydown", onSpotKeydown, true);
  layoutAnnotations();
}

function renderCompareReport(current, other, url, result) {
  exitSpotlight();
  clearDiffAnnotations();
  spotAutoShown = false;
  const { panes } = panelParts();
  compareAlignment = result.alignment || null;
  compareBlockPairs = result.blockPairs || new Map();
  compareDifferences = result.differences || [];
  compareDiffNav = [];
  compareDiffNavIndex = -1;
  compareExportInfo = {
    generatedAt: new Date(),
    current: {
      title: current.title || "",
      url: current.url || url,
      lang: current.lang,
    },
    other: { title: other.title || "", url: other.url || "", lang: other.lang },
    currentSections: (current.profile?.outline || []).map(
      (section) => section.heading || ""
    ),
    otherSections: (other.profile?.outline || []).map(
      (section) => section.heading || ""
    ),
  };
  panes.replaceChildren(
    renderPane(current, "current"),
    renderCompareRuler(),
    renderPane(other, "other")
  );
  applyDifferenceMarks(result.differences);
  renderMissingPlaceholders(current, other, result, panes);
  wirePaneSync(panes);
  if (compareHighlightEnabled) wireSelectionHighlight(panes);
  wirePaneTags(panes);
  renderDock(result);
  // Measure once the panes are laid out; a timer alongside the frame keeps
  // this working where animation frames are throttled. Placement clears any
  // markers from an earlier pass, so running twice is harmless.
  const placeMarkers = () => placeCompareRulerMarkers();
  requestAnimationFrame(placeMarkers);
  setTimeout(placeMarkers, 80);
}

async function startCompare() {
  await loadCompareViewSettings();

  const want = otherLang(pageLang(document));
  const counterpartUrl = findCounterpart(document, location.href, want);

  if (!counterpartUrl) {
    renderCompareError(null, `No ${langName(want)} version of this page is linked.`);
    return;
  }

  if (counterpartUrl === location.href) {
    renderCompareError(counterpartUrl, "This page links to itself as its other language version.");
    return;
  }

  const token = ++compareToken;
  renderCompareLoading(counterpartUrl);

  try {
    let response = await browser.runtime.sendMessage({
      type: "gcpro:fetch-html",
      url: counterpartUrl,
    });
    if (token !== compareToken) return;

    // A preview counterpart that does not exist yet (404) falls back to the
    // published page, so a draft in one language can still be compared
    // against the live version in the other.
    if (!response?.ok && /^http-/.test(response?.error || "")) {
      try {
        const primary = new URL(counterpartUrl);
        if (!isCanadaHost(primary.hostname)) {
          const fallback = new URL(counterpartUrl);
          fallback.hostname = "www.canada.ca";
          const retry = await browser.runtime.sendMessage({
            type: "gcpro:fetch-html",
            url: fallback.href,
          });
          if (token !== compareToken) return;
          if (retry?.ok) response = retry;
        }
      } catch {
        // Keep the original error.
      }
    }

    if (!response?.ok) {
      renderCompareError(counterpartUrl, fetchErrorMessage(response?.error));
      return;
    }

    const doc = new DOMParser().parseFromString(response.html, "text/html");
    const current = buildPane(document, location.href);
    const other = buildPane(doc, response.url || counterpartUrl);

    if (!current || !other || other.profile.textLength < 40) {
      renderCompareError(counterpartUrl, "The other page returned no readable content.");
      return;
    }

    renderCompareReport(
      current,
      other,
      counterpartUrl,
      compareProfiles(current.profile, other.profile)
    );
  } catch {
    if (token === compareToken) {
      renderCompareError(counterpartUrl, "Could not load the other language page.");
    }
  }
}

function openComparePanel() {
  if (document.body) {
    startCompare();
  } else {
    document.addEventListener("DOMContentLoaded", () => startCompare(), { once: true });
  }
}

/* ------------------------------------------------------------ saved pages */

/**
 * Save a page and notice when it changes. Saving stores a fingerprint —
 * the modified date, a hash of the main content's blocks, the heading
 * outline and the (capped) block texts themselves — in extension storage.
 * On a later visit to the same page the fingerprint is recomputed; a
 * different date/hash raises a pill, and "View changes" diffs the stored
 * blocks against the current ones (added, removed, modified).
 */
const SAVED_PAGES_KEY = "savedPages";
const SAVED_PAGES_LIMIT = 50;
const SAVED_TEXT_LIMIT = 80000;
let savedPillEl = null;
let savedPanelEl = null;
let savedCurrentEntry = null;
let savedCurrentSnapshot = null;
/* Live DOM nodes parallel to savedCurrentSnapshot.blocks, and the marks
   shown while the changes panel is open. */
let savedLiveBlockNodes = [];
let savedChangeMarks = [];
let savedRulerEl = null;
let savedFlashTimers = new Set();

function savedCanonicalUrl(doc = document) {
  const link = doc
    .querySelector('link[rel="canonical"]')
    ?.getAttribute("href");
  try {
    const url = new URL(link || location.href, location.href);
    url.hash = "";
    url.search = "";
    return url.href;
  } catch {
    return location.href.split(/[?#]/)[0];
  }
}

async function readSavedPages() {
  try {
    const stored = await browser.storage.local.get({
      [SAVED_PAGES_KEY]: {},
    });
    const pages = stored[SAVED_PAGES_KEY];
    return pages && typeof pages === "object" ? pages : {};
  } catch {
    return {};
  }
}

async function writeSavedPages(pages) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await browser.storage.local.set({ [SAVED_PAGES_KEY]: pages });
      return true;
    } catch {
      // Quota or unavailable storage: drop the oldest half and retry once.
      const keys = Object.keys(pages).sort(
        (a, b) => (pages[a].savedAt || 0) - (pages[b].savedAt || 0)
      );
      for (const key of keys.slice(0, Math.ceil(keys.length / 2))) {
        delete pages[key];
      }
    }
  }
  return false;
}

function savedEntryKey(guid, canonicalUrl) {
  return guid ? `guid:${guid}` : canonicalUrl;
}

function findSavedEntryKey(pages, guid, canonicalUrl) {
  if (guid && pages[`guid:${guid}`]) return `guid:${guid}`;
  for (const [key, entry] of Object.entries(pages)) {
    if (entry.canonicalUrl === canonicalUrl) return key;
  }
  return null;
}

/** The page as comparable blocks: headings and content blocks in order. */
function collectSavedSnapshot() {
  const root = contentRoot(document);
  const outline = collectOutline(root);
  const blocks = [];
  const blockNodes = [];
  const headings = [];
  let total = 0;

  const push = (tag, text, node = null) => {
    const cleaned = (text || "").replace(/\s+/g, " ").trim();
    if (!cleaned && tag !== "img") return;
    if (total >= SAVED_TEXT_LIMIT) return;
    const clipped = cleaned.slice(0, SAVED_TEXT_LIMIT - total);
    blocks.push({ t: tag, text: clipped });
    blockNodes.push(node);
    total += clipped.length;
  };

  for (const section of outline) {
    const headingNode = section.headingNode;
    if (headingNode && !headingNode.closest(".pagedetails")) {
      headings.push({ level: section.level, text: section.heading });
      push(`h${Math.max(1, section.level)}`, section.heading, headingNode);
    }
    for (const block of section.blocks) {
      if (block.closest?.(".pagedetails")) continue;
      const text =
        block.tagName === "IMG"
          ? block.getAttribute("alt") || ""
          : blockOwnText(block) || block.textContent || "";
      push(block.tagName.toLowerCase(), text, block);
    }
  }

  const meta = (name) =>
    document
      .querySelector(`meta[name="${name}" i]`)
      ?.getAttribute("content")
      ?.trim() || "";
  const dateText = (
    document.querySelector("gcds-date-modified, #wb-dtmd")?.textContent || ""
  ).trim();

  const counts = { p: 0, li: 0, table: 0, img: 0 };
  for (const section of outline) {
    for (const key of Object.keys(counts)) {
      counts[key] += section.counts[key] || 0;
    }
  }

  return {
    canonicalUrl: savedCanonicalUrl(),
    title: (document.title || "").trim(),
    lang: pageLang(document),
    headings,
    blocks,
    blockNodes,
    counts,
    modified: meta("dcterms.modified") || dateText.match(/\d{4}-\d{2}-\d{2}/)?.[0] || "",
    issued: meta("dcterms.issued"),
    provider: healthAuthorProvider || meta("dcterms.creator"),
    guid: healthAemGuid || "",
  };
}

/**
 * The storable snapshot: block texts only. The live nodes collected beside
 * them are kept separately (see savedLiveBlockNodes) because DOM nodes
 * cannot go through extension storage.
 */
function currentPageSnapshot() {
  const collected = collectSavedSnapshot();
  delete collected.blockNodes;
  return collected;
}

async function savedTextHash(blocks) {
  const text = blocks.map((block) => `${block.t}:${block.text}`).join("\n");
  try {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(text)
    );
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    // FNV-1a fallback where SubtleCrypto is unavailable.
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `fnv:${hash.toString(16)}`;
  }
}

function savedDateText(timestamp) {
  if (!timestamp) return "";
  try {
    return new Date(timestamp).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

function removeSavedPill() {
  savedPillEl?.remove();
  savedPillEl = null;
}

function closeSavedDiffPanel() {
  savedPanelEl?.remove();
  savedPanelEl = null;
  clearSavedHighlights();
}

function removeSavedRuler() {
  savedRulerEl?.remove();
  savedRulerEl = null;
  window.removeEventListener("resize", renderSavedRuler);
}

function clearSavedHighlights() {
  for (const mark of savedChangeMarks) {
    mark.node?.classList.remove(
      "gcpro-saved-added",
      "gcpro-saved-modified",
      "gcpro-saved-flash"
    );
    if (mark.placeholder) mark.node?.remove();
  }
  savedChangeMarks = [];
  for (const timer of savedFlashTimers) clearTimeout(timer);
  savedFlashTimers.clear();
  removeSavedRuler();
}

function jumpToSavedNode(node) {
  if (!node?.isConnected) return;
  node.scrollIntoView({ block: "center", behavior: scrollBehavior() });
  node.classList.remove("gcpro-saved-flash");
  void node.offsetWidth;
  node.classList.add("gcpro-saved-flash");
  const timer = setTimeout(() => {
    node.classList.remove("gcpro-saved-flash");
    savedFlashTimers.delete(timer);
  }, 1600);
  savedFlashTimers.add(timer);
}

/**
 * Edge-of-page map of the changed blocks: one dot per change at its place
 * in the page, coloured by kind. Clicking a dot jumps to that block.
 */
function renderSavedRuler() {
  savedRulerEl?.remove();
  savedRulerEl = null;
  if (!savedChangeMarks.length) return;

  const labels = { added: "Added", modified: "Modified", removed: "Removed" };
  const ruler = createEl("div", "gcpro-saved-ruler");
  ruler.setAttribute("aria-label", "Changed blocks map");
  const totalHeight = Math.max(1, document.documentElement.scrollHeight);

  for (const mark of savedChangeMarks) {
    if (!mark.node?.isConnected) continue;
    const top = mark.node.getBoundingClientRect().top + window.scrollY;
    const fraction = Math.max(0, Math.min(1, top / totalHeight));
    const dot = createEl("button", `gcpro-saved-ruler-dot is-${mark.tone}`);
    dot.type = "button";
    dot.style.top = `${fraction * 100}%`;
    dot.title = `${labels[mark.tone] || mark.tone} block — go to it`;
    dot.setAttribute("aria-label", `Go to ${labels[mark.tone] || mark.tone} block`);
    dot.addEventListener("click", () => jumpToSavedNode(mark.node));
    ruler.append(dot);
  }

  if (!ruler.children.length) return;
  document.body.append(ruler);
  savedRulerEl = ruler;
  window.addEventListener("resize", renderSavedRuler);
}

/**
 * Wash the changed blocks on the page itself: added and modified blocks in
 * place, removed blocks as a note where the following content now sits.
 * The marks are remembered so closing the panel (or reopening it) can
 * take them all back off.
 */
function applySavedHighlights(diff) {
  clearSavedHighlights();
  const marks = [];

  const wash = (index, tone) => {
    const node = savedLiveBlockNodes[index];
    if (!node?.isConnected) return;
    node.classList.add(`gcpro-saved-${tone}`);
    marks.push({ node, tone, index });
  };
  for (const item of diff.added) wash(item.index, "added");
  for (const pair of diff.modified) wash(pair.index, "modified");

  for (const item of diff.removed) {
    const anchor = savedLiveBlockNodes[item.anchor] || null;
    const note = createEl("div", "gcpro-saved-removed-note");
    const text =
      item.block.text.length > 220
        ? `${item.block.text.slice(0, 217)}…`
        : item.block.text;
    note.append(
      createEl(
        "span",
        "gcpro-saved-removed-kind",
        `Removed ${savedBlockLabel(item.block).toLowerCase()}`
      ),
      createEl("span", "gcpro-saved-removed-text", text)
    );

    let placed = false;
    if (anchor?.isConnected && anchor.parentNode) {
      const host =
        anchor.tagName === "LI" &&
        (anchor.parentElement?.tagName === "UL" ||
          anchor.parentElement?.tagName === "OL")
          ? anchor.parentElement
          : anchor;
      host.parentNode?.insertBefore(note, host);
      placed = Boolean(note.parentNode);
    }
    if (!placed) {
      const last = savedLiveBlockNodes.filter(Boolean).at(-1);
      if (last?.parentNode) {
        last.parentNode.insertBefore(note, last.nextSibling);
        placed = Boolean(note.parentNode);
      }
    }

    item.node = placed ? note : null;
    if (placed) {
      marks.push({ node: note, tone: "removed", index: item.anchor, placeholder: true });
    }
  }

  savedChangeMarks = marks;
  renderSavedRuler();
}

function showSavedPill(entry, snapshot) {
  removeSavedPill();

  const pill = createEl("div", "gcpro-saved-pill");
  pill.setAttribute("role", "status");

  const text =
    entry.lastStatus === "date-only"
      ? `Republished since you saved it on ${savedDateText(entry.savedAt)} — content looks unchanged`
      : `This page changed since you saved it on ${savedDateText(entry.savedAt)}`;
  pill.append(createEl("span", "gcpro-saved-pill-text", text));

  const view = createEl("button", "gcpro-saved-pill-btn", "View changes");
  view.type = "button";
  view.addEventListener("click", () => showSavedDiffPanel(entry, snapshot));

  const dismiss = createEl("button", "gcpro-saved-pill-dismiss", "×");
  dismiss.type = "button";
  dismiss.setAttribute("aria-label", "Dismiss");
  dismiss.addEventListener("click", async () => {
    const pages = await readSavedPages();
    const current = pages[entry.key];
    if (current) {
      current.dismissedHash = snapshot.hash;
      current.dismissedModified = snapshot.modified;
      await writeSavedPages(pages);
    }
    removeSavedPill();
  });

  pill.append(view, dismiss);

  const stackedAbove =
    (document.querySelector(".gcpro-health") ? 64 : 0) +
    (document.querySelector(".gcpro-linkcheck") ? 48 : 0);
  pill.style.bottom = `${16 + stackedAbove}px`;

  document.body.append(pill);
  savedPillEl = pill;
}

/** Added, removed and modified blocks between the saved and current text. */
function diffSavedBlocks(savedBlocks, currentBlocks) {
  const key = (block) => `${block.t}|${block.text}`;
  const rows = savedBlocks.length;
  const cols = currentBlocks.length;

  // Longest common subsequence over block identities (tag + text).
  const lengths = Array.from({ length: rows + 1 }, () =>
    new Uint16Array(cols + 1)
  );
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      lengths[i][j] =
        key(savedBlocks[i]) === key(currentBlocks[j])
          ? lengths[i + 1][j + 1] + 1
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (key(savedBlocks[i]) === key(currentBlocks[j])) {
      ops.push({ type: "match" });
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      ops.push({ type: "removed", block: savedBlocks[i], anchor: j });
      i += 1;
    } else {
      ops.push({ type: "added", block: currentBlocks[j], index: j });
      j += 1;
    }
  }
  for (; i < rows; i += 1) {
    ops.push({ type: "removed", block: savedBlocks[i], anchor: cols });
  }
  for (; j < cols; j += 1) ops.push({ type: "added", block: currentBlocks[j] });

  // Between two matches, pair deletions with insertions as modifications.
  const added = [];
  const removed = [];
  const modified = [];
  let gapRemoved = [];
  let gapAdded = [];
  const flushGap = () => {
    const paired = Math.min(gapRemoved.length, gapAdded.length);
    for (let k = 0; k < paired; k += 1) {
      modified.push({
        old: gapRemoved[k].block,
        next: gapAdded[k].block,
        index: gapAdded[k].index,
      });
    }
    removed.push(...gapRemoved.slice(paired));
    added.push(...gapAdded.slice(paired));
    gapRemoved = [];
    gapAdded = [];
  };
  for (const op of ops) {
    if (op.type === "match") flushGap();
    else if (op.type === "removed") gapRemoved.push(op);
    else gapAdded.push(op);
  }
  flushGap();

  return { added, removed, modified };
}

/** Word-level highlights for one modified pair (capped for safety). */
function wordDiffSpans(oldText, newText) {
  const oldWords = oldText.split(/\s+/).filter(Boolean);
  const newWords = newText.split(/\s+/).filter(Boolean);
  const plain = (text) => [document.createTextNode(text)];

  if (!oldWords.length || !newWords.length || oldWords.length > 300 || newWords.length > 300) {
    return {
      oldNodes: [document.createTextNode(oldText)],
      newNodes: [document.createTextNode(newText)],
    };
  }

  const rows = oldWords.length;
  const cols = newWords.length;
  const lengths = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1));
  for (let r = rows - 1; r >= 0; r -= 1) {
    for (let c = cols - 1; c >= 0; c -= 1) {
      lengths[r][c] =
        oldWords[r] === newWords[c]
          ? lengths[r + 1][c + 1] + 1
          : Math.max(lengths[r + 1][c], lengths[r][c + 1]);
    }
  }

  const oldNodes = [];
  const newNodes = [];
  const pushWord = (nodes, word, tag) => {
    if (nodes.length) nodes.push(document.createTextNode(" "));
    if (tag) {
      const el = document.createElement(tag);
      el.textContent = word;
      nodes.push(el);
    } else {
      nodes.push(document.createTextNode(word));
    }
  };

  let r = 0;
  let c = 0;
  while (r < rows && c < cols) {
    if (oldWords[r] === newWords[c]) {
      pushWord(oldNodes, oldWords[r], null);
      pushWord(newNodes, newWords[c], null);
      r += 1;
      c += 1;
    } else if (lengths[r + 1][c] >= lengths[r][c + 1]) {
      pushWord(oldNodes, oldWords[r], "del");
      r += 1;
    } else {
      pushWord(newNodes, newWords[c], "ins");
      c += 1;
    }
  }
  for (; r < rows; r += 1) pushWord(oldNodes, oldWords[r], "del");
  for (; c < cols; c += 1) pushWord(newNodes, newWords[c], "ins");

  return { oldNodes: oldNodes.length ? oldNodes : plain(oldText), newNodes: newNodes.length ? newNodes : plain(newText) };
}

function savedBlockLabel(block) {
  if (/^h[1-6]$/.test(block.t)) return "Heading";
  return (
    {
      p: "Paragraph",
      li: "List item",
      table: "Table",
      img: "Image",
      dt: "Term",
      dd: "Description",
      blockquote: "Quote",
    }[block.t] || block.t.toUpperCase()
  );
}

function showSavedDiffPanel(entry, snapshot) {
  closeSavedDiffPanel();

  const diff = diffSavedBlocks(entry.blocks || [], snapshot.blocks || []);
  const total =
    diff.added.length + diff.removed.length + diff.modified.length;

  const panel = createEl("section", "gcpro-saved-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Changes since saved");

  const head = createEl("div", "gcpro-saved-panel-head");
  const titles = createEl("div", "gcpro-saved-panel-titles");
  titles.append(
    createEl("h2", "gcpro-saved-panel-title", "Changes since saved"),
    createEl(
      "p",
      "gcpro-saved-panel-sub",
      `Saved ${savedDateText(entry.savedAt)} · ${entry.title || entry.url}`
    )
  );
  const close = createEl("button", "gcpro-saved-panel-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", closeSavedDiffPanel);
  head.append(titles, close);
  panel.append(head);

  const body = createEl("div", "gcpro-saved-panel-body");

  if (entry.modified !== snapshot.modified) {
    body.append(
      createEl(
        "p",
        "gcpro-saved-date-line",
        `Date modified: ${entry.modified || "—"} → ${snapshot.modified || "—"}`
      )
    );
  }

  body.append(
    createEl(
      "p",
      "gcpro-saved-summary",
      total
        ? `${diff.added.length} added · ${diff.removed.length} removed · ${diff.modified.length} modified`
        : "No block-level differences were found in the stored snapshot."
    )
  );

  const entryEl = (heading, text, tone, nodes = null) => {
    const item = createEl("div", `gcpro-saved-entry is-${tone}`);
    if (heading) {
      item.append(createEl("span", "gcpro-saved-entry-kind", heading));
    }
    const p = createEl("p", "gcpro-saved-entry-text");
    if (nodes) p.append(...nodes);
    else p.textContent = text;
    item.append(p);
    return item;
  };

  const MAX_SHOWN = 100;
  let shown = 0;
  const sections = [
    [
      "Added",
      diff.added.map((item) => ({
        block: item.block,
        index: item.index,
        source: item,
        tone: "added",
      })),
    ],
    [
      "Removed",
      diff.removed.map((item) => ({
        block: item.block,
        source: item,
        tone: "removed",
      })),
    ],
    ["Modified", diff.modified.map((pair) => ({ pair, tone: "modified" }))],
  ];

  for (const [title, items] of sections) {
    if (!items.length) continue;
    body.append(createEl("h3", "gcpro-saved-section-title", title));
    const list = createEl("div", "gcpro-saved-list");

    for (const item of items) {
      if (shown >= MAX_SHOWN) break;
      shown += 1;
      if (item.pair) {
        const wrap = createEl("div", "gcpro-saved-entry is-modified is-jumpable");
        wrap.title = "Show on page";
        wrap.addEventListener("click", () =>
          jumpToSavedNode(savedLiveBlockNodes[item.pair.index])
        );
        const { oldNodes, newNodes } = wordDiffSpans(
          item.pair.old.text,
          item.pair.next.text
        );
        const before = createEl("p", "gcpro-saved-entry-text");
        before.append(...oldNodes);
        const after = createEl("p", "gcpro-saved-entry-text");
        after.append(...newNodes);
        wrap.append(
          createEl("span", "gcpro-saved-entry-kind", savedBlockLabel(item.pair.next)),
          createEl("span", "gcpro-saved-entry-when", "Before"),
          before,
          createEl("span", "gcpro-saved-entry-when", "After"),
          after
        );
        list.append(wrap);
      } else {
        const entry = entryEl(savedBlockLabel(item.block), item.block.text, item.tone);
        entry.classList.add("is-jumpable");
        entry.title = "Show on page";
        entry.addEventListener("click", () => {
          jumpToSavedNode(
            item.tone === "removed"
              ? item.source.node || savedLiveBlockNodes[item.source.anchor]
              : savedLiveBlockNodes[item.index]
          );
        });
        list.append(entry);
      }
    }
    body.append(list);
  }

  if (total > MAX_SHOWN) {
    body.append(
      createEl("p", "gcpro-saved-more", `Showing ${MAX_SHOWN} of ${total} changed blocks.`)
    );
  }

  panel.append(body);
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeSavedDiffPanel();
  });
  document.body.append(panel);
  savedPanelEl = panel;
  applySavedHighlights(diff);
  close.focus({ preventScroll: true });
}

async function buildSavedEntry(snapshot) {
  const hash = await savedTextHash(snapshot.blocks);
  const key = savedEntryKey(snapshot.guid, snapshot.canonicalUrl);
  return {
    ...snapshot,
    key,
    hash,
    url: location.href,
    savedAt: Date.now(),
    lastCheckedAt: Date.now(),
    lastStatus: "unchanged",
    dismissedHash: "",
    dismissedModified: "",
  };
}

async function toggleSavedPage() {
  const pages = await readSavedPages();
  await fetchAuthorProvider();

  const snapshot = currentPageSnapshot();
  snapshot.guid = healthAemGuid || snapshot.guid;
  snapshot.provider = healthAuthorProvider || snapshot.provider;

  const existingKey = findSavedEntryKey(pages, snapshot.guid, snapshot.canonicalUrl);
  if (existingKey) {
    delete pages[existingKey];
    await writeSavedPages(pages);
    removeSavedPill();
    closeSavedDiffPanel();
    savedCurrentEntry = null;
    savedCurrentSnapshot = null;
    return { ok: true, saved: false };
  }

  const entry = await buildSavedEntry(snapshot);
  pages[entry.key] = entry;

  const keys = Object.keys(pages).sort(
    (a, b) => (pages[a].savedAt || 0) - (pages[b].savedAt || 0)
  );
  for (const key of keys.slice(0, Math.max(0, keys.length - SAVED_PAGES_LIMIT))) {
    delete pages[key];
  }

  if (!(await writeSavedPages(pages))) {
    return { ok: false, error: "storage" };
  }
  savedCurrentEntry = entry;
  savedCurrentSnapshot = { ...snapshot, hash: entry.hash };
  return { ok: true, saved: true };
}

async function checkSavedPageOnVisit() {
  try {
    const pages = await readSavedPages();
    if (!Object.keys(pages).length) return;

    await fetchAuthorProvider();

    const collected = collectSavedSnapshot();
    savedLiveBlockNodes = collected.blockNodes || [];
    delete collected.blockNodes;
    const snapshot = collected;
    snapshot.guid = healthAemGuid || snapshot.guid;
    snapshot.provider = healthAuthorProvider || snapshot.provider;

    const key = findSavedEntryKey(pages, snapshot.guid, snapshot.canonicalUrl);
    if (!key) return;

    const entry = pages[key];
    const hash = await savedTextHash(snapshot.blocks);
    const dateChanged =
      Boolean(snapshot.modified && entry.modified) &&
      snapshot.modified !== entry.modified;
    const contentChanged = hash !== entry.hash;

    entry.lastCheckedAt = Date.now();
    entry.lastStatus = contentChanged
      ? "changed"
      : dateChanged
        ? "date-only"
        : "unchanged";
    savedCurrentEntry = entry;
    savedCurrentSnapshot = { ...snapshot, hash };

    await writeSavedPages(pages);

    const undismissed =
      (entry.lastStatus === "changed" && entry.dismissedHash !== hash) ||
      (entry.lastStatus === "date-only" &&
        entry.dismissedModified !== snapshot.modified);
    if (undismissed) showSavedPill(entry, savedCurrentSnapshot);
    else removeSavedPill();
  } catch {
    // Storage or hashing unavailable; checking is best-effort.
  }
}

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
