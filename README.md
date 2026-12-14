# GCPro

Unofficial enhancements for [canada.ca](https://www.canada.ca), as a Firefox extension.

> Not affiliated with, endorsed by, or produced by the Government of Canada.

## What it does

**Dark theme.** Turns canada.ca pages dark: page and surface colours, header,
mega menu (both the menu column and the flyout panel), feature cards, the
"Most requested" and "Your government" home sections, search field, wells,
tables, sorted (DataTables) tables, footnotes, alerts, panels, breadcrumbs, code
blocks, tabs, pagination, the left section menu, subway navigation, collapsible
details, modals, image thumbnails, the page-details strip and the footer. The Government of Canada signature and
wordmark are inverted so they stay visible, and photos and banners are left
alone.

Theme landing pages (for example `/en/services/health.html`) are covered too:
the theme's left section menu, the "Most requested" band and the full-width
coloured strips that bleed past the content column are recoloured along with the
rest of the page.

Departmental landing pages that add their own stylesheet on top of GCWeb are
handled with narrow, site-specific rules: light hero washes (CRA, ECCC), the
Canada Strong campaign bands, Public Safety's white content card, IRCC and Visit
Canada alert strips, Global Affairs' "Most requested" band, the news table and
follow-us chip, DataTables filters and active rows, checkboxes and radios, pager
chips, status labels, the video progress bar and the home page "All services"
button.

GCDS web components, such as the page's date modified, are recoloured through
their own design tokens rather than by reaching into their shadow DOM.

Because the theme overrides WET 4 styling, a page can render differently from its
published appearance, and Page health results can include contrast failures
introduced by the theme. Turn the theme off to check a page as published.

**Date modified at top.** Moves the page's own "Date modified" line from the
page-details strip at the bottom to the top of the content, just above the page
title. Works with both the GCDS component and the older definition-list markup
used on some departmental sites. Off by default.

**Red footnotes.** Turns the in-body footnote reference markers and the return
markers in the notes section into red badges with a white number, so footnotes
stand out from body copy. The notes text keeps its normal colour. Off by
default.

**Back to top.** Adds a floating button at the bottom-right once you are about
one and a half screens down a page. Clicking it scrolls to the top and moves
focus to the page title, so keyboard and screen-reader users land there too.
The button hides near the footer and in print, and its label follows the page
language ("Back to top" or "Haut de la page"). Off by default.

**Environment switcher.** Adds a compact horizontal Live / Preview bar. Picking
Preview opens the same page on `canada-preview.adobecqms.net`, and picking Live
returns to `www.canada.ca`; the path, query string and fragment are kept, so the
bar also appears on the preview site. The selected environment is marked with a
highlight that slides between the two options. Drag the bar by its grip to move
it anywhere on the screen; it stays inside the viewport, remembers where you
left it, and can also be moved with the arrow keys while the grip has focus. The
bar stays in English on every page and follows the dark theme, and stays out of print. Off by
default.

**Copy anchor links.** Adds a small link button to the left of every heading
that has an anchor. Clicking it copies the full page URL with that anchor: the
icon smoothly becomes a checkmark, the button turns green, and a short "Anchor
link copied" message appears at the bottom of the screen. The button's text
and that message stay in English on French pages too. Headings inside
navigation, links and accordion toggles are left alone. Off by default.

**Broken link checker.** Checks the page's links and flags the ones that fail. A
broken link gets a red box, a wavy red underline and a tooltip with the reason; a
link that could not be verified (a timeout, a 403 or 429, a server error) gets a
dotted amber underline instead, and is listed separately as "Not verified" rather
than counted as broken. A small pill at the bottom-left stays visible for as
long as the feature is on: it shows progress while the links are checked, then
the result — red when something is broken, amber when nothing is broken but some
links could not be verified, and green when every link works. It opens a panel
listing each problem with its address, status and how many places use it. Clicking a row opens any collapsed box around the link, jumps to it and flashes it; the arrow
button opens the address in a new tab. **Recheck** runs the pass again after a
page update. In-page `#fragment` links are checked against the page's own ids,
so a missing anchor is caught without a request. Links on the page's own site
are tested by the page itself, so they work even before Firefox grants the
extension host access. External links are counted but skipped until access to
other sites is granted; switching the checker on asks for that access once, and
the popup can ask again later. Off by default.

**Page health.** Adds a score card at the bottom-left, above the link
checker: a transparent-centred ring, the label, the score and a chip counting
the checks to review. Its ring is split into green passes, amber warnings and
red failures, so a page that is not fully healthy shows the mix; a perfect page
is a single green ring and the chip disappears. Clicking it opens a checklist grouped
into Metadata, Structure, Accessibility, Bilingual and
Content: the page title, description and its 130-character length, keywords,
content provider and language; a single H1, heading order, empty headings and duplicate ids; image alt
text, link names, generic link text, table captions, headers, scope in simple
tables, id/headers associations in complex tables, table structure and text
colour contrast; the
other-language link; heading and title style, link text quality, and PDF and
new-tab links that are not labelled. The score is the share of checks that pass,
with a warning worth half. Rows that point at something on the page open any
collapsed box around it, jump to it and flash it; a row that flags several
elements expands to list every one, and
each entry jumps to its element. Every flagged row links to the Canada.ca or WCAG
rule behind it, opening in a new tab. Long values — the page title, description,
keywords and content provider — show in full on hover or focus. Off by default.

**Saved pages.** The bookmark button in the popup header saves the current
page: its title, dates and content provider, a hash of its main-content blocks
and the block texts themselves (capped), kept in extension storage under
`savedPages`. Coming back to a saved page recomputes the fingerprint; if the
content (or just its date) has changed since saving, a pill at the bottom-left
says when you saved it, **View changes** lists the blocks that were added,
removed or modified (with word-level highlights) and the date change; the
changed blocks are also washed on the page itself — green for added, amber
for modified, with a dashed note where removed content used to sit — and a
map along the right edge marks each change's place in the page. Clicking a
map dot or a panel entry jumps to that block and flashes it; closing the
panel takes every mark back off. Dismissing the pill silences it until the
page changes again. The popup lists
saved pages with their last-known status — unchanged, republished unchanged,
or changed at the last visit — and the toolbar badge counts the changed ones.
Checks run only when you revisit a page; nothing is polled in the background.

**Live / preview sync.** A status chip at the bottom-right of live and preview
pages shows whether the two are in sync: green **In sync** on both hosts
when preview content matches live, amber **Out of sync** on both hosts
when any main-content block differs between the two versions (on preview
the chip also carries a **Live** button to the published version).
Hovering
shows the change counts and both modified dates. The comparison uses the
same block diff as saved pages; if a page fetch fails, it falls back to
comparing the modified dates from `jcr:content.json`, and if neither
works no chip is shown rather than a wrong one. This is a proxy for the
author-server workflow state, which the live site cannot see: preview
only updates when someone activates to preview, so edits that exist only
on the author server do not appear. Off by default.

**Compare EN / FR.** Shows the page and its other language version side by side,
with a dock at the bottom listing what differs: dates, the section outline, block
counts, table shapes, formatting, links and footnotes. The panel carries a
**Beta** tag, since its checks may still change. The dock has one tab per
issue — Dates, Headings, Blocks, Formatting, Tables, Links and Totals — each with
its number of issues, and only the chosen tab's rows are shown. The tab bar stays at the top of
the dock while the rows scroll, and the arrow keys, Home and End move between
tabs. Rows stay in reading order. Differences sit on one compact line each —
label, the EN and FR values, and a chevron when the row can jump.
Clicking a row scrolls both copies to the blocks that differ and highlights them,
so a link row lands on the paragraph that holds the extra or missing link rather
than on the section heading above it. The jump is immediate rather than animated,
so a block far down a long page appears at once instead of scrolling past
everything in between; the panes stay where they land instead of being nudged off
the block by their scroll sync. A row that cannot jump, such as a date only one
page states, keeps a short explanation underneath. The two copies scroll
together to the same place in their own pages, so when the pages keep their
sections in a different order the panes show different sections side by side
instead of skipping to the counterpart; the Headings tab reports each moved
section, and clicking its row jumps each copy to its own heading. Each pane
header names the section at the top of that copy, with a **Different section**
chip when the two tops are not counterparts, so a divergence is visible while
scrolling rather than smoothed over. A **Viewing options** button in the header opens a
menu with the three display choices in plain words, each applied at once and
remembered for the next comparison: **Margin labels** (Hide, Headings only —
the default — or All blocks; headings, tables, images and line breaks
(`<br>`) are named, and a paragraph's, list item's or definition term's tag is
revealed when you point at it), **Scrolling** (Same spot keeps each copy at
the same place in its own order, Match section moves the other copy to the
matching section, Independent leaves them alone), and **Equivalent
highlight** (Show or Hide). The menu's **Review preset** (headings only, same
spot, highlight on) and **Reading preset** (labels hidden, match section,
highlight off) set all three at once, and the Viewing options button's tooltip always
summarizes the current choices. Hovering or selecting
text in either copy boxes the block under the pointer and its equivalent in
the other copy — the paragraph, list item, heading or table holding the same
wording — in the same outline the French pane uses for its active block,
scrolling the equivalent into view when the pointer or selection settles on a
new block. A ruler between the
panes carries a marker per difference, coloured by issue type; clicking a
marker — or **Prev diff** / **Next diff** in the dock — jumps both copies to
that difference. A **Structural only** toggle at the end of the dock's tab bar
hides the Formatting tab and its rows, so a structural scan is not interrupted
by formatting-only differences. **Copy report** copies every difference as a
markdown note with both page addresses, the EN and FR values, the sections
involved and each explanation; **Download .docx** downloads the same findings
as a Word document — a summary table, then one marked-up table per difference
with the EN and FR values highlighted, the marked blocks' own text as context, and each explanation —
to hand to whoever fixes the source pages. Labels sit beside the block's own
column, so blocks inside side panels are labelled next to the panel rather than
in the page's far-left gutter. Translated wording itself is not compared, and
neither are image or document file names. A definition term or description that
holds its words directly, without a paragraph, is compared like a paragraph, so
text wrapped differently on the two pages is not reported as missing. A
paragraph that one page repeats under a second label is counted once by the
other version: the row names the extra paragraph, the label it sits under, and
where the other page keeps the same wording, instead of claiming the words are
missing. Jumping to that row highlights only the equivalent sentence in the
other page's longer paragraph, not the whole paragraph.

