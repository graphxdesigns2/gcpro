"use strict";

/**
 * Saved pages: save a page's fingerprint to extension storage, then notice
 * when a later visit differs and show the added, removed and modified blocks.
 * The block diff is shared with the live / preview sync chip, which loads
 * after this file.
 */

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
  for (; j < cols; j += 1) ops.push({ type: "added", block: currentBlocks[j], index: j });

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

