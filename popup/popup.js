"use strict";

/** Keep in sync with DEFAULTS in src/content.js. */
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

const KEYS = Object.keys(DEFAULTS);
const CANADA_ORIGINS = ["*://*.canada.ca/*"];
const ALL_ORIGINS = ["*://*/*"];

const darkWarning = document.getElementById("darkModeWarning");
const darkWarningProceed = document.getElementById("darkModeWarningProceed");
const darkWarningCancel = document.getElementById("darkModeWarningCancel");
const darkInput = document.getElementById("darkMode");

/** The theme restyles WET 4 components, so ask before enabling it. */
function askDarkTheme() {
  if (!darkWarning || typeof darkWarning.showModal !== "function") return false;
  darkWarning.returnValue = "";
  darkWarning.showModal();
  darkWarningProceed?.focus();
  return true;
}

darkWarningProceed?.addEventListener("click", () => darkWarning.close("proceed"));
darkWarningCancel?.addEventListener("click", () => darkWarning.close("cancel"));

// Proceed keeps the switch on. Cancel or Esc leaves the theme off.
darkWarning?.addEventListener("close", async () => {
  if (!darkInput) return;
  if (darkWarning.returnValue !== "proceed") darkInput.checked = false;
  darkWarning.returnValue = "";
  updateStatus();
  await browser.storage.local.set({ darkMode: darkInput.checked });
  refreshAccess();
  darkInput.focus();
});

/** Reflect how many enhancements are switched on. */
function updateStatus() {
  const inputs = KEYS.map((key) => document.getElementById(key)).filter(Boolean);
  const total = inputs.length;
  const active = inputs.filter((input) => input.checked).length;

  const count = document.getElementById("activeCount");
  const totalLabel = document.getElementById("totalCount");
  const fill = document.getElementById("progressFill");
  const bar = document.getElementById("progress");

  if (count) count.textContent = String(active);
  if (totalLabel) totalLabel.textContent = String(total);
  if (fill) fill.style.width = `${total ? (active / total) * 100 : 0}%`;
  if (bar) {
    bar.setAttribute("aria-valuemax", String(total));
    bar.setAttribute("aria-valuenow", String(active));
  }
}

function showVersion() {
  const label = document.getElementById("version");
  if (!label) return;

  try {
    const version = browser.runtime.getManifest().version;
    if (version) label.textContent = `v${version}`;
  } catch {
    // Keep the static fallback when the runtime API is unavailable.
  }
}

async function load() {
  let settings;
  try {
    settings = await browser.storage.local.get(DEFAULTS);
  } catch {
    settings = { ...DEFAULTS };
  }

  for (const key of KEYS) {
    const input = document.getElementById(key);
    if (input) input.checked = Boolean(settings[key]);
  }

  updateStatus();
  refreshAccess();
}

const grantAccess = document.getElementById("grantAccess");
const checkExternal = document.getElementById("checkExternal");

/** Ask the open canada.ca tab to test the links it skipped before. */
async function rescanActiveTab() {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      await browser.tabs.sendMessage(tab.id, { type: "gcpro:rescan-links" });
    }
  } catch {
    // The tab may not run the content script; the next page load will rescan.
  }
}

const reloadCache = document.getElementById("reloadCache");

/** Reload the active tab bypassing the cache, so a changed page loads fresh. */
async function reloadActiveTabBypassingCache() {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    await browser.tabs.reload(tab.id, { bypassCache: true });
    window.close();
  } catch {
    // The tab may not be reloadable; leave the popup open to say so.
  }
}

reloadCache?.addEventListener("click", reloadActiveTabBypassingCache);

/* Saved pages ---------------------------------------------------------------
 * The bookmark button toggles the active page in the saved list (the content
 * script captures and checks fingerprints); the list below shows what was
 * saved and whether it had changed when last visited. */

const SAVED_PAGES_KEY = "savedPages";
const savePageButton = document.getElementById("savePage");
const savedSection = document.getElementById("savedSection");
const savedList = document.getElementById("savedList");
const savedCount = document.getElementById("savedCount");

