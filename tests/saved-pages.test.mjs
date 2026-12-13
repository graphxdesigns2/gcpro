import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPage, pageHtml, waitFor } from "./harness.mjs";

const ORIGINAL_BODY = `
  <h1>Benefits for families</h1>
  <p>Alpha paragraph about eligibility.</p>
  <h2>Separator one</h2>
  <p>Bravo paragraph that stays.</p>
  <p>Bravo detail that gets removed.</p>
  <h2>Separator two</h2>
  <p>Delta paragraph that gets reworded.</p>
`;

/**
 * The diff view pairs deletions with insertions between two matches, so this
 * body produces one of each kind: Alpha and Delta are reworded, the Bravo
 * detail is removed, and Echo is new.
 */
const CHANGED_BODY = `
  <h1>Benefits for families</h1>
  <p>Alpha paragraph about eligibility, reworded.</p>
  <h2>Separator one</h2>
  <p>Bravo paragraph that stays, reworded.</p>
  <h2>Separator two</h2>
  <p>Delta paragraph that gets reworded twice.</p>
  <p>Echo paragraph added later.</p>
`;

const originalHtml = pageHtml({ body: ORIGINAL_BODY, modified: "2025-07-01" });

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

async function open(html, options = {}) {
  return loadPage({ html, ...options });
}

/** Save the page through the popup's message path and return its entry. */
async function savePage(page) {
  const result = await page.sendRuntimeMessage({ type: "gcpro:save-page" });
  assert.equal(result.ok, true);
  assert.equal(result.saved, true);
  const pages = page.settings.savedPages;
  const key = Object.keys(pages || {})[0];
  assert.ok(key, "the saved page is stored");
  return { pages, key, entry: pages[key] };
}

/** Revisit with the saved list exactly as the first visit left it. */
function revisit(pages, html = originalHtml, options = {}) {
  return open(html, { settings: { savedPages: clone(pages) }, ...options });
}

async function waitForSavedWrite(page) {
  return waitFor(() =>
    page.writes.some((write) => "savedPages" in write) ? true : null
  );
}

function seedPages(count) {
  const pages = {};
  for (let i = 1; i <= count; i += 1) {
    pages[`guid:seed-${i}`] = {
      canonicalUrl: `https://example.test/seed/${i}`,
      title: `Seed page ${i}`,
      url: `https://example.test/seed/${i}`,
      savedAt: i,
      lastCheckedAt: i,
      lastStatus: "unchanged",
      blocks: [{ t: "p", text: `Seed paragraph ${i}` }],
      hash: `seed-hash-${i}`,
    };
  }
  return pages;
}

test("saving stores a comparable fingerprint and saving again removes it", async () => {
  const page = await open(originalHtml);
  try {
    const { pages, key, entry } = await savePage(page);

    assert.equal(key, "https://www.canada.ca/en/test/page.html");
    assert.equal(entry.canonicalUrl, key);
    assert.equal(entry.title, "Test page - Canada.ca");
    assert.equal(entry.lang, "en");
    assert.equal(entry.modified, "2025-07-01");
    assert.equal(entry.lastStatus, "unchanged");
    assert.equal(entry.dismissedHash, "");
    assert.match(entry.hash, /^(?:[0-9a-f]{64}|fnv:[0-9a-f]+)$/);
    assert.ok(entry.savedAt > 0);
    assert.ok(entry.blocks.length >= 6);
    assert.ok(
      entry.blocks.some((block) => block.text.includes("Alpha paragraph")),
      "block texts are stored for the diff"
    );
    assert.equal(entry.blocks[0].t, "h1");

    const removed = await page.sendRuntimeMessage({ type: "gcpro:save-page" });
    assert.equal(removed.ok, true);
    assert.equal(removed.saved, false);
    assert.equal(Object.keys(page.settings.savedPages).length, 0);
  } finally {
    page.close();
  }
});

test("an unchanged revisit records the check without a pill", async () => {
  const first = await open(originalHtml);
  let pages;
  let savedAt;
  try {
    const saved = await savePage(first);
    pages = saved.pages;
    savedAt = saved.entry.savedAt;
  } finally {
    first.close();
  }

  const second = await revisit(pages);
  try {
    await waitForSavedWrite(second);
    const entry = Object.values(second.settings.savedPages)[0];
    assert.equal(entry.lastStatus, "unchanged");
    assert.ok(entry.lastCheckedAt >= savedAt);
    assert.equal(second.document.querySelector(".gcpro-saved-pill"), null);
  } finally {
    second.close();
  }
});