The French pane translates one block at a time. Point at or focus a paragraph,
heading, list item, definition term or description, or table and a small
**Translate** button appears at its top-right, inside the block; pressing it
replaces just that block's text with English, keeping links and inline
formatting where they are. The same button then reads **Show original** and
switches that block back on its own. A list
item nested in another list is translated on its own, without touching the outer
item. The first translation asks for the translation service's network access
and for consent to send website content, because the text is translated by
Google Translate. Nothing leaves the browser until the button is pressed, and
each block's original wording is kept so switching back is immediate.
Translation does not change the comparison's structural checks, which were
computed from the two source pages.

Switch each feature on or off from the toolbar popup, or try them on the
[demo page](#demo-page). The book button in the popup's header runs a short
guided tour of the popup itself, without changing any setting; the reload
button beside it reloads the current page bypassing the cache.

## How it works

`src/content.js` adds `gcpro-dark` to `<html>`; all dark styling lives in
`src/content.css` behind that class. Several settings touch the page: the date
modified setting moves the page's existing element into a wrapper at the top of
`<main>` and puts it back in its original place when switched off; back to top
adds a button of the extension's own; copy anchor links adds a button inside
each qualifying heading; the environment switcher adds a movable box; and page
health adds a score badge and its report. The
added elements are removed again when switched off. No page content is
rewritten, so removing the extension or switching a setting off restores the
page exactly.

The anchor button uses the Clipboard API, with a fallback for pages where it is
unavailable, which is why the extension asks for `clipboardWrite`.

The EN / FR comparison copies each page's `<main>` into a detached tree, strips
scripts, forms, navigation and the extension's own controls, and rewrites links
and images to absolute URLs. The two copies are shown side by side and scroll
together to the same place in their own pages: paired headings line up by rank
in each page's own order and the space between them is carried across in
proportion, so the other copy never skips ahead to a counterpart section in
the default Same spot scrolling; Match section instead follows the matching
section, and Independent leaves the copies independent. Each pane header tracks the
section at its top and flags when the two tops are not counterparts, and a
ruler between the panes maps every difference in both copies. A
margin label names the HTML element of a tagged block
in both copies — headings, paragraphs, list items, tables, images and line
breaks — placed beside the block's own column so side panels are labelled
where they sit. Only the outline is shown by default: paragraph, list item and
line break labels appear when their block is pointed at, and the Viewing options menu's
Margin labels choice can show every label or none. The dock compares dates, the heading
outline, block counts, table shapes, formatting and links, and puts each kind
behind its own tab so one can be read on its own; image and document file names
are not compared. The two outlines are aligned as sibling groups: a section
whose whole subtree holds the same counts of paragraphs, list items, tables and
images pairs with its counterpart even when one page keeps the recipes or
chapters in a different order, and the sections left over are aligned with
Needleman–Wunsch so a section inserted or removed on one page becomes one
difference instead of shifting every section after it. Pairing a moved section
does not hide the move: when sibling sections are kept in a different order,
the Headings tab reports each moved section with its position on both pages
and the section it follows on each, so the order can be fixed in the source
pages instead of being papered over in the comparison. A shared section number
also scores, so a heading whose wording is translated still pairs with its
counterpart; a heading that sits alone above a paired section, with no blocks of
its own, is read as a stacked label and marked on that section's heading instead
of being reported as a section that exists on one page only. A row inside a
subsection also names the recipe or chapter above it, so repeated labels such
as "Directions" stay distinguishable. When one page promotes a subsection that
the other keeps as a paragraph inside its parent, the two are folded into a
single row rather than reported as a missing section plus a block-count change.
Within a paired section
the blocks are aligned by tag as well, with wording that survives translation —
names, numbers and acronyms — breaking ties, so the paragraph, list item, table
or image that only one page has is the block marked in place, rather than the
section heading. Translated prose shares too little wording to match, so it
stays aligned by position. A table counts as one block, so paragraphs and lists
inside its cells are not marked separately. Paired tables are also compared by
shape: when their row or column counts differ, the dock adds a row with both
shapes and rings both tables, even when the section's block counts match.

Formatting is compared without reading the translated words. Within each paired
section the dock checks list nesting — how many items sit at each level, which
top-level item holds each nested list, and whether the lists are ordered or
unordered — plus bold, italic, underline, strikethrough, code, blockquotes,
disclosures, definition lists, callouts, horizontal rules and line breaks. A
list row reports the split, such as `8 top-level · 2 nested under item 7`
against `7 top-level · 3 nested under item 6`, and marks both nested lists.
Each other formatting row names the kind and section, marks the matching
elements, and jumps to the first one; when a page has none of that formatting,
the block that lines up with the formatted block on the other page is marked
instead, so a break inside one list item rings that item in both copies. Its
section heading stands in only when no block pairs, so the jump still lands on
the section instead of flashing every block in it.
Footnote counts are read from the two source documents, so notes that sit below
the copied content are still counted. The numbers themselves survive
translation, so when the totals differ the row names the footnote number that is
extra or missing and the section it sits in, marks that marker in its copy and
jumps to it. A repeated number is reported as a second reference, with the
section where the repeat sits; a marker that only moved between sections is not
reported. Link totals are compared too, but a link address cannot be: the two
pages point at translated destinations (`/en/...` against `/fr/...`), so only
the count of links in each paired block is language-invariant, plus a check
for links that point at the other language's version. When the totals differ, the dock reports one
row per paired block whose count differs and marks that block in both copies;
the plain total stays as a fallback row only for links that sit outside those
blocks, so a translation that merely moves a link does not fill the dock.
Sections whose own block counts differ are skipped there, because they already
have a row and their block pairs are only approximate; so are sections whose
link total matches, where a link only moved between two blocks. A collapsed
`details` element around a marked block opens in the comparison pane, so the
mark can be seen. A jump records the position it sets on each copy, so the
scroll sync does not take that move for a reader's scroll and shift the block
back out of view, and the page behind the panel is returned to where it was,
since scrolling a block into view can move it too. The other language page is
fetched by `src/background.js`, where the extension's host permission applies
instead of the page's CORS rules. Translation also runs in the background: the
content script sends the chosen block's text nodes as newline-separated lines in
small batches, and the answer is split back on the same breaks, so inline
markup, links and formatting are left in place.

The link checker scans `<main>` (or the body when there is no main), groups
links by their resolved URL, and asks `src/background.js` once per URL. The
background script tries `HEAD` first and retries with `GET` when the server
rejects `HEAD`; it cancels the response body as soon as the headers arrive, so a
large PDF is not downloaded just to read its status. Requests ask for HTML in
their `Accept` header, like a browser visit, because some servers answer a bare
wildcard with `406 Not Acceptable`. Five requests run at a
time. Results are cached for the life of the page, and a `MutationObserver`
rescans when links are added, removed or given a new `href`, and when an `id`
or `name` changes, so a page that renders more content later is covered and a
fragment link follows its anchor. The checker never rewrites the page:
marks are attributes and titles on the page's own links, and the pill and panel
are the extension's own elements. Switching the setting off removes both and
restores the titles. A 401, 403, 406, 408, 425, 429, 451 or 5xx response is treated
as unverified rather than broken, because those often describe a bot block, a
rate limit or a temporary fault rather than a dead page; so is a timeout. Such a
link keeps a dotted amber underline and is grouped under **Not verified** in the
panel, and the pill turns amber instead of red when nothing else is broken. A
request that fails at the network level is retried once before it is called
unreachable, since a dropped connection is often transient. In-page fragments
are matched against the live document's ids and named anchors, so they need no
request at all; a WET footnote return link that names the wrong reference
(Canada.ca sometimes ships `#fn3-rf` for `fn3-1-rf`) is accepted because the
footnote script rewrites it when clicked. A fragment on another canada.ca
page is verified the same way, by downloading that page (once per page, shared
by its fragments) and looking for the id or named anchor; a fragment on any
other site is checked for the page only. Links on the page's own origin are
fetched by the page rather than the background, so the common case needs no host
permission; if that fetch fails, or comes back with a 4xx that would be called
broken, the background tries instead. If a background request fails, a second
request without CORS checks
whether the host answered at all: a reachable host is counted as not checked,
and only a host that does not answer is called broken. This matters because
Firefox treats host permissions as optional. Switching the checker on asks for
the canada.ca and all-sites optional permissions in one prompt; a link on
another canada.ca subdomain without the grant is counted as not checked instead
of being reported as broken. Sites outside canada.ca are skipped until access
is granted, either by that prompt or later with the popup's **Check links on
other sites** button; the content script notices the grant when the page
regains focus and rescans.

The stylesheet targets known GCWeb/Bootstrap components rather than broad
`div`/`section` selectors. Components it does not know about keep their own light
styling rather than being broken by a blanket override.

## Known gaps

- The new GC search widget (`data-gc-search`) renders in its own container and
  stays light.
- The mega menu is checked at desktop width, where it opens as a flyout. On
  narrow screens it becomes an accordion; the same colour rules apply, but that
  layout has not been checked.
- Images with baked-in white backgrounds (some charts and departmental logos)
  stay light; inverting them would wreck photographs.
- Pages that ship their own theme CSS, outside the GCWeb theme, are covered
  where they reuse the components above; untested page-specific sections may
  still keep light styling.
- Red footnotes target the standard GCWeb footnote markup (`.wb-fnote`); a page
  that builds footnotes from its own markup keeps its own colours.
- Copy anchor links cover headings with an `id`. Anchors placed on other
  elements, and headings inside navigation, links or accordion toggles, are not
  given an icon.
- External links need the all-sites optional permission: a browser cannot read
  another site's status without it. Switching the checker on asks for it, and
  the popup's **Check links on other sites** button asks again; until it is
  granted those links are counted as skipped.
- Firefox treats host permissions as optional. Links on the page's own site are
  still tested without a grant; other canada.ca subdomains are counted as not
  checked until the popup's grant (or the prompt when the checker is switched
  on) is accepted, and access can also be granted from the extension's
  Permissions tab.
