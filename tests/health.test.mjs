import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPage, pageHtml, waitFor } from "./harness.mjs";

/** Load a fixture with Page Health on and return its checklist rows by name. */
async function healthRows(body) {
  const page = await loadPage({
    html: pageHtml({ body }),
    settings: { pageHealth: true },
  });
  const { document } = page;
  try {
    const toggle = await waitFor(() =>
      document.querySelector(".gcpro-health-toggle")
    );
    toggle.click();
    await waitFor(() => document.querySelector(".gcpro-health-name"));
    const rows = {};
    for (const li of document.querySelectorAll(".gcpro-health-panel li")) {
      const name = li.querySelector(".gcpro-health-name")?.textContent.trim();
      if (!name) continue;
      rows[name] = {
        detail: li
          .querySelector(".gcpro-health-detail")
          ?.textContent.replace(/\s+/g, " ")
          .trim(),
        status: li
          .querySelector(".gcpro-health-status")
          ?.textContent.replace(/\s+/g, " ")
          .trim(),
      };
    }
    return rows;
  } finally {
    page.close();
  }
}

const dataTable = (rowsHtml) => `
  <table>
    <caption>Test data table caption</caption>
    <thead>
      <tr><th scope="col">Name</th><th scope="col">Value</th><th scope="col">Notes</th></tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>`;

test("blank data cells are flagged in Table structure", async () => {
  const rows = await healthRows(`
    <h1>Sentence case main heading here</h1>
    <p>Intro text for the fixture page.</p>
    ${dataTable(`
      <tr><th scope="row">Alpha</th><td>10</td><td></td></tr>
      <tr><th scope="row">Beta</th><td>n/a</td><td>&nbsp;</td></tr>
      <tr><th scope="row">Gamma</th><td>0</td><td><img src="dot.png" alt="dot" width="4" height="4"></td></tr>
      <tr><th scope="row">Delta</th><td><a href="https://www.canada.ca">Example link</a></td><td>Filled</td></tr>
    `)}
    <p>Layout tables keep their spacer cells:</p>
    <table><tr><td>Left content</td><td></td><td>Right content</td></tr></table>
  `);
  assert.equal(
    rows["Table structure"].detail,
    "1 table with structural problems (blank data cells)."
  );
  assert.equal(rows["Table structure"].status, "Review");
});

test("filled data tables pass Table structure", async () => {
  const rows = await healthRows(`
    <h1>Sentence case main heading here</h1>
    <p>Intro text for the fixture page.</p>
    ${dataTable(`
      <tr><th scope="row">Alpha</th><td>10</td><td>Complete</td></tr>
      <tr><th scope="row">Beta</th><td>n/a</td><td>No data</td></tr>
    `)}
  `);
  assert.equal(rows["Table structure"].status, "Pass");
  assert.equal(
    rows["Table structure"].detail,
    "No problems in the structure of any table."
  );
});

test("title case headings are flagged, sentence case is not", async () => {
  const rows = await healthRows(`
    <h1>Sentence case main heading here</h1>
    <h2>Preventing Carbon Monoxide Poisoning In Your Home</h2>
    <p>Body text follows the headings.</p>
    <h2>Public Health Agency of Canada</h2>
    <p>More body text follows here.</p>
    <h2>Symptoms and treatment of illness</h2>
    <p>Final body text.</p>
  `);
  assert.match(rows["Heading and title style"].detail, /1 title or heading uses title case/);
  assert.equal(rows["Heading and title style"].status, "Review");
});

test("sentence case headings pass Heading and title style", async () => {
  const rows = await healthRows(`
    <h1>Sentence case main heading here</h1>
    <p>Body text follows the heading.</p>
    <h2>Symptoms and treatment of illness</h2>
    <p>More body text follows here.</p>
  `);
  assert.equal(rows["Heading and title style"].status, "Pass");
});

test("acronyms used before being spelled out are flagged", async () => {
  const rows = await healthRows(`
    <h1>Testing in the laboratory</h1>
    <p>A PCR test can detect the virus in a sample.</p>
    <p>Every PCR result is reviewed by laboratory staff.</p>
    <p>PCR testing takes about one day to complete.</p>
  `);
  assert.match(rows["Acronyms spelled out"].detail, /PCR/);
  assert.equal(rows["Acronyms spelled out"].status, "Review");
});

test("acronyms spelled out at first use pass", async () => {
  const rows = await healthRows(`
    <h1>Testing in the laboratory</h1>
    <p>The polymerase chain reaction (PCR) test can detect the virus.</p>
    <p>Every PCR result is reviewed by laboratory staff.</p>
    <p>PCR testing takes about one day to complete.</p>
  `);
  assert.equal(rows["Acronyms spelled out"].status, "Pass");
});

test("the page health checklist keeps all 25 checks", async () => {
  const page = await loadPage({
    html: pageHtml({
      body: `
        <h1>Sentence case main heading here</h1>
        <p>Body text follows the heading.</p>
      `,
    }),
    settings: { pageHealth: true },
  });
  const { document } = page;
  try {
    const toggle = await waitFor(() => document.querySelector(".gcpro-health-toggle"));
    toggle.click();
    await waitFor(() => document.querySelector(".gcpro-health-name"));

    assert.match(
      document.querySelector(".gcpro-health-summary").textContent,
      /of 25 checks passed/
    );
    assert.equal(document.querySelectorAll(".gcpro-health-name").length, 25);
  } finally {
    page.close();
  }
});

test("toggling Page Health off and on does not refetch the AEM provider", async () => {
  const page = await loadPage({
    html: pageHtml({
      body: `
        <h1>Sentence case main heading here</h1>
        <p>Body text follows the heading.</p>
      `,
    }),
    settings: { pageHealth: false },
  });
  const { document } = page;
  try {
    // Let the content script finish its initial sync and register its
    // storage listener before toggling, or the change event is missed.
    await new Promise((resolve) => setTimeout(resolve, 100));
    let fetches = 0;
    page.window.fetch = async () => {
      fetches += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ gcBranch: "Test Branch", gcGuid: "guid-1" }),
        text: async () => "{}",
      };
    };

    async function providerDetail() {
      const toggle = await waitFor(() =>
        document.querySelector(".gcpro-health-toggle")
      );
      toggle.click();
      await waitFor(() => document.querySelector(".gcpro-health-name"));
      for (const li of document.querySelectorAll(".gcpro-health-panel li")) {
        if (li.querySelector(".gcpro-health-name")?.textContent.trim() === "Content provider") {
          return li.querySelector(".gcpro-health-detail")?.textContent || "";
        }
      }
      return "";
    }

    await page.setSetting("pageHealth", true);
    await waitFor(() => /Test Branch/.test(document.body.textContent) || fetches > 0);
    const firstDetail = await providerDetail();
    assert.match(firstDetail, /Test Branch/);
    const firstFetches = fetches;
    assert.equal(firstFetches, 1);

    await page.setSetting("pageHealth", false);
    await waitFor(() => !document.querySelector(".gcpro-health"));

    await page.setSetting("pageHealth", true);
    const secondDetail = await providerDetail();
    assert.match(secondDetail, /Test Branch/);
    assert.equal(fetches, firstFetches);
  } finally {
    page.close();
  }
});

