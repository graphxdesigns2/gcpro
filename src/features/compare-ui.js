"use strict";

/**
 * The comparison's interactive layer: the results dock, the difference ruler,
 * pane scroll sync, selection linking, difference tags, annotations, spotlight,
 * and starting or reopening a comparison. The data it works from is built by
 * compare-engine.js and compare-panes.js; the panel shell is compare-panel.js.
 */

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

