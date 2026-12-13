"use strict";

/**
 * Page Health's page audit: metadata, structure, accessibility, bilingual and
 * content checks, each returning the checks the panel renders. Everything here
 * reads the page and returns plain data; the panel and score live in
 * page-health.js. Shared helpers (pageLang, blockOwnText) and the AEM provider
 * state are defined in content.js and resolved when a scan runs.
 */

const HEALTH_GENERIC_LINK =
  /^(click here|here|read more|more|learn more|this link|link|cliquez ici|ici|en savoir plus|lire la suite|plus)$/i;

const HEALTH_NEW_TAB_WARNING =
  /(new (window|tab)|opens in|nouvelle fenêtre|nouvel onglet|s'ouvre dans)/i;

/** The extension's own controls, ignored by every page scan. */
const HEALTH_OWN = ".gcpro-health, .gcpro-linkcheck, .gcpro-compare, .gcpro-env";

function healthLabels() {
  return {
    title: "Page health",
    healthy: (score) => `${score}% healthy`,
    summary: (passed, total) => `${passed} of ${total} checks passed`,
    attention: (count) => `${count} to review`,
    close: "Close",
    groups: {
      metadata: "Metadata",
      structure: "Structure",
      accessibility: "Accessibility",
      bilingual: "Bilingual",
      content: "Content",
    },
    status: { pass: "Pass", warn: "Review", fail: "Fix" },
    checks: {
      title: "Page title",
      titleMissing: "The page has no title.",
      titleTooLong: (n) => `The title is ${n} characters; aim for 60 or fewer.`,
      titleOk: (value) => value,
      description: "Meta description",
      descriptionMissing:
        "No meta description. Search engines will invent one.",
      descriptionOk: (value) => value,
      descriptionLength: "Meta description length",
      descriptionLengthNone: "No description to measure.",
      descriptionLengthOk: (n) =>
        `${n} characters; within the 130-character limit.`,
      descriptionLengthLong: (n) =>
        `${n} characters; shorten to 130 or fewer.`,
      keywords: "Meta keywords",
      keywordsMissing:
        "No meta keywords. Add a few terms that describe the page.",
      keywordsOk: (value) => value,
      keywordsTooLong: (n) =>
        `${n} characters; AEM allows 400 or fewer.`,
      provider: "Content provider",
      providerMissing:
        "No content provider. Add the organisation that publishes the page (dcterms.creator).",
      providerOk: (value) => value,
      lang: "Page language",
      langMissing: "The <html> element has no lang attribute.",
      langOk: (code) => `lang="${code}"`,
      langUnexpected: (code) => `lang="${code}" is not English or French.`,
      h1: "One main heading",
      h1Ok: "One H1.",
      h1None: "No H1 on the page.",
      h1Many: (n) => `${n} H1 headings; use one.`,
      headingOrder: "Heading order",
      headingOrderOk: "No skipped levels.",
      headingOrderSkip: (from, to) => `Jumps from H${from} to H${to}.`,
      emptyHeading: "Empty headings",
      emptyHeadingNone: "Every heading has text.",
      emptyHeadingSome: (n) => `${n} heading${n === 1 ? "" : "s"} without text.`,
      duplicateIds: "Duplicate IDs",
      duplicateIdsNone: "Every id is unique.",
      duplicateIdsSome: (n, id) =>
        `${n} duplicate id${n === 1 ? "" : "s"} (for example #${id}).`,
      imageAlt: "Image alt text",
      imageAltNone: "Every image has alt text.",
      imageAltSome: (n) =>
        `${n} image${n === 1 ? "" : "s"} without an alt attribute.`,
      linkText: "Link text",
      linkTextNone: "Every link has an accessible name.",
      linkTextSome: (n) =>
        `${n} link${n === 1 ? "" : "s"} with no text or label.`,
      genericLink: "Generic link text",
      genericLinkNone: "No generic link text.",
      genericLinkSome: (n) =>
        `${n} link${n === 1 ? "" : "s"} ${n === 1 ? "says" : "say"} "click here" or similar.`,
      tableCaption: "Table captions",
      tableCaptionNone: "Every data table has a caption.",
      tableCaptionSome: (n) =>
        `${n} data table${n === 1 ? "" : "s"} without a caption.`,
      tableHeaders: "Table headers",
      tableHeadersNone: "Every data table has header cells.",
      tableHeadersSome: (n) =>
        `${n} table${n === 1 ? "" : "s"} without header cells.`,
      tableScope: "Table header scope",
      tableScopeNone: "Every header cell in simple tables declares a valid scope.",
      tableScopeSome: (n) =>
        `${n} table header${n === 1 ? "" : "s"} without a valid scope.`,
      tableComplex: "Complex table associations",
      tableComplexNone:
        "Every complex table links its cells to headers with ids.",
      tableComplexSome: (n) =>
        `${n} complex table${n === 1 ? "" : "s"} without full id/headers associations.`,
      tableStructure: "Table structure",
      tableStructureNone: "No problems in the structure of any table.",
      tableStructureSome: (n, kinds) =>
        `${n} table${n === 1 ? "" : "s"} with structural problems (${kinds}).`,
      contrast: "Text colour contrast",
      contrastNone: "No low-contrast text found.",
      contrastSome: (n) =>
        `${n} text element${n === 1 ? "" : "s"} below the WCAG AA contrast ratio.`,
      otherLang: "Other language link",
      otherLangOk: (code) => `Links to the ${code} version.`,
      otherLangMissing: "No link to the other language version.",
      headingStyle: "Heading and title style",
      headingStyleNone: "No title case, ALL CAPS or trailing punctuation.",
      headingStyleSome: (n) =>
        `${n} title or heading${n === 1 ? "" : "s"} ${
          n === 1 ? "uses" : "use"
        } title case, ALL CAPS or ${n === 1 ? "ends" : "end"} with punctuation.`,
      linkQuality: "Link text quality",
      linkQualityNone: "Link text is descriptive and distinct.",
      linkQualitySome: (count, raw, repeated) => {
        const parts = [];
        if (raw) parts.push(`${raw} with a raw URL`);
        if (repeated) parts.push(`${repeated} repeated for different pages`);
        return `${count} link${count === 1 ? "" : "s"}: ${parts.join(", ")}.`;
      },
      pdfLabel: "File links labelled",
      pdfLabelNone: "Every PDF or Office file link says its format or size.",
      pdfLabelSome: (n) =>
        `${n} file link${n === 1 ? "" : "s"} without a format or size.`,
      acronyms: "Acronyms spelled out",
      acronymsNone: "Every acronym is spelled out at first use.",
      acronymsSome: (n, list) =>
        `${n} acronym${n === 1 ? "" : "s"} used before being spelled out: ${list}.`,
      newTab: "New-tab links warned",
      newTabNone: "Every new-tab link warns the reader.",
      newTabSome: (n) =>
        `${n} link${n === 1 ? "" : "s"} open${n === 1 ? "s" : ""} in a new tab without a warning.`,
    },
  };
}

function healthScope() {
  return document.querySelector("main") || document.body;
}

function healthIsOwn(node) {
  return Boolean(node.closest?.(HEALTH_OWN));
}

function healthText(element) {
  return (element?.textContent || "").replace(/\s+/g, " ").trim();
}

function healthShort(value, limit = 90) {
  const text = String(value).replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/**
 * A short label for one element in a check's target list: its text, an image's
 * filename, a heading's level, or its id when there is nothing to read.
 */
function healthTargetLabel(target, limit = 80) {
  if (!target) return "";

  const tag = target.tagName.toLowerCase();
  const short = (value) => healthShort(value, limit);

  if (tag === "img") {
    const alt = (target.getAttribute("alt") || "").trim();
    const src = (target.getAttribute("src") || "")
      .split(/[?#]/)[0]
      .split("/")
      .pop();
    return short(alt || src || "Image");
  }

  if (tag === "table") {
    const rows = target.querySelectorAll("tr").length;
    return short(`Table, ${rows} row${rows === 1 ? "" : "s"}`);
  }

  const text =
    healthText(target) || (target.getAttribute("aria-label") || "").trim();
  if (text) return short(text);

  if (tag === "a") {
    const href = target.getAttribute("href") || "";
    try {
      return short(new URL(href, location.href).pathname || href || "Link");
    } catch {
      return short(href || "Link");
    }
  }

  if (/^h[1-6]$/.test(tag)) return `${tag.toUpperCase()} heading`;
  if (target.id) return short(`#${target.id}`);
  return short(tag);
}

/** The name a screen reader would announce for a link. */
function healthAccessibleName(anchor) {
  const text = healthText(anchor);
  if (text) return text;
  const aria = (anchor.getAttribute("aria-label") || "").trim();
  if (aria) return aria;
  const image = anchor.querySelector("img[alt]");
  if (image && image.getAttribute("alt").trim()) {
    return image.getAttribute("alt").trim();
  }
  return (anchor.getAttribute("title") || "").trim();
}

function healthDuplicateIds(scope) {
  const seen = new Set();
  const elements = [];
  let count = 0;
  let first = null;
  let id = "";

  for (const element of scope.querySelectorAll("[id]")) {
    if (!element.id) continue;
    if (seen.has(element.id)) {
      count += 1;
      elements.push(element);
      if (!first) {
        first = element;
        id = element.id;
      }
    } else {
      seen.add(element.id);
    }
  }

  return { count, first, id, elements };
}

function healthHeadingSkip(scope) {
  let previous = 1;

  for (const heading of scope.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (healthIsOwn(heading)) continue;
    const level = Number(heading.tagName[1]);
    if (previous && level > previous + 1) {
      return { from: previous, to: level, target: heading };
    }
    previous = level;
  }

  return null;
}

function healthEmptyHeadings(scope) {
  return [...scope.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter(
    (heading) => {
      if (healthIsOwn(heading)) return false;
      if (healthText(heading)) return false;
      const image = heading.querySelector("img[alt]");
      return !(image && image.getAttribute("alt").trim());
    }
  );
}

function healthImagesWithoutAlt(scope) {
  return [...scope.querySelectorAll("img")].filter(
    (image) => !healthIsOwn(image) && !image.hasAttribute("alt")
  );
}

function healthLinksWithoutName(scope) {
  return [...scope.querySelectorAll("a[href]")].filter(
    (anchor) => !healthIsOwn(anchor) && !healthAccessibleName(anchor)
  );
}

function healthGenericLinks(scope) {
  return [...scope.querySelectorAll("a[href]")].filter((anchor) => {
    if (healthIsOwn(anchor)) return false;
    const aria = (anchor.getAttribute("aria-label") || "").trim();
    if (aria && !HEALTH_GENERIC_LINK.test(aria)) return false;
    return HEALTH_GENERIC_LINK.test(
      healthText(anchor).replace(/[.!?]+$/, "")
    );
  });
}

/**
 * One table laid out as a grid: its caption, header cells and rows, where
 * each cell lands once spans are resolved, and whether the table is complex.
 * A table is complex when a cell spans rows or columns or when more than one
 * row heads the data; simple tables head themselves with `scope`, complex
 * ones need `id`/`headers` associations, so the checks below judge each kind
 * by its own rules instead of demanding scope everywhere.
 */
function healthTableModels(scope) {
  const spanOf = (cell, attribute) => {
    const value = parseInt(cell.getAttribute(attribute), 10);
    return Number.isFinite(value) && value > 0 ? value : 1;
  };

  return [...scope.querySelectorAll("table")]
    .filter((table) => !healthIsOwn(table))
    .map((table) => {
      const own = (nodes) =>
        [...nodes].filter(
          (node) => node.closest("table") === table && !healthIsOwn(node)
        );

      const captions = [...table.children].filter(
        (child) => child.tagName === "CAPTION" && !healthIsOwn(child)
      );
      const caption = captions[0] || null;
      const ariaName =
        (table.getAttribute("aria-label") || "").trim() ||
        (table.getAttribute("aria-labelledby") || "")
          .split(/\s+/)
          .map((id) => healthText(document.getElementById(id)))
          .filter(Boolean)
          .join(" ");

      const rows = own(table.querySelectorAll("tr"));
      const cellsByRow = rows.map((row) =>
        own(row.querySelectorAll(":scope > th, :scope > td"))
      );
      const headerCells = own(table.querySelectorAll("th"));
      const dataCells = own(table.querySelectorAll("td"));
      const allCells = [...headerCells, ...dataCells];

      let leadingHeaderRows = 0;
      for (const cells of cellsByRow) {
        if (cells.length && cells.every((cell) => cell.tagName === "TH")) {
          leadingHeaderRows += 1;
        } else break;
      }
      const theadRows = own(table.querySelectorAll("thead tr")).length;
      const headerRowCount = Math.max(leadingHeaderRows, theadRows);
      const hasSpans = allCells.some(
        (cell) => spanOf(cell, "colspan") > 1 || spanOf(cell, "rowspan") > 1
      );
      const complex = hasSpans || headerRowCount > 1;

      // Place every cell on the grid, carrying row spans down, and note where
      // the authoring disagrees with the grid: cells landing on top of a
      // carried span, spans running past the last row, and rows left short.
      const kinds = new Set();
      const placement = new Map();
      const occupied = new Set();
      let width = 0;

      cellsByRow.forEach((cells, rowIndex) => {
        let column = 0;
        for (const cell of cells) {
          while (occupied.has(`${rowIndex}:${column}`)) column += 1;

          const colspan = spanOf(cell, "colspan");
          const rowspan = spanOf(cell, "rowspan");
          placement.set(cell, { row: rowIndex, column, colspan, rowspan });

          for (let r = rowIndex; r < rowIndex + rowspan; r += 1) {
            for (let c = column; c < column + colspan; c += 1) {
              const key = `${r}:${c}`;
              if (occupied.has(key)) kinds.add("overlapping cells");
              occupied.add(key);
            }
          }
          if (rowIndex + rowspan > rows.length) kinds.add("rowspan past the last row");

          column += colspan;
          width = Math.max(width, column);
        }
      });

      if (width > 0) {
        for (let r = 0; r < rows.length; r += 1) {
          let filled = 0;
          for (let c = 0; c < width; c += 1) {
            if (occupied.has(`${r}:${c}`)) filled += 1;
          }
          if (filled < width) kinds.add("rows with missing cells");
        }
      }

      if (captions.length > 1) kinds.add("more than one caption");
      if (caption && table.firstElementChild !== caption) {
        kinds.add("caption is not the table's first child");
      }
      if (headerCells.some((cell) => !healthText(cell))) {
        kinds.add("empty header cells");
      }
      // Style guide 5.3: a blank data cell gives a screen-reader user no
      // value and no explanation ("no data", "0" and "n/a" are fine). Only
      // data tables count — one with header cells, as in the caption check —
      // and a cell holding an image, control or link is not blank even when
      // it has no text.
      const blankDataCells = headerCells.length
        ? dataCells.filter(
            (cell) =>
              !healthText(cell) &&
              !cell.querySelector(
                "img, input, select, textarea, button, a[href], svg, video, audio, iframe"
              )
          )
        : [];
      if (blankDataCells.length) kinds.add("blank data cells");
      if (table.querySelectorAll("table").length) kinds.add("a table nested in a cell");
      if (table.hasAttribute("summary")) kinds.add("the obsolete summary attribute");

      // Associations for a complex table: every header cell needs an id,
      // every data cell needs headers naming those ids, and every name in
      // `headers` must resolve to a header cell in this table.
      const headerIds = new Set(
        headerCells.map((cell) => cell.id).filter(Boolean)
      );
      const referenced = new Set();
      for (const cell of allCells) {
        for (const id of (cell.getAttribute("headers") || "").split(/\s+/)) {
          if (id) referenced.add(id);
        }
      }
      const complexIssues = new Set();
      if (complex) {
        if (headerCells.some((cell) => !cell.id)) complexIssues.add("headers without ids");
        if (dataCells.some((cell) => !(cell.getAttribute("headers") || "").trim())) {
          complexIssues.add("cells without headers");
        }
        for (const cell of allCells) {
          for (const id of (cell.getAttribute("headers") || "").split(/\s+/)) {
            if (id && !headerIds.has(id)) complexIssues.add("headers pointing nowhere");
          }
        }
        const seenIds = new Set();
        for (const cell of headerCells) {
          if (!cell.id) continue;
          if (seenIds.has(cell.id)) complexIssues.add("duplicate header ids");
          seenIds.add(cell.id);
        }
      }

      return {
        table,
        captions,
        caption,
        captionText: caption ? healthText(caption) : "",
        ariaName,
        rows,
        cellsByRow,
        headerCells,
        dataCells,
        blankDataCells,
        allCells,
        headerRowCount,
        complex,
        placement,
        kinds,
        complexIssues,
        referenced,
      };
    });
}

function healthOtherLanguage() {
  const current = (document.documentElement.lang || "")
    .slice(0, 2)
    .toLowerCase();
  const candidates = document.querySelectorAll(
    'link[rel="alternate"][hreflang], .wb-lng a[lang], a[lang][href]'
  );
  let fallback = null;

  for (const element of candidates) {
    const code = (
      element.getAttribute("hreflang") ||
      element.getAttribute("lang") ||
      ""
    )
      .slice(0, 2)
      .toLowerCase();
    if (!code || code === current) continue;
    // The head's alternate link is not on the page, so it cannot be a jump
    // target; a visible language link is preferred when there is one.
    if (element.tagName === "A") return { element, code };
    if (!fallback) fallback = { element: null, code };
  }

  return fallback;
}

function healthFileLinks(scope) {
  const formats = [
    { pattern: /\.pdf$/i, words: /\bpdf\b/i },
    { pattern: /\.docx?$/i, words: /\b(?:docx?|word)\b/i },
    { pattern: /\.xlsx?$/i, words: /\b(?:xlsx?|excel)\b/i },
    { pattern: /\.pptx?$/i, words: /\b(?:pptx?|powerpoint)\b/i },
    {
      pattern: /\.(?:odt|ods|odp)$/i,
      words: /\b(?:od[tp]|ods|odf|openoffice|libreoffice)\b/i,
    },
  ];
  return [...scope.querySelectorAll("a[href]")].filter((anchor) => {
    if (healthIsOwn(anchor)) return false;

    let url;
    try {
      url = new URL(anchor.getAttribute("href"), location.href);
    } catch {
      return false;
    }
    const format = formats.find(({ pattern }) => pattern.test(url.pathname));
    if (!format) return false;

    const name = `${healthText(anchor)} ${
      anchor.getAttribute("aria-label") || ""
    } ${anchor.getAttribute("title") || ""}`.toLowerCase();
    return (
      !format.words.test(name) &&
      !/\d+(\.\d+)?\s*(kb|mb|gb|ko|mo|go)\b/i.test(name)
    );
  });
}

function healthNewTabLinks(scope) {
  return [...scope.querySelectorAll('a[href][target="_blank"]')].filter(
    (anchor) => {
      if (healthIsOwn(anchor)) return false;
      const name = `${healthText(anchor)} ${
        anchor.getAttribute("aria-label") || ""
      } ${anchor.getAttribute("title") || ""}`;
      return !HEALTH_NEW_TAB_WARNING.test(name);
    }
  );
}

const HEALTH_TITLE_STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "of", "for", "to", "in", "on", "at", "by",
  "with", "from", "as", "is", "are", "i",
  "le", "la", "les", "de", "des", "du", "et", "à", "au", "aux", "en", "sur",
  "pour", "par", "dans", "est", "sont", "un", "une",
]);
const HEALTH_PROPER_NOUNS = new Set([
  "canada", "canadian", "english", "french", "indigenous", "inuit",
  "métis", "metis",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
  "sunday", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi",
  "dimanche",
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december", "janvier", "février",
  "fevrier", "mars", "avril", "mai", "juin", "juillet", "août", "aout",
  "septembre", "octobre", "novembre", "décembre", "decembre",
]);

/**
 * Title case where the style guide wants sentence case: nearly every
 * content word capitalized. Stopwords, proper nouns, acronyms and words
 * with digits do not count either way, and short headings are left alone
 * because names like "Public Health Agency of Canada" are proper nouns.
 */
function healthIsTitleCase(text) {
  let content = 0;
  let capitalized = 0;
  for (const raw of String(text).split(/\s+/)) {
    const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!word || /\d/.test(word)) continue;
    const lower = word.toLowerCase();
    if (HEALTH_TITLE_STOPWORDS.has(lower) || HEALTH_PROPER_NOUNS.has(lower)) {
      continue;
    }
    if (word === word.toUpperCase() && /[\p{Lu}]/u.test(word)) continue;
    content += 1;
    if (/^[\p{Lu}][\p{Ll}'’.-]*$/u.test(word)) capitalized += 1;
  }
  return content >= 5 && capitalized >= 4 && capitalized / content >= 0.8;
}

/**
 * A heading or title that breaks the Canada.ca style guide in a way a regex
 * can see: it ends with sentence punctuation, the whole string shouts in
 * ALL CAPS, or it is set in title case instead of sentence case. A trailing
 * colon is left alone because Canada.ca uses label headings such as
 * "From:"; a campaign slogan may also end in "!". Acronyms such as EI or
 * PDF are not treated as shouting.
 */
function healthStyleProblem(text) {
  const value = String(text).replace(/\s+/g, " ").trim();
  if (!value) return null;
  if (/[.;,]$/.test(value)) return "punctuation";

  const letters = value.replace(/[\u0300-\u036f]/g, "");
  if (
    letters.length >= 6 &&
    letters === letters.toUpperCase() &&
    letters !== letters.toLowerCase()
  ) {
    return "caps";
  }

  if (healthIsTitleCase(value)) return "titlecase";

  return null;
}

function healthHeadingStyleIssues(scope) {
  const issues = [];

  const title = (document.title || "").trim();
  if (healthStyleProblem(title)) issues.push({ element: null, text: title });

  for (const heading of scope.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (healthIsOwn(heading)) continue;
    const text = healthText(heading);
    if (healthStyleProblem(text)) issues.push({ element: heading, text });
  }

  return issues;
}

/**
 * Acronyms used in body text before being spelled out, per Style Guide 4.4
 * (long form first, abbreviation in parentheses). Headings and tables are
 * left out — titles routinely use short forms and tables abbreviate for
 * space — as are one-off mentions and a few ubiquitous names. A first use
 * counts as introduced when the acronym sits in parentheses or is followed
 * by a parenthetical expansion.
 */
function healthAcronymIssues(scope) {
  const allow = new Set(["COVID", "US", "OK", "ID"]);
  const segments = [];
  const styles = new Map();
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);

  let inReferences = false;
  let referencesLevel = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue || "";
    if (!text.trim()) continue;
    const parent = node.parentElement;
    if (!parent || healthIsOwn(parent)) continue;
    const heading = parent.closest("h1, h2, h3, h4, h5, h6");
    if (heading) {
      const level = Number(heading.tagName[1]);
      if (/references?|footnotes?/i.test(healthText(heading))) {
        inReferences = true;
        referencesLevel = level;
      } else if (level <= referencesLevel) {
        inReferences = false;
        referencesLevel = 0;
      }
      continue;
    }
    if (inReferences) continue;
    if (parent.closest("table, script, style, noscript, [hidden]")) {
      continue;
    }
    let style = styles.get(parent);
    if (!style) {
      style = getComputedStyle(parent);
      styles.set(parent, style);
    }
    if (style.display === "none" || style.visibility === "hidden") continue;
    segments.push({ text, element: parent });
  }
  if (!segments.length) return [];

  let joined = "";
  const spans = [];
  for (const segment of segments) {
    const start = joined.length;
    joined += (joined ? " " : "") + segment.text.replace(/\s+/g, " ");
    spans.push({ start, end: joined.length, element: segment.element });
  }

  const found = new Map();
  const tokenPattern = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]{1,9}(?![A-Za-z0-9])/g;
  let match;
  while ((match = tokenPattern.exec(joined)) !== null) {
    const token = match[0];
    if (allow.has(token)) continue;
    // Two-letter tokens are mostly initials and fragments; EI and TB are
    // the common two-letter acronyms worth spelling out on these pages.
    if (
      token.replace(/[^A-Z]/g, "").length < 3 &&
      token !== "EI" &&
      token !== "TB"
    ) {
      continue;
    }
    const record = found.get(token) || {
      count: 0,
      firstIndex: match.index,
      element: null,
    };
    record.count += 1;
    if (record.count === 1) {
      const span =
        spans.find(
          (entry) => match.index >= entry.start && match.index < entry.end
        ) || spans[spans.length - 1];
      record.element = span?.element || null;
    }
    found.set(token, record);
  }

  const issues = [];
  for (const [token, record] of found) {
    if (record.count < 2 || !record.element) continue;
    const window = joined.slice(
      Math.max(0, record.firstIndex - 180),
      record.firstIndex + token.length + 90
    );
    const inParens = new RegExp(
      `\\([^()]*\\b${token}\\b[^()]*\\)`
    ).test(window);
    const after = joined.slice(
      record.firstIndex + token.length,
      record.firstIndex + token.length + 90
    );
    const expansion = /^\s*\(([^()]*)\)/.exec(after);
    const introduced =
      inParens ||
      (expansion &&
        expansion[1].trim().length >= 12 &&
        /\s/.test(expansion[1].trim()));
    if (!introduced) {
      issues.push({ token, element: record.element, index: record.firstIndex });
    }
  }
  issues.sort((a, b) => a.index - b.index);
  return issues;
}

/**
 * Link text that is hard to scan or ambiguous: a raw URL as the label, or the
 * same label pointing at different pages. Generic labels ("read more") have
 * their own check.
 */
function healthLinkTextIssues(scope) {
  const raw = new Set();
  const groups = new Map();

  for (const anchor of scope.querySelectorAll("a[href]")) {
    if (healthIsOwn(anchor)) continue;
    const name = healthAccessibleName(anchor);
    if (!name) continue;

    if (
      /^(https?:\/\/|www\.)\S+$/i.test(name) ||
      /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(name)
    ) {
      raw.add(anchor);
    }

    let href;
    try {
      href = new URL(anchor.getAttribute("href"), location.href).href;
    } catch {
      href = anchor.getAttribute("href") || "";
    }
    href = href.replace(/#.*$/, "");

    const key = name.toLowerCase();
    const group = groups.get(key) || { hrefs: new Set(), anchors: [] };
    group.hrefs.add(href);
    group.anchors.push(anchor);
    groups.set(key, group);
  }

  const repeated = new Set();
  for (const group of groups.values()) {
    if (group.hrefs.size > 1) {
      for (const anchor of group.anchors) repeated.add(anchor);
    }
  }

  return {
    links: [...new Set([...raw, ...repeated])],
    raw: raw.size,
    repeated: repeated.size,
  };
}

/** Parse a computed rgb()/rgba() colour into channels. */
function healthColor(value) {
  const match = String(value).match(
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i
  );
  if (!match) return null;
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] === undefined ? 1 : Number(match[4]),
  };
}

