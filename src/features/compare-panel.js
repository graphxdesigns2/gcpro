"use strict";
/* --------------------------------------------------- comparison panel UI */

/** Sliders icon for the comparison's View menu button. */
const COMPARE_VIEW_ICON = [
  "M4 8h9.6",
  "M18 8h2",
  "M4 16h2.6",
  "M11 16h9",
  "M15.8 5.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z",
  "M8.8 13.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z",
];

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