test("a changed page raises the pill and the panel lists added, removed and modified blocks", async () => {
  const first = await open(originalHtml);
  let pages;
  try {
    pages = (await savePage(first)).pages;
  } finally {
    first.close();
  }

  const second = await revisit(pages, pageHtml({ body: CHANGED_BODY, modified: "2025-07-01" }));
  try {
    const pill = await waitFor(() => second.document.querySelector(".gcpro-saved-pill"));
    assert.match(pill.textContent, /This page changed since you saved it on /);
    assert.equal(
      Object.values(second.settings.savedPages)[0].lastStatus,
      "changed"
    );

    pill.querySelector(".gcpro-saved-pill-btn").click();
    const panel = await waitFor(() => second.document.querySelector(".gcpro-saved-panel"));
    assert.match(
      panel.querySelector(".gcpro-saved-summary").textContent,
      /1 added · 1 removed · 3 modified/
    );

    const sectionTitles = [...panel.querySelectorAll(".gcpro-saved-section-title")].map(
      (title) => title.textContent
    );
    assert.deepEqual(sectionTitles, ["Added", "Removed", "Modified"]);
    assert.equal(panel.querySelectorAll(".gcpro-saved-entry").length, 5);

    assert.equal(second.document.querySelectorAll(".gcpro-saved-added").length, 1);
    assert.equal(second.document.querySelectorAll(".gcpro-saved-modified").length, 3);
    assert.equal(second.document.querySelectorAll(".gcpro-saved-removed-note").length, 1);

    panel.querySelector(".gcpro-saved-panel-close").click();
    assert.equal(second.document.querySelector(".gcpro-saved-panel"), null);
    assert.equal(second.document.querySelectorAll(".gcpro-saved-modified").length, 0);
    assert.equal(second.document.querySelectorAll(".gcpro-saved-removed-note").length, 0);
  } finally {
    second.close();
  }
});

test("a date-only republish says the content is unchanged", async () => {
  const first = await open(originalHtml);
  let pages;
  try {
    pages = (await savePage(first)).pages;
  } finally {
    first.close();
  }

  const second = await revisit(
    pages,
    pageHtml({ body: ORIGINAL_BODY, modified: "2025-08-15" })
  );
  try {
    const pill = await waitFor(() => second.document.querySelector(".gcpro-saved-pill"));
    assert.match(pill.textContent, /Republished since you saved it on /);
    assert.match(pill.textContent, /content looks unchanged/);
    assert.equal(
      Object.values(second.settings.savedPages)[0].lastStatus,
      "date-only"
    );
  } finally {
    second.close();
  }
});

test("saving beyond the page limit drops the oldest saved page", async () => {
  const seeds = seedPages(50);
  const page = await open(originalHtml, { settings: { savedPages: seeds } });
  try {
    const result = await page.sendRuntimeMessage({ type: "gcpro:save-page" });
    assert.equal(result.ok, true);

    const pages = page.settings.savedPages;
    assert.equal(Object.keys(pages).length, 50);
    assert.equal(pages["guid:seed-1"], undefined, "the oldest page is dropped");
    assert.ok(pages["https://www.canada.ca/en/test/page.html"]);
  } finally {
    page.close();
  }
});

test("a quota error drops the older half and retries the save", async () => {
  const seeds = seedPages(10);
  const page = await open(originalHtml, {
    settings: { savedPages: seeds },
    failStorageSet: 1,
  });
  try {
    const result = await page.sendRuntimeMessage({ type: "gcpro:save-page" });
    assert.equal(result.ok, true, "the save succeeds on the retry");

    const pages = page.settings.savedPages;
    assert.equal(Object.keys(pages).length, 5);
    assert.ok(pages["https://www.canada.ca/en/test/page.html"]);
    assert.equal(pages["guid:seed-1"], undefined);
    assert.equal(pages["guid:seed-5"], undefined);
    assert.equal(pages["guid:seed-6"], undefined);
    assert.ok(pages["guid:seed-7"], "the newest seeds survive");
  } finally {
    page.close();
  }
});
