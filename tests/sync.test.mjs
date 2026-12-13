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

function loadSync({ preview, previewLater = true, failHtml = false, failJson = false }) {
  return loadPage({
    html: liveHtml,
    url: "https://www.canada.ca/en/test/page.html",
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

test("no chip is shown when neither content nor dates can be compared", async () => {
  const page = await loadSync({ preview: previewHtml, failHtml: true, failJson: true });
  try {
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(page.document.querySelector(".gcpro-unpub"), null);
  } finally {
    page.close();
  }
});