- A fragment on a site outside canada.ca is checked only for the page, not
  the anchor; the target page is not downloaded. In-page fragments and
  fragments on other canada.ca pages are checked against their ids and named
  anchors.
- Pages that gate content behind a login, or block automated requests, may show
  links as unverified even though they work in a browser. They are grouped under
  **Not verified** rather than counted as broken, and the pill stays amber.
- A link whose target changes on the server after a scan keeps its old result
  until **Recheck** is used.
- Translation uses Google Translate's public endpoint and is French to English
  only. A very long block, or a temporary rate limit, can stop it partway; that
  block then returns to its original French and a short note is shown.

## Try it in Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on…**.
3. Select `manifest.json` in this folder.
4. Open any page under `https://www.canada.ca/`.

A temporary add-on disappears when Firefox closes. To reload after an edit, use
**Reload** next to the extension in `about:debugging`.

## Demo page

A sample page lets you try every switch without installing the add-on:

```bash
npm run demo
```

Then open <http://127.0.0.1:4173/demo/>. It loads the extension's real
content scripts (`src/features/` then `src/content.js`) and `src/content.css`
with a small mock of the WebExtension APIs, so the switches behave as they do
on canada.ca. Link results are
simulated (one 404, one 403 and one missing anchor), and **Compare EN / FR**
reads the French sample through the same server. The demo panel starts folded
on narrow screens.

