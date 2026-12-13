"use strict";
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

