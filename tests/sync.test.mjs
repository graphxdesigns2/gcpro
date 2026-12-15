import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPage, pageHtml, waitFor } from "./harness.mjs";

const liveBody = `
  <h1>Example heading</h1>
  <p>First paragraph of the example page.</p>
  <p>Second paragraph stays the same in both versions.</p>
`;
const previewBody = `
  <h1>Example heading</h1>
  <p>First paragraph of the example page, reworded in preview.</p>
  <p>Second paragraph stays the same in both versions.</p>
  <p>An extra paragraph that only exists in preview.</p>
`;

const liveHtml = pageHtml({ body: liveBody });
const previewHtml = pageHtml({ body: previewBody });

const dates = (previewLater) => async (url) => {
  if (url.includes("canada-preview")) {
    return previewLater
      ? { "cq:lastModified": "Tue Jul 29 2025 09:15:00 GMT-0400" }
      : { "cq:lastModified": "Mon Jul 28 2025 10:26:02 GMT-0400" };
  }
  return {
    "cq:lastModified": "Mon Jul 28 2025 10:26:02 GMT-0400",
    gcLastPublished: "Mon Jul 28 2025 14:41:18 GMT-0400",
  };
};

function loadSync({ preview, previewLater = true, failHtml = false, failJson = false, url = "https://www.canada.ca/en/test/page.html" }) {
  return loadPage({
    html: liveHtml,
    url,
    settings: { unpublishedChanges: true },
    fetchHtml: async (url) =>
      failHtml ? null : url.includes("canada-preview") ? preview : liveHtml,
    fetchJson: failJson ? async () => null : dates(previewLater),
  });
}

test("differing preview content shows Out of sync with no button on live", async () => {
  const page = await loadSync({ preview: previewHtml });
  try {
    const chip = await waitFor(() => page.document.querySelector(".gcpro-unpub"));
    await waitFor(() =>
      chip.textContent.includes("Out of sync") ? chip : null
    );
    assert.equal(chip.querySelector("button"), null);
  } finally {
    page.close();
  }
});

test("differing preview content shows only Out of sync on preview", async () => {
  const page = await loadSync({
    preview: previewHtml,
    url: "https://canada-preview.adobecqms.net/en/test/page.html",
  });
  try {
    const chip = await waitFor(() => page.document.querySelector(".gcpro-unpub"));
    await waitFor(() => (chip.textContent.includes("Out of sync") ? chip : null));
    assert.equal(chip.textContent.trim(), "Out of sync");
    assert.equal(chip.querySelector("button"), null);
  } finally {
    page.close();
  }
});

test("matching preview content shows In sync", async () => {
  const page = await loadSync({ preview: liveHtml, previewLater: false });
  try {
    const chip = await waitFor(() => page.document.querySelector(".gcpro-unpub"));
    await waitFor(() => (chip.textContent.includes("In sync") ? chip : null));
    assert.match(chip.textContent, /In sync/);
    assert.doesNotMatch(chip.textContent, /Out of sync/);
  } finally {
    page.close();
  }
});

test("a newer preview stamp shows Out of sync even when blocks match", async () => {
  const page = await loadSync({ preview: liveHtml, previewLater: true });
  try {
    const chip = await waitFor(() => page.document.querySelector(".gcpro-unpub"));
    await waitFor(() => (chip.textContent.includes("Out of sync") ? chip : null));
  } finally {
    page.close();
  }
});

test("a stale gcLastPublished does not stick at Out of sync after publish", async () => {
  // The page was first published in 2023; gcLastPublished never moved when
  // it was republished in 2026 with the preview edit. Live's own
  // cq:lastModified carries the published edit, so the pages are in sync.
  const page = await loadPage({
    html: liveHtml,
    url: "https://www.canada.ca/en/test/page.html",
    settings: { unpublishedChanges: true },
    fetchHtml: async () => liveHtml,
    fetchJson: async (url) =>
      url.includes("canada-preview")
        ? { "cq:lastModified": "Tue Dec 15 2026 11:12:00 GMT-0500" }
        : {
            "cq:lastModified": "Tue Dec 15 2026 11:12:00 GMT-0500",
            gcLastPublished: "Mon Oct 30 2023 10:56:00 GMT-0400",
          },
  });
  try {
    const chip = await waitFor(() => page.document.querySelector(".gcpro-unpub"));
    await waitFor(() => (chip.textContent.includes("In sync") ? chip : null));
    assert.doesNotMatch(chip.textContent, /Out of sync/);
  } finally {
    page.close();
  }
});

test("a preview edit newer than live's last-modified stamp is Out of sync", async () => {
  const page = await loadPage({
    html: liveHtml,
    url: "https://www.canada.ca/en/test/page.html",
    settings: { unpublishedChanges: true },
    fetchHtml: async () => liveHtml,
    fetchJson: async (url) =>
      url.includes("canada-preview")
        ? { "cq:lastModified": "Tue Dec 15 2026 12:00:00 GMT-0500" }
        : {
            "cq:lastModified": "Tue Dec 15 2026 11:12:00 GMT-0500",
            gcLastPublished: "Mon Oct 30 2023 10:56:00 GMT-0400",
          },
  });
  try {
    const chip = await waitFor(() => page.document.querySelector(".gcpro-unpub"));
    await waitFor(() => (chip.textContent.includes("Out of sync") ? chip : null));
  } finally {
    page.close();
  }
});