The sample content includes a few deliberate imperfections so **Page health**
has warnings to display. `demo/`, `skills/`, `.openchamber/` and the popup design
mockups are development-only: `web-ext-config.mjs` keeps every one of them out of
the add-on package.

## Or with web-ext

```bash
npm install
npm start        # launches a temporary Firefox profile with the extension
npm run lint     # manifest and source checks
npm run build    # zipped package in web-ext-artifacts/
```

## Layout

```
manifest.json        Manifest V3, content script scoped to *.canada.ca
src/background.js    checks links and fetches the other language page
src/content.js       shared page helpers, feature wiring, and the settings setup
src/features/        self-contained features loaded before content.js
src/features/compare-*.js
                     EN / FR comparison: engine, pane copies, translation,
                     Word report, panel shell, dock and annotation UI
src/content.css      the dark theme and the feature styles
popup/               toolbar panel with one switch per feature
demo/                sample canada.ca-style page with live demo controls
icons/               extension icon (SVG source plus PNGs at 16-128 px)
```

The manifest loads the content scripts in a fixed order: the files in
`src/features/` first, then `src/content.js` last. Classic content scripts
share one global scope, so a feature file can call a shared helper from
`content.js` at runtime; only the setup at the bottom of `content.js` runs on
load.

Settings live in `browser.storage.local` under the same names used in the popup
(`darkMode`, `dateAtTop`, `redFootnotes`, `backToTop`, `anchorLinks`,
`linkChecker`, `environmentSwitcher`, `pageHealth`). The environment switcher
starts centered at the bottom of the screen and also stores its last position under
`environmentSwitcherPosition`.