function savedNormalizeUrl(raw) {
  try {
    const url = new URL(raw);
    url.hash = "";
    url.search = "";
    return url.href;
  } catch {
    return String(raw || "").split(/[?#]/)[0];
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

function savedStatusText(entry) {
  const saved = entry.savedAt
    ? new Date(entry.savedAt).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "";
  if (entry.lastStatus === "changed") return `Changed since saved ${saved}`;
  if (entry.lastStatus === "date-only") {
    return `Republished — content unchanged at last visit`;
  }
  if (entry.lastStatus === "unchanged" && entry.lastCheckedAt) {
    return `Unchanged at last visit`;
  }
  return `Saved ${saved}`;
}

async function renderSavedPages() {
  if (!savedSection || !savedList) return;

  const pages = await readSavedPages();
  const entries = Object.entries(pages).sort(
    (a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0)
  );

  savedSection.hidden = entries.length === 0;
  if (savedCount) {
    savedCount.textContent = entries.length
      ? `${entries.length} saved`
      : "";
  }

  savedList.replaceChildren();
  for (const [key, entry] of entries) {
    const row = document.createElement("li");
    row.className = "saved-row";

    const main = document.createElement("span");
    main.className = "saved-main";
    const title = document.createElement("span");
    title.className = "saved-title";
    title.textContent = entry.title || entry.url || "Saved page";
    title.title = entry.title || "";
    const meta = document.createElement("span");
    meta.className = `saved-meta${
      entry.lastStatus === "changed" ? " is-changed" : ""
    }`;
    meta.textContent = savedStatusText(entry);
    main.append(title, meta);

    const open = document.createElement("button");
    open.type = "button";
    open.className = "saved-open";
    open.textContent = "Open";
    open.setAttribute("aria-label", `Open saved page: ${entry.title || entry.url}`);
    open.addEventListener("click", async () => {
      if (!entry.url) return;
      try {
        await browser.tabs.create({ url: entry.url });
        window.close();
      } catch {
        // Tab creation unavailable; the saved entry stays in the list.
      }
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "saved-remove";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove saved page: ${entry.title || entry.url}`);
    remove.addEventListener("click", async () => {
      const current = await readSavedPages();
      delete current[key];
      try {
        await browser.storage.local.set({ [SAVED_PAGES_KEY]: current });
      } catch {
        // Storage unavailable; the row re-renders from what is stored.
      }
      await renderSavedPages();
      await refreshSaveButton();
    });

    row.append(main, open, remove);
    savedList.append(row);
  }

  return pages;
}

async function refreshSaveButton() {
  if (!savePageButton) return;

  let tab = null;
  try {
    [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }

  const url = tab?.url || "";
  const supported =
    /^https?:\/\/(?:(?:[a-z0-9-]+\.)*canada\.ca|canada-preview\.adobecqms\.net)(?::\d+)?\//i.test(
      url
    );
  savePageButton.disabled = !supported;
  if (!supported) {
    savePageButton.setAttribute("aria-pressed", "false");
    savePageButton.title = "Save pages on canada.ca";
    savePageButton.setAttribute("aria-label", "Save pages on canada.ca");
    return;
  }

  const pages = await readSavedPages();
  const canonical = savedNormalizeUrl(url);
  const saved = Object.values(pages).some(
    (entry) =>
      savedNormalizeUrl(entry.canonicalUrl || entry.url || "") === canonical
  );
  savePageButton.setAttribute("aria-pressed", String(saved));
  savePageButton.title = saved
    ? "Remove this saved page (beta)"
    : "Save this page (beta)";
  savePageButton.setAttribute(
    "aria-label",
    saved ? "Remove this saved page (beta)" : "Save this page (beta)"
  );
}

savePageButton?.addEventListener("click", async () => {
  savePageButton.disabled = true;
  try {
    const [tab] = await browser.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (tab?.id) {
      await browser.tabs.sendMessage(tab.id, { type: "gcpro:save-page" });
    }
  } catch {
    // The tab may not run the content script (not a canada.ca page).
  }
  savePageButton.disabled = false;
  await refreshSaveButton();
  await renderSavedPages();
});

/** Show each access prompt only while the checker is on and its grant is missing. */
async function refreshAccess() {
  const checker = document.getElementById("linkChecker");
  const active = Boolean(checker?.checked);
  let canada = true;
  let all = true;

  if (browser.permissions?.contains) {
    try {
      canada = await browser.permissions.contains({ origins: CANADA_ORIGINS });
      all = await browser.permissions.contains({ origins: ALL_ORIGINS });
    } catch {
      canada = true;
      all = true;
    }
  }

  // All-sites access also covers canada.ca, so either grant hides its row.
  if (grantAccess) grantAccess.hidden = !active || canada || all;
  if (checkExternal) checkExternal.hidden = !active || all;
}

grantAccess?.addEventListener("click", async () => {
  if (!browser.permissions?.request) return;
  grantAccess.disabled = true;
  try {
    await browser.permissions.request({ origins: CANADA_ORIGINS });
  } catch {
    // A dismissed prompt leaves the checker working on the current site.
  } finally {
    grantAccess.disabled = false;
    refreshAccess();
    rescanActiveTab();
  }
});

checkExternal?.addEventListener("click", async () => {
  if (!browser.permissions?.request) return;
  checkExternal.disabled = true;
  try {
    await browser.permissions.request({ origins: ALL_ORIGINS });
  } catch {
    // A dismissed prompt leaves external links counted as skipped.
  } finally {
    checkExternal.disabled = false;
    refreshAccess();
    rescanActiveTab();
  }
});

document.addEventListener("change", async (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !KEYS.includes(input.id)) return;

  // Dark theme changes the page's WET 4 styling, so make the user acknowledge
  // that before the setting is saved. Esc closes the dialog and leaves it off.
  if (input.id === "darkMode" && input.checked && askDarkTheme()) {
    updateStatus();
    return;
  }

  // Ask while the click still counts as a user gesture. Firefox treats host
  // permissions as optional, and without this access a request to another
  // canada.ca subdomain is blocked by CORS and looks like a dead link. The
  // checker is meant to cover the page's external links too, so both grants
  // are requested together and the user answers one prompt.
  let request = null;
  if (
    input.id === "linkChecker" &&
    input.checked &&
    browser.permissions?.request
  ) {
    request = browser.permissions
      .request({ origins: [...CANADA_ORIGINS, ...ALL_ORIGINS] })
      .catch(() => false);
  }

  await browser.storage.local.set({ [input.id]: input.checked });
  updateStatus();
  await request;
  refreshAccess();
  if (input.id === "linkChecker" && input.checked) rescanActiveTab();
});

/* In-popup tour ----------------------------------------------------------- */

const FEATURE_COPY = {
  dateAtTop:
    "Brings the \"Date modified\" line to the top of the page, so you can see it at a glance. The date itself doesn't change — it just moves from the bottom of the page to where you can't miss it.",
  redFootnotes:
    "Highlights footnote markers in red, both in the body and beside each note, so they stand out instead of blending in with the content.",
  anchorLinks:
    "Adds a link button next to every content heading that has an anchor. Clicking it copies that heading's anchor link to your clipboard.",
  darkMode:
    "Gives canada.ca pages a dark colour scheme for lower-light reading. A confirmation prompt appears before it applies because the theme overrides WET 4 styling and the Page health enhancement may report false positives.",
  backToTop:
    "As you scroll down, a back-to-top button appears in the right corner of your screen. Clicking it jumps back to the start and puts focus on the title.",
  environmentSwitcher:
    "Adds a movable Live / Preview bar that stays on screen. It shows which environment you are viewing and can switch between the two.",
  linkChecker:
    "Checks every link on the page and flags any that are broken, with a status badge that reports the results and a list you can open for details. A permission prompt appears when you switch it on, so links to other domains can be checked as well.",
  pageHealth:
    "Grades the page across metadata, structure, accessibility and content checks, then shows the result as a percentage badge. Open it for a checklist grouped by area; clicking an item jumps to the matching element on the page and highlights it.",
  unpublishedChanges:
    "Shows a status chip at the top-left of live and preview pages: green when preview matches the published page, amber when preview has edits that are not live yet (hover for both dates). It compares the preview and live modified dates from jcr:content.json. Preview only updates when someone activates to preview, so edits that exist only on the author server do not appear.",
};

let infoTipEl = null;
let infoPinnedFor = null;

function hideInfoTip() {
  if (infoTipEl) infoTipEl.hidden = true;
  infoPinnedFor = null;
}

function showInfoTip(btn) {
  if (!infoTipEl || !btn?.dataset?.tip) return;
  infoTipEl.textContent = btn.dataset.tip;
  infoTipEl.hidden = false;
  const rect = btn.getBoundingClientRect();
  const tipWidth = infoTipEl.offsetWidth;
  const tipHeight = infoTipEl.offsetHeight;
  const left = Math.max(
    8,
    Math.min(
      rect.left + rect.width / 2 - tipWidth / 2,
      window.innerWidth - tipWidth - 8
    )
  );
  infoTipEl.style.left = `${left}px`;
  infoTipEl.style.top =
    rect.top > tipHeight + 16
      ? `${rect.top - tipHeight - 8}px`
      : `${rect.bottom + 8}px`;
}

/**
 * Circled-i buttons beside each enhancement switch. Hovering, focusing or
 * clicking one shows the feature's tour description in a floating tip;
 * clicking inside the row label must not flip the switch itself.
 */
function initInfoButtons() {
  infoTipEl = document.createElement("div");
  infoTipEl.className = "info-tip";
  infoTipEl.setAttribute("role", "tooltip");
  infoTipEl.hidden = true;
  document.body.append(infoTipEl);

  for (const row of document.querySelectorAll(".list .row")) {
    const input = row.querySelector("input");
    const tip = FEATURE_COPY[input?.id];
    if (!tip) continue;

    const name = (row.querySelector(".name")?.textContent || "")
      .replace(/\s*BETA\s*$/i, "")
      .trim();
    const btn = document.createElement("span");
    btn.className = "info-btn";
    btn.tabIndex = 0;
    btn.setAttribute("role", "button");
    btn.dataset.tip = tip;
    btn.setAttribute("aria-label", `About ${name}: ${tip}`);
    btn.textContent = "i";
    row.insertBefore(btn, input);

    btn.addEventListener("mouseenter", () => showInfoTip(btn));
    btn.addEventListener("focus", () => showInfoTip(btn));
    btn.addEventListener("mouseleave", () => {
      if (infoPinnedFor !== btn) hideInfoTip();
    });
    btn.addEventListener("blur", () => {
      if (infoPinnedFor !== btn) hideInfoTip();
    });
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (infoPinnedFor === btn) hideInfoTip();
      else {
        infoPinnedFor = btn;
        showInfoTip(btn);
      }
    });
    btn.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        btn.click();
      } else if (event.key === "Escape") {
        hideInfoTip();
      }
    });
  }

  window.addEventListener("resize", hideInfoTip);
  window.addEventListener("scroll", hideInfoTip, { capture: true, passive: true });
}

const tourStart = document.getElementById("tourStart");
const tourScrim = document.getElementById("tourScrim");
const tourShade = document.getElementById("tourShade");
const tourShadePath = document.getElementById("tourShadePath");
const tourSpot = document.getElementById("tourSpot");
const tourCard = document.getElementById("tourCard");
const tourStepLabel = document.getElementById("tourStep");
const tourExit = document.getElementById("tourExit");
const tourIcon = document.getElementById("tourIcon");
const tourTitle = document.getElementById("tourTitle");
const tourCopy = document.getElementById("tourCopy");
const tourDots = document.getElementById("tourDots");
const tourBack = document.getElementById("tourBack");
const tourNext = document.getElementById("tourNext");

let tourSteps = [];
let tourIndex = -1;

function tourIconNode(id) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(NS, "use");
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
}

function iconOf(element) {
  return element?.querySelector("use")?.getAttribute("href")?.slice(1) || "i-book";
}

/** Build the tour in popup order. */
function buildTourSteps() {
  const steps = [
    {
      center: true,
      icon: "i-book",
      title: "Welcome to GCPro",
      copy:
        "GCPro is an unofficial Firefox extension that makes canada.ca pages easier to read and work with. It adds optional improvements on top of the site — the published page stays untouched, and every enhancement can be switched on or off.",
    },
    {
      el: document.getElementById("savePage"),
      icon: "i-bookmark",
      title: "Save this page",
      copy:
        "Keeps a snapshot of the page. When you come back, a pill tells you if it changed — view the added, removed and modified blocks, or dismiss it until the next change. Saved pages are listed at the bottom of the popup.",
    },
    {
      el: document.getElementById("reloadCache"),
      icon: "i-reload",
      title: "Reload bypassing cache",
      copy:
        "Reloads the current page fresh from the server, ignoring the browser cache — handy when a page looks stale or preview changes are not showing.",
    },
    {
      el: document.querySelector(".hero"),
      icon: "i-compare",
      title: "Compare EN / FR",
      copy:
        "Opens the page and its other language version in a split view. The two sides scroll together, and an issues panel summarises the differences.",
    },
  ];

  for (const row of document.querySelectorAll(".list .row")) {
    const input = row.querySelector("input");
    const name = row.querySelector(".name")?.textContent;
    if (!input || !name) continue;
    steps.push({
      el: row,
      icon: iconOf(row),
      title: name,
      copy: FEATURE_COPY[input.id] || "",
    });
  }

  steps.push({
    el: document.querySelector(".foot"),
    icon: "i-help",
    title: "Bug reporting",
    copy:
      "Spotted something wrong, or have a feature in mind? The footer shows where to report it. Include the page address and what went wrong, or describe the feature you'd like added.",
  });

  steps.push({
    center: true,
    icon: "i-book",
    title: "That's it",
    copy:
      "You've seen all of GCPro. Open this tour again any time, and switch enhancements on or off as you need them.",
  });

  return steps.filter((step) => step.center || Boolean(step.el));
}

function targetOf(step) {
  return step?.el || null;
}

/** Scroll a target into view only when the card would otherwise hide it. */
function revealTarget(step) {
  const target = targetOf(step);
  if (!target) return;
  const rect = target.getBoundingClientRect();
  if (rect.top < 8 || rect.bottom > window.innerHeight - 8) {
    target.scrollIntoView({ block: "center", behavior: "auto" });
  }
}

/** Blur and dim everything except an optional target cut-out. */
function setShade(hole) {
  if (!tourShade) return;
  tourShade.hidden = false;

  if (!hole) {
    tourShade.style.clipPath = "";
    tourShadePath?.setAttribute("d", "");
    return;
  }

  const width = window.innerWidth;
  const height = window.innerHeight;
  const x1 = Math.max(0, Math.min(width, hole.left));
  const y1 = Math.max(0, Math.min(height, hole.top));
  const x2 = Math.max(0, Math.min(width, hole.right));
  const y2 = Math.max(0, Math.min(height, hole.bottom));

  if (x2 - x1 < 1 || y2 - y1 < 1) {
    tourShade.style.clipPath = "";
    tourShadePath?.setAttribute("d", "");
    return;
  }

  tourShadePath?.setAttribute(
    "d",
    `M0 0H${width}V${height}H0Z M${x1} ${y1}H${x2}V${y2}H${x1}Z`
  );
  tourShade.style.clipPath = "url(#tourShadeClip)";
}

function positionTour() {
  const step = tourSteps[tourIndex];
  if (!step) return;

  const width = tourCard.offsetWidth || 300;
  const height = tourCard.offsetHeight || 150;

  // The intro is a plain welcome card: no spotlight, centred in the popup.
  if (step.center) {
    const margin = 8;
    tourSpot.hidden = true;
    setShade(null);
    tourCard.style.left = `${Math.max(margin, (window.innerWidth - width) / 2)}px`;
    tourCard.style.top = `${Math.max(margin, (window.innerHeight - height) / 2)}px`;
    return;
  }

  const target = targetOf(step);
  if (!target) return;

  const rect = target.getBoundingClientRect();
  // Header buttons are small; a tight ring makes it clear which one is meant.
  const isHeaderButton =
    target.id === "savePage" || target.id === "reloadCache";
  const pad = isHeaderButton ? 4 : 6;
  const top = Math.max(4, rect.top - pad);
  const left = Math.max(4, rect.left - pad);
  const right = Math.min(window.innerWidth - 4, rect.right + pad);
  const bottom = Math.min(window.innerHeight - 4, rect.bottom + pad);
  // The header steps sit at the very top; below + height would overflow and
  // overlap the button, so the card is anchored under the header row instead.
  const underHeader = rect.top < 70;

  if (right - left >= 4 && bottom - top >= 4) {
    tourSpot.hidden = false;
    tourSpot.style.top = `${top}px`;
    tourSpot.style.left = `${left}px`;
    tourSpot.style.width = `${right - left}px`;
    tourSpot.style.height = `${bottom - top}px`;
    setShade({ top, left, right, bottom });
  } else {
    tourSpot.hidden = true;
    setShade(null);
  }

  const margin = 8;
  const gap = 10;
  const below = rect.bottom + gap;
  const above = rect.top - gap - height;

  let cardTop;
  if (underHeader) {
    const headBottom =
      target.closest(".head")?.getBoundingClientRect().bottom ?? rect.bottom;
    cardTop = Math.min(
      Math.max(margin, headBottom + gap),
      Math.max(margin, window.innerHeight - height - margin)
    );
  } else if (below + height <= window.innerHeight - margin) cardTop = below;
  else if (above >= margin) cardTop = above;
  else cardTop = Math.max(margin, window.innerHeight - height - margin);

  const cardLeft = Math.max(
    margin,
    Math.min(rect.left, window.innerWidth - width - margin)
  );

  tourCard.style.top = `${cardTop}px`;
  tourCard.style.left = `${cardLeft}px`;
}

function showTourStep(index) {
  if (!tourSteps.length) return;
  tourIndex = Math.max(0, Math.min(index, tourSteps.length - 1));
  const step = tourSteps[tourIndex];

  tourStepLabel.textContent = `Step ${tourIndex + 1} of ${tourSteps.length}`;
  tourTitle.textContent = step.title;
  tourCopy.textContent = step.copy;
  tourIcon.replaceChildren(tourIconNode(step.icon));
  tourBack.disabled = tourIndex === 0;
  tourNext.textContent = tourIndex === tourSteps.length - 1 ? "Done" : "Next";
  [...tourDots.children].forEach((dot, dotIndex) => {
    dot.classList.toggle("is-on", dotIndex <= tourIndex);
    dot.classList.toggle("is-current", dotIndex === tourIndex);
  });

  revealTarget(step);
  positionTour();
  requestAnimationFrame(positionTour);
}

function startTour() {
  tourSteps = buildTourSteps();
  if (!tourSteps.length) return;

  tourDots.replaceChildren(
    ...tourSteps.map(() => {
      const dot = document.createElement("span");
      dot.className = "tour-dot";
      return dot;
    })
  );

  // The header buttons stay visible: the Save and Reload steps spotlight
  // them, and the scrim already blocks clicks while the tour runs.
  tourScrim.hidden = false;
  tourCard.hidden = false;
  showTourStep(0);
  tourNext.focus();
}

function endTour(restoreFocus = true) {
  tourSteps = [];
  tourIndex = -1;
  tourStart.hidden = false;
  tourScrim.hidden = true;
  tourShade.hidden = true;
  tourShade.style.clipPath = "";
  tourShadePath?.setAttribute("d", "");
  tourSpot.hidden = true;
  tourCard.hidden = true;
  if (restoreFocus) tourStart.focus();
}

tourStart?.addEventListener("click", startTour);
tourExit?.addEventListener("click", () => endTour());
tourScrim?.addEventListener("click", () => endTour());
tourBack?.addEventListener("click", () => {
  if (tourIndex > 0) showTourStep(tourIndex - 1);
});
tourNext?.addEventListener("click", () => {
  if (tourIndex < 0) return;
  if (tourIndex === tourSteps.length - 1) endTour();
  else showTourStep(tourIndex + 1);
});
window.addEventListener("scroll", positionTour, { passive: true });
window.addEventListener("resize", positionTour);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && tourIndex >= 0) endTour();
  if (event.key !== "Tab" || tourIndex < 0) return;

  const focusable = [...tourCard.querySelectorAll("button:not([disabled])")];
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
});

const compareButton = document.getElementById("compare");
const compareError = document.getElementById("compareError");

compareButton?.addEventListener("click", async () => {
  if (compareError) compareError.hidden = true;
  compareButton.disabled = true;

  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("No active tab");
    await browser.tabs.sendMessage(tab.id, { type: "gcpro:compare" });
    window.close();
  } catch {
    compareButton.disabled = false;
    if (compareError) compareError.hidden = false;
  }
});

showVersion();
initInfoButtons();
load();
refreshSaveButton();
renderSavedPages();
