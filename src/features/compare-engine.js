"use strict";
/* ------------------------------------------------------- EN / FR comparison */

/**
 * The comparison shows the page and its other language version side by side
 * and lists what differs in a dock at the bottom. It compares things that do
 * not change with translation: dates, document structure, document counts,
 * shared file names, and the section outline. It deliberately does not diff
 * the words themselves.
 */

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
 * How well an outline alignment fits: every paired section scores by its
 * heading level and the blocks its subtree holds, and every section left
 * unmatched costs a gap. Comparing this total lets a reading-order alignment
 * replace the tree when the tree paired the wrong headings.
 */
function outlineAlignmentScore(entries, context) {
  let total = 0;
  for (const entry of entries) {
    if (entry.current == null || entry.other == null) {
      total += OUTLINE_GAP;
      continue;
    }
    total += outlineMatchScore(
      context.currentOutline[entry.current],
      context.otherOutline[entry.other],
      context.currentSubtree[entry.current],
      context.otherSubtree[entry.other]
    );
  }
  return total;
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

  // One page may flatten a subsection into its parent's sibling group, or nest
  // a sibling under the section it follows. The tree walk then pairs the
  // parent with its own child's counterpart, because the parent's subtree has
  // taken on the child's shape, and the rest is reported as sections that
  // exist on only one page. A plain reading-order alignment keeps each nested
  // heading beside its translated counterpart, so the difference shows up as
  // a heading level (or not at all) while the blocks still compare.
  const flatNodes = (outline) =>
    outline.map((section, index) => ({
      index,
      level: section.level,
      children: [],
    }));
  const flat = alignSiblingSections(
    flatNodes(currentOutline),
    flatNodes(otherOutline),
    context
  );

  return outlineAlignmentScore(flat, context) >
    outlineAlignmentScore(entries, context)
    ? flat
    : entries;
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

const blockTokenCache = new WeakMap();
const blockTokenSetCache = new WeakMap();

function blockTokens(node) {
  const cached = blockTokenCache.get(node);
  if (cached) return cached;
  const text =
    node.tagName === "IMG" ? node.getAttribute("alt") || "" : node.textContent || "";
  const tokens = textTokens(text);
  blockTokenCache.set(node, tokens);
  return tokens;
}

/** A block's tokens as a set, built once per block and reused by every pair. */
function blockTokenSet(node) {
  let set = blockTokenSetCache.get(node);
  if (!set) {
    set = new Set(blockTokens(node));
    blockTokenSetCache.set(node, set);
  }
  return set;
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
  return setSimilarity(new Set(left), new Set(right));
}

/**
 * The same score from two token sets that the caller already built, so a
 * large alignment can build each block's set once instead of once per pair.
 */
function setSimilarity(a, b) {
  if (!a.size || !b.size) return 0;

  // Walk the smaller set; the score is symmetric.
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const token of small) if (large.has(token)) shared += 1;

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

/**
 * Above this many block pairs, a section is aligned inside a diagonal band
 * instead of a full matrix. A flat page of 4,000 blocks would otherwise score
 * all 16 million pairs and hold a 128 MB score matrix. Translated pages keep
 * their wording in the same order, so the best path stays near the diagonal,
 * and a band a few hundred blocks wide costs a small fraction of the full
 * matrix while giving the same answer for every ordinary shape.
 */
const ALIGN_EXACT_LIMIT = 1000 * 1000;
const ALIGN_BAND_MIN = 192;
const ALIGN_BAND_MAX = 1024;

function alignmentBand(rows, columns) {
  // A page that gained a run of blocks at one end needs a band at least that
  // wide to follow the path, so widen with the difference in block counts.
  const imbalance = Math.abs(rows - columns);
  return Math.max(ALIGN_BAND_MIN, Math.min(ALIGN_BAND_MAX, imbalance + 64));
}

/**
 * The same scoring as the full-matrix alignment below, restricted to cells
 * near the diagonal between the two block lists. Directions are kept per row
 * so the path can be walked back without storing the whole score matrix.
 */
function alignBlocksBanded(rows, columns, pairScore) {
  const half = alignmentBand(rows, columns);
  const epsilon = 1e-9;
  // Traceback steps, in the order the full alignment prefers on a tie.
  const UP = 1;
  const LEFT = 2;
  const PAIR = 3;

  const lo = new Int32Array(rows + 1);
  const hi = new Int32Array(rows + 1);
  for (let i = 0; i <= rows; i += 1) {
    const center = Math.round((i * columns) / rows);
    lo[i] = Math.max(0, center - half);
    hi[i] = Math.min(columns, center + half);
  }

  const dirs = new Array(rows + 1);
  let prev = new Float64Array(hi[0] - lo[0] + 1);
  for (let j = lo[0]; j <= hi[0]; j += 1) prev[j - lo[0]] = j * BLOCK_GAP;

  for (let i = 1; i <= rows; i += 1) {
    const rowLo = lo[i];
    const rowHi = hi[i];
    const row = new Float64Array(rowHi - rowLo + 1);
    const dir = new Uint8Array(rowHi - rowLo + 1);
    const prevLo = lo[i - 1];
    const prevHi = hi[i - 1];

    for (let j = rowLo; j <= rowHi; j += 1) {
      let pair = -Infinity;
      if (j > 0 && j - 1 >= prevLo && j - 1 <= prevHi) {
        pair = prev[j - 1 - prevLo] + pairScore(i, j);
      }
      let up = -Infinity;
      if (j >= prevLo && j <= prevHi) up = prev[j - prevLo] + BLOCK_GAP;
      let left = -Infinity;
      if (j - 1 >= rowLo) left = row[j - 1 - rowLo] + BLOCK_GAP;

      const best = Math.max(pair, up, left);
      let choice = PAIR;
      if (up > -Infinity && Math.abs(best - up) < epsilon) choice = UP;
      else if (left > -Infinity && Math.abs(best - left) < epsilon) choice = LEFT;

      row[j - rowLo] = best;
      dir[j - rowLo] = choice;
    }

    dirs[i] = dir;
    prev = row;
  }

  const pairs = [];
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

    const choice = dirs[i][j - lo[i]];
    if (choice === UP) {
      i -= 1;
      pairs.push({ current: i, other: null });
    } else if (choice === LEFT) {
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

function alignBlocks(currentBlocks, otherBlocks, options = {}) {
  const rows = currentBlocks.length;
  const columns = otherBlocks.length;
  const pairs = [];

  if (!rows || !columns) {
    for (let i = 0; i < rows; i += 1) pairs.push({ current: i, other: null });
    for (let j = 0; j < columns; j += 1) pairs.push({ current: null, other: j });
    return pairs;
  }

  const currentSets = currentBlocks.map(blockTokenSet);
  const otherSets = otherBlocks.map(blockTokenSet);
  const currentKinds = currentBlocks.map(blockKind);
  const otherKinds = otherBlocks.map(blockKind);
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
    if (currentKinds[i - 1] !== otherKinds[j - 1]) return -100;
    // Same-tag blocks pair by default; shared wording only moves the gaps to
    // the blocks that really differ.
    let score = 2 + 2 * setSimilarity(currentSets[i - 1], otherSets[j - 1]);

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

  if (rows * columns > ALIGN_EXACT_LIMIT) {
    return alignBlocksBanded(rows, columns, pairScore);
  }

  const width = columns + 1;
  const scores = new Float64Array((rows + 1) * width);
  const at = (i, j) => i * width + j;

  for (let i = 1; i <= rows; i += 1) scores[at(i, 0)] = i * BLOCK_GAP;
  for (let j = 1; j <= columns; j += 1) scores[at(0, j)] = j * BLOCK_GAP;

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

  const unique = blockTokenSet(node);
  for (const other of blocks) {
    if (!other || other === node) continue;
    const otherTokens = blockTokens(other);
    if (otherTokens.length < tokens.length) continue;

    const pool = blockTokenSet(other);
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

