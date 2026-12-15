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

  // Walk with the root's own document: the sync chip outlines documents
  // parsed by DOMParser, and a TreeWalker from another document may not
  // traverse them in Firefox.
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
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

/**
 * Shared by the environment switcher, the link checker and the sync chip:
 * the preview host and how to recognise it. The reveal helpers open
 * collapsed boxes so a flagged link or health target can be seen; both the
 * link checker and Page Health use them.
 */

const ENV_PREVIEW_HOST = "canada-preview.adobecqms.net";

/** Whether the current host is the preview site. */
function isEnvPreviewHost(host) {
  return host === ENV_PREVIEW_HOST;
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
