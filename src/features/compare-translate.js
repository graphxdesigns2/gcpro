"use strict";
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