## Adding an enhancement

1. Add the key and its default to `DEFAULTS` in `src/content.js` and
   `popup/popup.js`.
2. Map the key to a class name in `ROOT_CLASSES` in `src/content.js`, or write an
   `applyX(enabled)` for it and call that from `sync()` if it needs to touch the
   DOM, as `applyDateAtTop`, `applyBackToTop`, `applyAnchorLinks`,
   `applyLinkChecker`, `applyEnvironmentSwitcher` and `applyPageHealth` do.
   A self-contained feature belongs in its own `src/features/` file, listed
   before `src/content.js` in the manifest and covered by a test in `tests/`.
3. Write the rules in `src/content.css` behind that class, keeping selectors
   narrow. A feature that adds its own element should keep its light and dark
   styles in one block and remove the element cleanly when switched off.
4. Add a `.row` switch to `popup/popup.html` with `id` matching the key.

## Before publishing

- Change `browser_specific_settings.gecko.id` in `manifest.json` to an address you
  control. Changing it later orphans existing installs.
- Run `npm run lint`, then release through the auto-update flow below (or submit
  the zip from `npm run build` at <https://addons.mozilla.org/developers/> for a
  public listing instead).
- Submit the zip from `web-ext-artifacts/` exactly as built. Do not zip the
  `GCPro` folder or the project root yourself: the archive must contain
  `manifest.json` at its top level, with no containing folder and no
  `node_modules/`, `demo/`, `skills/` or `.openchamber/`.
