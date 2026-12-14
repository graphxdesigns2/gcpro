import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPage, pageHtml, waitFor } from "./harness.mjs";

test("date modified moves to the top of main and restores", async () => {
  const page = await loadPage({
    html: pageHtml({
      body: `
        <h1 id="wb-cont">Example page title</h1>
        <p>Intro paragraph.</p>
        <div id="wb-dtmd"><p>Date modified: 2025-07-28</p></div>
      `,
    }),
    settings: { dateAtTop: true },
  });
  const { document } = page;
  try {
    const wrapper = await waitFor(() => document.querySelector(".gcpro-datemod"));
    const main = document.querySelector("main");
    assert.equal(wrapper.parentElement, main);
    assert.equal(main.firstElementChild, wrapper);
    assert.ok(wrapper.querySelector("#wb-dtmd"));

    await page.setSetting("dateAtTop", false);
    await waitFor(() => !document.querySelector(".gcpro-datemod"));
    assert.equal(document.querySelector("#wb-dtmd").parentElement, main);
  } finally {
    page.close();
  }
});

test("back to top adds and removes the button, in the page language", async () => {
  const page = await loadPage({
    html: pageHtml({
      lang: "fr",
      body: "<h1 id=\"wb-cont\">Titre de la page</h1><p>Texte.</p>",
    }),
    settings: { backToTop: true },
  });
  const { document } = page;
  try {
    const button = await waitFor(() => document.querySelector(".gcpro-top"));
    assert.equal(button.getAttribute("aria-label"), "Haut de la page");
    assert.equal(button.type, "button");

    await page.setSetting("backToTop", false);
    await waitFor(() => !document.querySelector(".gcpro-top"));
  } finally {
    page.close();
  }
});

test("anchor links copy buttons skip nav, landmarks and repeated ids", async () => {
  const page = await loadPage({
    html: pageHtml({
      body: `
        <h1 id="wb-cont">Example page title</h1>
        <h2 id="first-section">First section</h2>
        <p>Text.</p>
        <h2 id="second-section">Second section</h2>
        <p>More text.</p>
        <h2 id="second-section">Repeated id</h2>
        <nav><h2 id="nav-heading">Navigation heading</h2></nav>
      `,
    }),
    settings: { anchorLinks: true },
  });
  const { document } = page;
  try {
    await waitFor(() => document.querySelector(".gcpro-anchor"));
    const ids = [...document.querySelectorAll(".gcpro-anchor")].map(
      (button) => button.closest("h1, h2, h3, h4, h5, h6")?.id
    );
    assert.deepEqual(ids, ["first-section", "second-section"]);

    const heading = document.getElementById("first-section");
    assert.equal(heading.getAttribute("aria-label"), "First section");

    await page.setSetting("anchorLinks", false);
    await waitFor(() => !document.querySelector(".gcpro-anchor"));
    assert.equal(heading.hasAttribute("aria-label"), false);
  } finally {
    page.close();
  }
});

test("environment switcher mounts on the live host and removes cleanly", async () => {
  const page = await loadPage({
    html: pageHtml({
      body: "<h1 id=\"wb-cont\">Example page title</h1><p>Text.</p>",
    }),
    settings: { environmentSwitcher: true },
  });
  const { document } = page;
  try {
    const bar = await waitFor(() => document.querySelector(".gcpro-env"));
    assert.equal(bar.dataset.environment, "live");
    const [live, preview] = bar.querySelectorAll(".gcpro-env-switch");
    assert.equal(live.textContent, "Live");
    assert.equal(live.getAttribute("aria-checked"), "true");
    assert.equal(preview.textContent, "Preview");
    assert.equal(preview.getAttribute("aria-checked"), "false");

    assert.equal(
      page.window.eval("environmentUrl('preview')"),
      "https://canada-preview.adobecqms.net/en/test/page.html"
    );
    assert.equal(page.window.eval("environmentUrl('live')"), null);

    await page.setSetting("environmentSwitcher", false);
    await waitFor(() => !document.querySelector(".gcpro-env"));
  } finally {
    page.close();
  }
});

test("link checker flags a missing anchor and reports the count", async () => {
  const page = await loadPage({
    html: pageHtml({
      body: `
        <h1 id="wb-cont">Example page title</h1>
        <p><a href="https://www.canada.ca/en/test/other.html">Other page</a></p>
        <p><a href="#missing-section">Missing section</a></p>
        <p><a href="#real-section">Real section</a></p>
        <h2 id="real-section">Real section</h2>
      `,
    }),
    settings: { linkChecker: true },
  });
  const { document } = page;
  try {
    await waitFor(() =>
      /1 broken link/.test(
        document.querySelector(".gcpro-linkcheck-label")?.textContent || ""
      )
        ? document.querySelector(".gcpro-linkcheck")
        : null
    );

    const missing = document.querySelector('a[href="#missing-section"]');
    assert.equal(missing.dataset.gcproLink, "broken");
    assert.match(missing.getAttribute("title"), /Missing anchor/);
    assert.equal(
      document.querySelector('a[href="#real-section"]').dataset.gcproLink,
      undefined
    );

    await page.setSetting("linkChecker", false);
    await waitFor(() => !document.querySelector(".gcpro-linkcheck"));
    assert.equal(missing.dataset.gcproLink, undefined);
  } finally {
    page.close();
  }
});

test("link checker verifies fragments on other canada.ca pages", async () => {
  const fetched = [];
  const page = await loadPage({
    html: pageHtml({
      body: `
        <h1 id="wb-cont">Example page title</h1>
        <p><a href="https://www.canada.ca/en/test/other.html#exists">Existing section elsewhere</a></p>
        <p><a href="https://www.canada.ca/en/test/other.html#missing">Missing section elsewhere</a></p>
        <p><a href="https://www.canada.ca/en/test/other.html">Other page without a fragment</a></p>
        <p><a href="https://example.com/elsewhere.html#missing">External fragment</a></p>
      `,
    }),
    settings: { linkChecker: true },
    fetchHtml: async (url) => {
      fetched.push(url);
      return url.includes("/en/test/other.html")
        ? pageHtml({
            body: `
              <h1 id="wb-cont">Other page</h1>
              <h2 id="exists">Existing section</h2>
              <p>Text.</p>
            `,
          })
        : null;
    },
  });
  const { document } = page;
  try {
    await waitFor(
      () =>
        /1 broken link/.test(
          document.querySelector(".gcpro-linkcheck-label")?.textContent || ""
        ) &&
        document.querySelector('a[href$="#missing"]')?.dataset.gcproLink === "broken"
          ? document.querySelector(".gcpro-linkcheck")
          : null,
      { timeoutMs: 10000 }
    );

    const missing = document.querySelector(
      'a[href="https://www.canada.ca/en/test/other.html#missing"]'
    );
    assert.equal(missing.dataset.gcproLink, "broken");
    assert.match(missing.getAttribute("title"), /Missing anchor/);

    const exists = document.querySelector(
      'a[href="https://www.canada.ca/en/test/other.html#exists"]'
    );
    assert.equal(exists.dataset.gcproLink, undefined);

    // External fragments keep the page-only check (no fetch for the anchor).
    const external = document.querySelector(
      'a[href="https://example.com/elsewhere.html#missing"]'
    );
    assert.equal(external.dataset.gcproLink, undefined);
    assert.equal(fetched.some((u) => u.includes("example.com")), false);

    // Both fragments on the same page share one download of that page.
    assert.equal(
      fetched.filter((u) => u === "https://www.canada.ca/en/test/other.html").length,
      1
    );
  } finally {
    page.close();
  }
});