test("a different Date modified line shows Out of sync", async () => {
  const dated = (date) =>
    pageHtml({
      body:
        liveBody +
        `<div class="pagedetails"><dl><dt>Date modified:</dt><dd><time>${date}</time></dd></dl></div>`,
    });
  const page = await loadPage({
    html: dated("2025-07-28"),
    url: "https://www.canada.ca/en/test/page.html",
    settings: { unpublishedChanges: true },
    fetchHtml: async (url) =>
      url.includes("canada-preview") ? dated("2025-07-29") : dated("2025-07-28"),
    fetchJson: dates(false),
  });
  try {
    const chip = await waitFor(() => page.document.querySelector(".gcpro-unpub"));
    await waitFor(() => (chip.textContent.includes("Out of sync") ? chip : null));
    assert.match(chip.title, /Date modified differs/);
  } finally {
    page.close();
  }
});

test("a preview fetch redirected to live falls back to the stamps", async () => {
  const page = await loadPage({
    html: liveHtml,
    url: "https://www.canada.ca/en/test/page.html",
    settings: { unpublishedChanges: true },
    fetchHtml: async (url) =>
      url.includes("canada-preview")
        ? { html: liveHtml, url: "https://www.canada.ca/en/test/page.html" }
        : liveHtml,
    fetchJson: dates(true),
  });
  try {
    const chip = await waitFor(() => page.document.querySelector(".gcpro-unpub"));
    await waitFor(() => (chip.textContent.includes("Out of sync") ? chip : null));
  } finally {
    page.close();
  }
});

test("no chip is shown when neither content nor dates can be compared", async () => {
  const page = await loadSync({ preview: previewHtml, failHtml: true, failJson: true });
  try {
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(page.document.querySelector(".gcpro-unpub"), null);
  } finally {
    page.close();
  }
});

/* --- per-tab cache ------------------------------------------------- */

const CACHE_PREFIX = "gcpro-sync:";

/** Like loadSync, but counts the background fetches it serves. */
async function openSync({
  preview,
  previewLater = true,
  previewStamp = null,
  seedSession = {},
  failHtml = false,
  failJson = false,
}) {
  const counts = { html: 0, json: 0 };
  const page = await loadPage({
    html: liveHtml,
    url: "https://www.canada.ca/en/test/page.html",
    settings: { unpublishedChanges: true },
    seedSession,
    fetchHtml: async (url) => {
      counts.html++;
      return failHtml ? null : url.includes("canada-preview") ? preview : liveHtml;
    },
    fetchJson: async (url) => {
      counts.json++;
      if (failJson) return null;
      if (previewStamp && url.includes("canada-preview")) {
        return { "cq:lastModified": previewStamp };
      }
      return dates(previewLater)(url);
    },
  });
  const chip = await waitFor(() => page.document.querySelector(".gcpro-unpub"));
  return { page, counts, chip };
}

test("a revisit with unchanged stamps reuses cached HTML", async () => {
  const first = await openSync({ preview: previewHtml });
  let session;
  try {
    await waitFor(() => (first.chip.textContent.includes("Out of sync") ? true : null));
    session = first.page.sessionEntries();
  } finally {
    first.page.close();
  }
  assert.ok(
    Object.keys(session).some((key) => key.startsWith(CACHE_PREFIX)),
    "first visit writes the cache"
  );

  const second = await openSync({ preview: previewHtml, seedSession: session });
  try {
    await waitFor(() => (second.chip.textContent.includes("Out of sync") ? true : null));
    assert.equal(second.counts.html, 0, "no page HTML is downloaded again");
    assert.equal(second.counts.json, 2, "both stamps are re-checked");
  } finally {
    second.page.close();
  }
});

test("a preview edit invalidates the cached copy", async () => {
  const first = await openSync({ preview: previewHtml, previewLater: false });
  let session;
  try {
    await waitFor(() => (first.chip.textContent.includes("Out of sync") ? true : null));
    session = first.page.sessionEntries();
  } finally {
    first.page.close();
  }

  // Preview is edited, then re-activated with content that now matches live.
  // The new stamp differs from the cached one (invalidating the cache) but
  // is still before the live publish stamp, so the pages stay in sync.
  const second = await openSync({
    preview: liveHtml,
    previewStamp: "Mon Jul 28 2025 12:00:00 GMT-0400",
    seedSession: session,
  });
  try {
    await waitFor(() => (second.chip.textContent.includes("In sync") ? true : null));
    assert.equal(second.counts.html, 2, "stale HTML is fetched again");
    assert.doesNotMatch(second.chip.textContent, /Out of sync/);
  } finally {
    second.page.close();
  }
});

test("a failed JSON lookup never trusts the cache", async () => {
  const first = await openSync({ preview: previewHtml });
  let session;
  try {
    await waitFor(() => (first.chip.textContent.includes("Out of sync") ? true : null));
    session = first.page.sessionEntries();
  } finally {
    first.page.close();
  }

  // The cached copy says Out of sync; fresh pages match, but no stamp can
  // confirm the cache is current, so the pages must be fetched again.
  const second = await openSync({
    preview: liveHtml,
    seedSession: session,
    failJson: true,
  });
  try {
    await waitFor(() => (second.chip.textContent.includes("In sync") ? true : null));
    assert.equal(second.counts.html, 2);
    assert.doesNotMatch(second.chip.textContent, /Out of sync/);
  } finally {
    second.page.close();
  }
});

test("a failed page fetch writes no cache entry", async () => {
  const page = await openSync({
    preview: liveHtml,
    previewLater: false,
    failHtml: true,
  });
  try {
    await waitFor(() => (page.chip.textContent.includes("In sync") ? true : null));
    const keys = Object.keys(page.page.sessionEntries());
    assert.ok(!keys.some((key) => key.startsWith(CACHE_PREFIX)));
  } finally {
    page.page.close();
  }
});