function healthLuminance(color) {
  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(color.r) +
    0.7152 * channel(color.g) +
    0.0722 * channel(color.b)
  );
}

function healthContrastRatio(a, b) {
  const one = healthLuminance(a);
  const two = healthLuminance(b);
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

function healthBlend(top, bottom) {
  const alpha = top.a + bottom.a * (1 - top.a);
  if (!alpha) return { r: 255, g: 255, b: 255, a: 1 };
  const mix = (key) =>
    (top[key] * top.a + bottom[key] * bottom.a * (1 - top.a)) / alpha;
  return { r: mix("r"), g: mix("g"), b: mix("b"), a: alpha };
}

/**
 * The colour actually behind a run of text: the nearest backgrounds, blended
 * from the farthest to the closest. A background image can change the answer
 * unpredictably, so text over one is skipped rather than guessed at.
 */
function healthBackdrop(element, styles) {
  const layers = [];
  let node = element;

  while (node && node.nodeType === 1) {
    const style = styles.get(node) || getComputedStyle(node);
    styles.set(node, style);
    if (style.backgroundImage && style.backgroundImage !== "none") return null;
    const color = healthColor(style.backgroundColor);
    if (color && color.a > 0) {
      layers.push(color);
      if (color.a >= 0.999) break;
    }
    node = node.parentElement;
  }

  let backdrop = layers.length
    ? layers[layers.length - 1]
    : { r: 255, g: 255, b: 255, a: 1 };
  if (backdrop.a < 1) {
    backdrop = healthBlend(backdrop, { r: 255, g: 255, b: 255, a: 1 });
  }
  for (let i = layers.length - 2; i >= 0; i -= 1) {
    backdrop = healthBlend(layers[i], backdrop);
  }
  return backdrop;
}

/**
 * Text that falls under the WCAG AA contrast ratio: 4.5:1 for body text and
 * 3:1 for large text. It is a heuristic: computed colours only, so text over
 * images, gradients or with webfont tricks is skipped.
 */
function healthContrastIssues(scope) {
  const styles = new Map();
  const checked = new Set();
  const issues = [];
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  let remaining = 5000;

  for (let node = walker.nextNode(); node && remaining > 0; node = walker.nextNode()) {
    if (!(node.nodeValue || "").trim()) continue;
    const element = node.parentElement;
    if (!element || checked.has(element) || healthIsOwn(element)) continue;
    checked.add(element);
    remaining -= 1;

    const style = styles.get(element) || getComputedStyle(element);
    styles.set(element, style);
    if (
      style.display === "none" ||
      style.visibility !== "visible" ||
      style.opacity === "0" ||
      !element.getClientRects().length
    ) {
      continue;
    }

    const color = healthColor(style.color);
    if (!color || color.a === 0) continue;

    const backdrop = healthBackdrop(element, styles);
    if (!backdrop) continue;

    const size = parseFloat(style.fontSize) || 16;
    const weight = Number(style.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const threshold = large ? 3 : 4.5;
    const ratio = healthContrastRatio(color, backdrop);

    if (ratio + 0.01 < threshold) {
      issues.push({ element, ratio, threshold });
    }
  }

  return issues;
}

function collectHealthChecks() {
  const labels = healthLabels();
  const c = labels.checks;
  const scope = healthScope();
  const checks = [];

  const add = (
    id,
    group,
    status,
    label,
    detail,
    target = null,
    tip = "",
    targets = []
  ) => {
    checks.push({ id, group, status, label, detail, target, tip, targets });
  };

  /* Metadata */
  const title = (document.title || "").trim();
  // AEM appends " - Canada.ca" automatically; the Canada.ca metadata
  // guidance limit (60 characters, including spaces) applies to the
  // authored title, so measure without that suffix.
  const authoredTitle = title.replace(/\s*-\s*Canada\.ca$/i, "").trim();
  add(
    "title",
    "metadata",
    title ? (authoredTitle.length > 60 ? "warn" : "pass") : "fail",
    c.title,
    title
      ? authoredTitle.length > 60
        ? c.titleTooLong(authoredTitle.length)
        : c.titleOk(healthShort(title))
      : c.titleMissing,
    null,
    title
  );

  const description =
    document
      .querySelector('meta[name="description" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() || "";
  add(
    "description",
    "metadata",
    description ? "pass" : "warn",
    c.description,
    description ? c.descriptionOk(description) : c.descriptionMissing
  );

  const descriptionLimit = 130;
  add(
    "descriptionLength",
    "metadata",
    !description || description.length <= descriptionLimit ? "pass" : "warn",
    c.descriptionLength,
    !description
      ? c.descriptionLengthNone
      : description.length > descriptionLimit
        ? c.descriptionLengthLong(description.length)
        : c.descriptionLengthOk(description.length)
  );

  const keywords =
    document
      .querySelector('meta[name="keywords" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() || "";
  add(
    "keywords",
    "metadata",
    keywords && keywords.length <= 400 ? "pass" : "warn",
    c.keywords,
    !keywords
      ? c.keywordsMissing
      : keywords.length > 400
        ? c.keywordsTooLong(keywords.length)
        : c.keywordsOk(keywords)
  );

  // The author-settings branch names the publisher precisely; the published
  // meta creators name the department, so they stand in only without it.
  const provider =
    healthAuthorProvider ||
    document
      .querySelector('meta[name="dcterms.creator" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() ||
    document
      .querySelector('meta[name="creator" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() ||
    document
      .querySelector('meta[property="dcterms:creator" i]')
      ?.getAttribute("content")
      ?.replace(/\s+/g, " ")
      .trim() ||
    "";
  add(
    "provider",
    "metadata",
    provider ? "pass" : "warn",
    c.provider,
    provider ? c.providerOk(healthShort(provider)) : c.providerMissing,
    null,
    provider
  );

  const lang = (document.documentElement.lang || "").trim();
  const langStatus = !lang ? "fail" : /^(en|fr)\b/i.test(lang) ? "pass" : "warn";
  add(
    "lang",
    "metadata",
    langStatus,
    c.lang,
    !lang
      ? c.langMissing
      : langStatus === "pass"
        ? c.langOk(lang)
        : c.langUnexpected(lang)
  );

  /* Structure */
  const allHeadings = [...scope.querySelectorAll("h1")].filter(
    (heading) => !healthIsOwn(heading)
  );
  // Templates can emit a visually hidden duplicate H1 (wb-inv); the style
  // guide's one-H1 rule is about the page's visible title, and the
  // duplicate-id check still reports the shared id. Count visible H1s,
  // falling back to all of them when none is visible.
  const visibleHeadings = allHeadings.filter((heading) => {
    if (
      heading.classList.contains("wb-inv") ||
      heading.hidden ||
      heading.getAttribute("aria-hidden") === "true"
    ) {
      return false;
    }
    const style = getComputedStyle(heading);
    return style.display !== "none" && style.visibility !== "hidden";
  });
  const headings = visibleHeadings.length ? visibleHeadings : allHeadings;
  add(
    "h1",
    "structure",
    headings.length === 1 ? "pass" : "fail",
    c.h1,
    !headings.length
      ? c.h1None
      : headings.length > 1
        ? c.h1Many(headings.length)
        : c.h1Ok,
    headings[0] || null,
    "",
    headings
  );

  const skip = healthHeadingSkip(scope);
  add(
    "headingOrder",
    "structure",
    skip ? "fail" : "pass",
    c.headingOrder,
    skip ? c.headingOrderSkip(skip.from, skip.to) : c.headingOrderOk,
    skip?.target || null
  );

  const emptyHeadings = healthEmptyHeadings(scope);
  add(
    "emptyHeading",
    "structure",
    emptyHeadings.length ? "warn" : "pass",
    c.emptyHeading,
    emptyHeadings.length
      ? c.emptyHeadingSome(emptyHeadings.length)
      : c.emptyHeadingNone,
    emptyHeadings[0] || null,
    "",
    emptyHeadings
  );

  const duplicates = healthDuplicateIds(scope);
  add(
    "duplicateIds",
    "structure",
    duplicates.count ? "fail" : "pass",
    c.duplicateIds,
    duplicates.count
      ? c.duplicateIdsSome(duplicates.count, duplicates.id)
      : c.duplicateIdsNone,
    duplicates.first,
    "",
    duplicates.elements
  );

  /* Accessibility */
  const images = healthImagesWithoutAlt(scope);
  add(
    "imageAlt",
    "accessibility",
    images.length ? "fail" : "pass",
    c.imageAlt,
    images.length ? c.imageAltSome(images.length) : c.imageAltNone,
    images[0] || null,
    "",
    images
  );

  const unnamed = healthLinksWithoutName(scope);
  add(
    "linkText",
    "accessibility",
    unnamed.length ? "fail" : "pass",
    c.linkText,
    unnamed.length ? c.linkTextSome(unnamed.length) : c.linkTextNone,
    unnamed[0] || null,
    "",
    unnamed
  );

  const generic = healthGenericLinks(scope);
  add(
    "genericLink",
    "accessibility",
    generic.length ? "warn" : "pass",
    c.genericLink,
    generic.length ? c.genericLinkSome(generic.length) : c.genericLinkNone,
    generic[0] || null,
    "",
    generic
  );

  const tableModels = healthTableModels(scope);

  // A data table is one with header cells; its title belongs in a caption.
  const uncaptained = tableModels.filter(
    (model) =>
      model.headerCells.length > 0 && !model.captionText && !model.ariaName
  );
  add(
    "tableCaption",
    "accessibility",
    uncaptained.length ? "warn" : "pass",
    c.tableCaption,
    uncaptained.length
      ? c.tableCaptionSome(uncaptained.length)
      : c.tableCaptionNone,
    uncaptained[0]?.table || null,
    "",
    uncaptained.map((model) => model.table)
  );

  const headerless = tableModels.filter(
    (model) => model.rows.length > 1 && model.headerCells.length === 0
  );
  add(
    "tableHeaders",
    "accessibility",
    headerless.length ? "warn" : "pass",
    c.tableHeaders,
    headerless.length
      ? c.tableHeadersSome(headerless.length)
      : c.tableHeadersNone,
    headerless[0]?.table || null,
    "",
    headerless.map((model) => model.table)
  );

  // Simple tables declare their headers with scope; complex ones associate
  // cells with ids instead, which the complex check below judges. A scope on
  // a data cell is invalid anywhere.
  const scopeIssues = [];
  for (const model of tableModels) {
    for (const cell of model.allCells) {
      if (cell.tagName === "TD") {
        if (cell.hasAttribute("scope")) scopeIssues.push(cell);
        continue;
      }
      if (model.complex) continue;

      const value = (cell.getAttribute("scope") || "").trim().toLowerCase();
      const placed = model.placement.get(cell);
      const valid = /^(row|col|rowgroup|colgroup)$/.test(value);
      const directed =
        value === "row"
          ? placed && placed.column === 0
          : value === "col"
            ? placed &&
              (cell.closest("thead") !== null ||
                placed.row < model.headerRowCount)
            : valid;
      if (!valid || !directed) {
        if (!(cell.id && model.referenced.has(cell.id))) {
          scopeIssues.push(cell);
        }
      }
    }
  }
  add(
    "tableScope",
    "accessibility",
    scopeIssues.length ? "warn" : "pass",
    c.tableScope,
    scopeIssues.length
      ? c.tableScopeSome(scopeIssues.length)
      : c.tableScopeNone,
    scopeIssues[0] || null,
    "",
    scopeIssues
  );

  const complexTables = tableModels.filter((model) => model.complexIssues.size > 0);
  add(
    "tableComplex",
    "accessibility",
    complexTables.length ? "fail" : "pass",
    c.tableComplex,
    complexTables.length
      ? c.tableComplexSome(complexTables.length)
      : c.tableComplexNone,
    complexTables[0]?.table || null,
    "",
    complexTables.map((model) => model.table)
  );

  const structureTables = tableModels.filter((model) => model.kinds.size > 0);
  const structureKinds = [
    ...new Set(structureTables.flatMap((model) => [...model.kinds])),
  ].join(", ");
  add(
    "tableStructure",
    "accessibility",
    structureTables.length ? "warn" : "pass",
    c.tableStructure,
    structureTables.length
      ? c.tableStructureSome(structureTables.length, structureKinds)
      : c.tableStructureNone,
    structureTables[0]?.table || null,
    "",
    structureTables.map((model) => model.table)
  );

  const contrast = healthContrastIssues(scope);
  add(
    "contrast",
    "accessibility",
    contrast.length ? "warn" : "pass",
    c.contrast,
    contrast.length ? c.contrastSome(contrast.length) : c.contrastNone,
    contrast[0]?.element || null,
    "",
    contrast.map((issue) => issue.element).filter(Boolean)
  );

  /* Bilingual */
  const other = healthOtherLanguage();
  add(
    "otherLang",
    "bilingual",
    other ? "pass" : "warn",
    c.otherLang,
    other ? c.otherLangOk(other.code) : c.otherLangMissing,
    other?.element || null
  );

  /* Content */
  const styleIssues = healthHeadingStyleIssues(scope);
  add(
    "headingStyle",
    "content",
    styleIssues.length ? "warn" : "pass",
    c.headingStyle,
    styleIssues.length
      ? c.headingStyleSome(styleIssues.length)
      : c.headingStyleNone,
    styleIssues.find((issue) => issue.element)?.element || null,
    "",
    styleIssues.map((issue) => issue.element).filter(Boolean)
  );

  const acronyms = healthAcronymIssues(scope);
  add(
    "acronyms",
    "content",
    acronyms.length ? "warn" : "pass",
    c.acronyms,
    acronyms.length
      ? c.acronymsSome(
          acronyms.length,
          acronyms
            .slice(0, 4)
            .map((issue) => issue.token)
            .join(", ") +
            (acronyms.length > 4 ? ` and ${acronyms.length - 4} more` : "")
        )
      : c.acronymsNone,
    acronyms[0]?.element || null,
    "",
    acronyms.map((issue) => issue.element).filter(Boolean)
  );

  const linkText = healthLinkTextIssues(scope);
  add(
    "linkQuality",
    "content",
    linkText.links.length ? "warn" : "pass",
    c.linkQuality,
    linkText.links.length
      ? c.linkQualitySome(linkText.links.length, linkText.raw, linkText.repeated)
      : c.linkQualityNone,
    linkText.links[0] || null,
    "",
    linkText.links
  );

  const pdfs = healthFileLinks(scope);
  add(
    "pdfLabel",
    "content",
    pdfs.length ? "warn" : "pass",
    c.pdfLabel,
    pdfs.length ? c.pdfLabelSome(pdfs.length) : c.pdfLabelNone,
    pdfs[0] || null,
    "",
    pdfs
  );

  const newTabs = healthNewTabLinks(scope);
  add(
    "newTab",
    "content",
    newTabs.length ? "warn" : "pass",
    c.newTab,
    newTabs.length ? c.newTabSome(newTabs.length) : c.newTabNone,
    newTabs[0] || null,
    "",
    newTabs
  );

  return checks;
}

