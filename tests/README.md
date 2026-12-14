# GCPro tests

Automated fixture tests for the real content scripts (`src/features/` then
`src/content.js`, in the manifest's load order), run in a jsdom DOM with a
mock of the WebExtension APIs (`harness.mjs`, modelled on `demo/mock.js`).
The harness injects the scripts as `<script>` elements so they share one
global scope, the way Firefox loads a multi-file content script. Run them with:

```bash
npm test
```

## Coverage

- **Page Health** (`health.test.mjs`): table blank-cell detection,
  title-case vs sentence-case headings, acronym spelling-out, the
  checklist keeping all 25 checks, and toggling off/on reusing the
  cached AEM provider instead of refetching it.
- **Live / preview sync** (`sync.test.mjs`): chip states for differing and
  matching preview content, no chip when nothing can be compared, and the
  per-tab cache: a revisit with unchanged AEM stamps reuses cached HTML,
  an edited preview or a failed JSON lookup forces a fresh download, and
  a failed page fetch writes nothing.
- **Compare EN/FR** (`compare.test.mjs`): a numbers-only difference is
  reported; agreeing numbers report no differences; the Word report builds a
  stored-zip .docx from the comparison, the copyable text report names the
  difference, and the export filename follows the page title.
- **Saved pages** (`saved-pages.test.mjs`): saving stores a fingerprint and
  saving again removes it, an unchanged revisit records the check without a
  pill, a changed page raises the pill and the diff panel reports added,
  removed and modified blocks (including blocks added at the end), a
  date-only republish says the content is unchanged, and the 50-page limit
  and quota-retry fallback drop the oldest entries.
- **Extracted features** (`features.test.mjs`): date-modified relocation and
  restore, the back-to-top button in the page language, anchor copy
  buttons skipping nav, landmarks and repeated ids, the environment
  switcher mounting on the live host with correct switch targets, the
  link checker flagging a missing anchor, and fragments on other
  canada.ca pages verified against the downloaded page.
- **Release verification** (`release.test.mjs`): the public
  `updates.json`/`.xpi` checks accept a correct release and reject the
  known silent-failure shapes: mismatched hash, the old
  `sha512=<base64>` form, unsigned or wrong-version archives, a
  non-HTTPS link, and a link on a different host. Also covers waiting for
  Pages to publish.

## Limits

- jsdom has no layout or paint, so tests assert on DOM structure and text,
  never geometry, scroll behaviour, or animation. Contrast checks
  therefore no-op here (elements have no client rects).
- This is not a real Firefox profile: Firefox-only API behaviour still
  needs the manual smoke check in `about:debugging` before a release.
- Expected values are hand-written from verified live-page audits, not
  snapshotted from current output, so the suite flags behaviour changes
  instead of enshrining them.

`tests/` is excluded from the shipped `.xpi` via `web-ext-config.mjs`.