- Keep the "not affiliated" line in the listing description.

## Auto-updates

Installed copies update through the `update_url` in `manifest.json`: Firefox
polls <https://graphxdesigns2.github.io/gcpro/updates.json> (served from
`docs/` by GitHub Pages) and installs the signed `.xpi` it points to when the
version is newer. Signing is through AMO on the unlisted channel, so there is
no public listing, but a signature is still required by release Firefox.

One-time setup:

1. Enable GitHub Pages: repository Settings → Pages → deploy from branch
   `main`, folder `/docs`.
2. Create AMO API credentials (addons.mozilla.org → Management → API keys)
   and add them as repository Actions secrets named `AMO_API_KEY` and
   `AMO_API_SECRET`. Never commit them.

To release:

1. `npm run release -- --bump patch` (or `minor`, `major`, or
   `--version X.Y.Z`) bumps the version in `manifest.json` and `package.json`.
2. Commit both files, tag the commit `vX.Y.Z` with the same version, and push
   the branch and tag.
3. `.github/workflows/release.yml` runs the test suite, lints, signs the
   unlisted build, and commits the `.xpi` (under `docs/releases/`) and updated
   `docs/updates.json` back to `main` for Pages to serve. The
   `update_link` points at the Pages copy, on the same host as
   `updates.json`, because some work networks let Firefox poll the
   manifest yet block the GitHub Release download host, which fails the
   update silently after the check succeeds.
4. After publishing, the workflow re-downloads `updates.json` and the
   `.xpi` from the public site and checks the version, SHA-512 hash, link
   host, signature and embedded manifest. A release Firefox could not
   install fails the workflow instead of looking successful. Only then is
   the signed file attached to the GitHub Release as an archive.

The release script now refuses to publish unless exactly one signed
`.xpi` for the target version is present, and that file's own manifest
matches the version and add-on id. To check a published release by hand,
run `npm run verify:release -- --version X.Y.Z --once` (drop `--once` to
wait for Pages to catch up). `scripts/release.mjs` can still do the whole
release locally with the AMO keys in your environment: it bumps, lints,
signs, verifies, hashes the `.xpi` (SHA-512), copies it to
`docs/releases/`, and writes `docs/updates.json`. `--dry-run` prints the
plan without changing anything and `--skip-sign` stops after an unsigned
build. Never reuse a version number with different contents: AMO refuses
to sign it again and Firefox will not update to it. Note that a plain
`npm run lint` reports `MANIFEST_UPDATE_URL` as an error; that rule is for
AMO-hosted listings, and the release script's lint step ignores that one
code for self-hosted builds.
