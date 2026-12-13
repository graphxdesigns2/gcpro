"use strict";
/* ------------------------------------------------- Word report (.docx) */

/**
 * The findings as a Word document a coder can be handed: a title and summary,
 * then one marked-up table per difference — the EN and FR values highlighted,
 * the sections involved, the explanation, and the marked blocks' own text as
 * context. The document is built directly as OpenXML in a stored (not
 * deflated) zip, so no library or network is needed.
 */
const CRC32_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32Of(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Zip entries with no compression: simplest layout Word accepts. */
function zipStore(entries) {
  const encoder = new TextEncoder();
  const now = new Date();
  const dosTime =
    ((now.getHours() & 31) << 11) |
    ((now.getMinutes() & 63) << 5) |
    (Math.floor(now.getSeconds() / 2) & 31);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) |
    (((now.getMonth() + 1) & 15) << 5) |
    (now.getDate() & 31);

  const chunks = [];
  const central = [];
  let offset = 0;
  const emit = (bytes) => {
    chunks.push(bytes);
    offset += bytes.length;
  };

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data =
      typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const crc = crc32Of(data);
    const localOffset = offset;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    emit(new Uint8Array(local.buffer));
    emit(nameBytes);
    emit(data);

    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 20, true);
    header.setUint16(10, 0, true);
    header.setUint16(12, dosTime, true);
    header.setUint16(14, dosDate, true);
    header.setUint32(16, crc, true);
    header.setUint32(20, data.length, true);
    header.setUint32(24, data.length, true);
    header.setUint16(28, nameBytes.length, true);
    header.setUint32(42, localOffset, true);
    central.push(new Uint8Array(header.buffer), nameBytes);
  }

  const centralStart = offset;
  let centralSize = 0;
  for (const chunk of central) {
    emit(chunk);
    centralSize += chunk.length;
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, centralStart, true);
  emit(new Uint8Array(end.buffer));

  const out = new Uint8Array(offset);
  let position = 0;
  for (const chunk of chunks) {
    out.set(chunk, position);
    position += chunk.length;
  }
  return out;
}

