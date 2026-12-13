"use strict";

/**
 * "Copy anchor links": adds a copy button inside headings that have an id, and
 * removes it again when switched off. The SVG helper is shared with the other
 * features and lives in content.js.
 */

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
