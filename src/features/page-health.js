"use strict";

/**
 * Page Health's floating score card and checklist panel. The checks it renders
 * come from health-checks.js; this file owns the UI state, the score, and
 * mounting the card when the setting is on.
 */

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
        // Metadata rows can carry a whole title or description; hovering or
        // focusing one repeats the value in a tooltip without having to read
        // the wrapped line in the narrow panel.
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
  // The AEM provider and guid stay cached for the life of the page: toggling
  // Page Health back on reuses them instead of downloading the JSON again
  // (saved pages shares the same fetch).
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

