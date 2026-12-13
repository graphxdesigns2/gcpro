import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPage, pageHtml, waitFor } from "./harness.mjs";

const enBody = `
  <h1>Taking this medicine</h1>
  <p>Take 2 tablets each morning with food.</p>
  <p>Call us if your symptoms worsen.</p>
  <h2>Side effects</h2>
  <ul><li>Nausea</li><li>Headache</li></ul>
`;

const frBody = (tablets) => `
  <h1>Prendre ce médicament</h1>
  <p>Prenez ${tablets} comprimés chaque matin avec de la nourriture.</p>
  <p>Appelez-nous si vos symptômes s’aggravent.</p>
  <h2>Effets secondaires</h2>
  <ul><li>Nausées</li><li>Maux de tête</li></ul>
`;

async function openCompare(frHtml) {
  const enHtml = pageHtml({ body: enBody }).replace(
    "</head>",
    '<link rel="alternate" hreflang="fr" href="https://www.canada.ca/fr/test/medicine.html" /></head>'
  );
  const page = await loadPage({
    html: enHtml,
    url: "https://www.canada.ca/en/test/medicine.html",
    fetchHtml: async (url) => (url.includes("/fr/") ? frHtml : null),
  });
  try {
    await page.sendRuntimeMessage({ type: "gcpro:compare" });
    const dock = await waitFor(
      () => page.document.querySelector(".gcpro-compare-dock"),
      { timeoutMs: 8000 }
    );
    await waitFor(() =>
      /difference/.test(dock.textContent) ? dock : null,
      { timeoutMs: 8000 }
    );
    return dock.textContent.replace(/\s+/g, " ");
  } finally {
    page.close();
  }
}

test("compare reports a numbers-only difference", async () => {
  const dockText = await openCompare(
    pageHtml({
      lang: "fr",
      title: "Prendre ce médicament - Canada.ca",
      body: frBody(3),
    })
  );
  assert.match(dockText, /1 difference between the two pages/);
  assert.match(dockText, /Numbers/);
  assert.match(dockText, /2 tablets/);
});

test("compare reports no differences when numbers agree", async () => {
  const dockText = await openCompare(
    pageHtml({
      lang: "fr",
      title: "Prendre ce médicament - Canada.ca",
      body: frBody(2),
    })
  );
  assert.doesNotMatch(dockText, /1 difference between the two pages/);
  assert.match(dockText, /No differences|no differences|0 differences/i);
});

test("the Word report is built from the comparison", async () => {
  const enHtml = pageHtml({ body: enBody }).replace(
    "</head>",
    '<link rel="alternate" hreflang="fr" href="https://www.canada.ca/fr/test/medicine.html" /></head>'
  );
  const page = await loadPage({
    html: enHtml,
    url: "https://www.canada.ca/en/test/medicine.html",
    fetchHtml: async (url) =>
      url.includes("/fr/")
        ? pageHtml({
            lang: "fr",
            title: "Prendre ce médicament - Canada.ca",
            body: frBody(3),
          })
        : null,
  });
  const { document } = page;
  try {
    await page.sendRuntimeMessage({ type: "gcpro:compare" });
    await waitFor(
      () => {
        const dock = document.querySelector(".gcpro-compare-dock");
        return dock && /1 difference/.test(dock.textContent) ? dock : null;
      },
      { timeoutMs: 8000 }
    );

    // The panel shell and its viewing-options header came from compare-panel.js.
    assert.equal(
      document.querySelector(".gcpro-compare-view-btn")?.textContent.trim(),
      "Viewing options"
    );

    const bytes = page.window.eval("buildCompareReportDocx()");
    assert.ok(bytes instanceof page.window.Uint8Array);
    assert.equal(String.fromCharCode(bytes[0], bytes[1]), "PK");

    // Entries are stored, not deflated, so their names and text are readable.
    const raw = Buffer.from(bytes).toString("latin1");
    assert.match(raw, /word\/document\.xml/);
    assert.match(raw, /EN\/FR comparison/);
    assert.match(raw, /2 tablets/);

    const text = page.window.eval("buildCompareReportText()");
    assert.match(text, /Numbers differ/);
    assert.match(text, /EN shows “2”/);
    assert.match(page.window.eval("compareExportFilename()"), /^gcpro-compare-.+\.docx$/);
  } finally {
    page.close();
  }
});