function xmlEscapeText(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function docxRun(text, opts = {}) {
  const props = [];
  if (opts.bold) props.push("<w:b/>");
  if (opts.italic) props.push("<w:i/>");
  if (opts.highlight) props.push(`<w:highlight w:val="${opts.highlight}"/>`);
  if (opts.color) props.push(`<w:color w:val="${opts.color}"/>`);
  if (opts.size) props.push(`<w:sz w:val="${opts.size}"/>`);
  return `<w:r>${props.length ? `<w:rPr>${props.join("")}</w:rPr>` : ""}<w:t xml:space="preserve">${xmlEscapeText(text)}</w:t></w:r>`;
}

function docxPara(content, opts = {}) {
  const runs = opts.raw ? content : docxRun(content, opts);
  const props = [];
  if (opts.style) props.push(`<w:pStyle w:val="${opts.style}"/>`);
  if (opts.spacingBefore || opts.spacingAfter) {
    props.push(
      `<w:spacing w:before="${opts.spacingBefore || 0}" w:after="${opts.spacingAfter || 0}"/>`
    );
  }
  return `<w:p>${props.length ? `<w:pPr>${props.join("")}</w:pPr>` : ""}${runs}</w:p>`;
}

function docxCell(content, { width = 7200, shading = null, span = 1 } = {}) {
  return `<w:tc><w:tcPr>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ""}<w:tcW w:w="${width}" w:type="dxa"/>${shading ? `<w:shd w:val="clear" w:color="auto" w:fill="${shading}"/>` : ""}</w:tcPr>${content}</w:tc>`;
}

function docxTable(rows, widths) {
  const border = (tag) =>
    `<w:${tag} w:val="single" w:sz="4" w:space="0" w:color="B0B7C3"/>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>` +
    ["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("") +
    `</w:tblBorders></w:tblPr><w:tblGrid>` +
    widths.map((width) => `<w:gridCol w:w="${width}"/>`).join("") +
    `</w:tblGrid>` +
    rows.map((cells) => `<w:tr>${cells.join("")}</w:tr>`).join("") +
    `</w:tbl>`
  );
}

/** The text of the blocks a difference marks, as context for the coder. */
function compareDiffExcerpt(diff, side) {
  const marks = (side === "current" ? diff.currentMarks : diff.otherMarks) || [];
  const texts = [];

  for (const node of marks.slice(0, 3)) {
    if (!node) continue;
    let raw;
    if (node.tagName === "TD" || node.tagName === "TH") {
      const cellText = (node.textContent || "").trim().replace(/\s+/g, " ");
      const firstCell = node.closest("tr")?.cells?.[0];
      const rowText =
        firstCell && firstCell !== node
          ? (firstCell.textContent || "").trim().replace(/\s+/g, " ")
          : "";
      raw = rowText ? `${rowText} — ${cellText}` : cellText;
    } else {
      const item =
        node.closest?.("[data-gcpro-tag]") || node.closest?.("li") || node;
      raw =
        item.tagName === "IMG"
          ? item.getAttribute("alt") || ""
          : item.textContent || "";
    }
    const text = raw.trim().replace(/\s+/g, " ");
    if (text && !texts.includes(text)) texts.push(text);
  }

  const joined = texts.join(" • ");
  return joined.length > 420 ? `${joined.slice(0, 417)}…` : joined;
}

function buildCompareReportDocx() {
  const info = compareExportInfo;
  if (!info) return null;

  const body = [];
  body.push(
    docxPara(`EN/FR comparison: ${info.current.title || info.current.url}`, {
      style: "Title",
    })
  );
  body.push(docxPara(`English: ${info.current.url}`));
  if (info.other.title && info.other.title !== info.current.title) {
    body.push(docxPara(`French title: ${info.other.title}`));
  }
  body.push(docxPara(`French: ${info.other.url}`));
  body.push(docxPara(`Generated: ${info.generatedAt.toISOString()}`));
  body.push(
    docxPara(`Differences: ${compareDifferences.length}`, { spacingAfter: 200 })
  );

  if (!compareDifferences.length) {
    body.push(docxPara("No structural differences found."));
  } else {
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
    const groupLabel = (key) =>
      DIFF_GROUPS.find(([value]) => value === key)?.[1] || "Other";
    const sectionNameAt = (names, index) =>
      index == null ? null : names[index] || `section ${index + 1}`;

    body.push(docxPara("Summary", { style: "Heading1" }));
    body.push(
      docxTable(
        [
          [
            docxCell(docxPara("Type", { bold: true }), {
              width: 7000,
              shading: "D9E2F3",
            }),
            docxCell(docxPara("Count", { bold: true }), {
              width: 2360,
              shading: "D9E2F3",
            }),
          ],
          ...ordered.map((key) => [
            docxCell(docxPara(groupLabel(key)), { width: 7000 }),
            docxCell(
              docxPara(String(groups.find(([value]) => value === key)[1].length)),
              { width: 2360 }
            ),
          ]),
        ],
        [7000, 2360]
      )
    );

    for (const key of ordered) {
      const rows = groups.find(([value]) => value === key)[1];
      body.push(docxPara(`${groupLabel(key)} (${rows.length})`, { style: "Heading1" }));

      rows.forEach((diff, index) => {
        body.push(docxPara(`${index + 1}. ${diff.label}`, { style: "Heading2" }));

        const tableRows = [
          [
            docxCell(docxPara("EN", { bold: true }), { shading: "D9E2F3" }),
            docxCell(docxPara("FR", { bold: true }), { shading: "D9E2F3" }),
          ],
          [
            docxCell(
              docxPara(
                docxRun(diff.en, {
                  highlight: diff.en !== "—" ? "yellow" : null,
                  bold: true,
                }),
                { raw: true }
              )
            ),
            docxCell(
              docxPara(
                docxRun(diff.fr, {
                  highlight: diff.fr !== "—" ? "yellow" : null,
                  bold: true,
                }),
                { raw: true }
              )
            ),
          ],
        ];

        const enSection = sectionNameAt(info.currentSections, diff.currentSection);
        const frSection = sectionNameAt(info.otherSections, diff.otherSection);
        if (enSection || frSection) {
          tableRows.push([
            docxCell(docxPara(enSection || "—", { italic: true, size: 20 })),
            docxCell(docxPara(frSection || "—", { italic: true, size: 20 })),
          ]);
        }

        const enExcerpt = compareDiffExcerpt(diff, "current");
        const frExcerpt = compareDiffExcerpt(diff, "other");
        const showEnExcerpt = enExcerpt && enExcerpt !== enSection;
        const showFrExcerpt = frExcerpt && frExcerpt !== frSection;
        if (showEnExcerpt || showFrExcerpt) {
          tableRows.push([
            docxCell(
              docxPara(
                showEnExcerpt
                  ? docxRun(enExcerpt, { italic: true, color: "44515F" })
                  : docxRun("—", { italic: true }),
                { raw: true }
              ),
              { shading: "F2F2F2" }
            ),
            docxCell(
              docxPara(
                showFrExcerpt
                  ? docxRun(frExcerpt, { italic: true, color: "44515F" })
                  : docxRun("—", { italic: true }),
                { raw: true }
              ),
              { shading: "F2F2F2" }
            ),
          ]);
        }

        if (diff.detail) {
          tableRows.push([
            docxCell(docxPara(diff.detail), { span: 2, width: 14400 }),
          ]);
        }

        body.push(docxTable(tableRows, [7200, 7200]));
        body.push(docxPara("", { spacingAfter: 160 }));
      });
    }
  }

  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${body.join("")}` +
    `<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>` +
    `</w:body></w:document>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="1F3864"/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="2E5496"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>` +
    `</w:styles>`;

  const stamp = info.generatedAt.toISOString().replace(/\.\d+Z$/, "Z");
  const coreXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${xmlEscapeText(`EN/FR comparison: ${info.current.title || info.current.url}`)}</dc:title>` +
    `<dc:creator>GCPro</dc:creator>` +
    `<cp:lastModifiedBy>GCPro</cp:lastModifiedBy>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified>` +
    `</cp:coreProperties>`;

  return zipStore([
    {
      name: "[Content_Types].xml",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
        `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
        `</Types>`,
    },
    {
      name: "_rels/.rels",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
        `</Relationships>`,
    },
    {
      name: "word/_rels/document.xml.rels",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `</Relationships>`,
    },
    { name: "word/document.xml", data: documentXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "docProps/core.xml", data: coreXml },
  ]);
}

function compareExportFilename() {
  const source =
    compareExportInfo?.current.title || compareExportInfo?.current.url || "comparison";
  const slug = source
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const stamp = new Date().toISOString().slice(0, 10);
  return `gcpro-compare-${slug || "comparison"}-${stamp}.docx`;
}

function downloadCompareReport() {
  const bytes = buildCompareReportDocx();
  if (!bytes) return;

  const blob = new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = compareExportFilename();
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

