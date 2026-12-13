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
