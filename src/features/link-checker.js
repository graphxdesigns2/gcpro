"use strict";

/**
 * Broken link checker: asks the background script about each content link and
 * marks the failures, with a status pill and panel. Shared helpers (createEl,
 * createSvg, scrollBehavior) and the reveal helpers live in content.js.
 */

/** Broken-link checker state. */
let linkCheckEnabled = false;
let linkCheckRoot = null;
let linkCheckButton = null;
let linkCheckLabel = null;
let linkCheckProgress = null;
let linkCheckPanel = null;
let linkCheckTitle = null;
let linkCheckList = null;
let linkCheckNote = null;
let linkCheckLive = null;
let linkCheckAnnounced = "";
let linkCheckObserver = null;
let linkCheckScanTimer = 0;
let linkCheckFlashTimer = 0;
let linkCheckFlashNode = null;
let linkCheckToken = 0;
let linkCheckOpen = false;
let linkCheckFinished = false;
let linkCheckAllSites = false;
let linkCheckCanadaAccess = false;
let linkCheckTotal = 0;
let linkCheckActive = 0;
const linkCheckQueue = [];
const linkCheckPending = new Set();
const linkCheckResults = new Map();
const linkCheckAnchors = new Map();
const linkCheckAnchorKeys = new WeakMap();
const linkCheckExternal = new Set();
const linkCheckTitles = new WeakMap();
/** In-flight page downloads shared by fragments on the same page. */
const linkCheckFragmentFetches = new Map();

/* ------------------------------------------------------ broken link checker */

const LINK_CHECK_CONCURRENCY = 5;
const LINK_CHECK_LOCAL_TIMEOUT = 12000;
/** Ask for HTML first; a bare wildcard Accept makes some servers answer 406. */
const LINK_CHECK_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const LINK_CHECK_ICON = [
  "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
  "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  "M4 4l16 16",
];

const LINK_CHECK_OPEN_ICON = [
  "M14 4h6v6",
  "M20 4l-9 9",
  "M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5",
];

function linkCheckLabels() {
  return {
    title: "Link check",
    checking: "Checking links…",
    none: "No canada.ca links to check",
    clean: (count) => `All ${count} link${count === 1 ? "" : "s"} OK`,
    partial: (checked, skipped) =>
      `${checked} link${checked === 1 ? "" : "s"} OK · ${skipped} not checked`,
    broken: (count) => `${count} broken link${count === 1 ? "" : "s"}`,
    unverified: (count) =>
      `${count} link${count === 1 ? "" : "s"} not verified`,
    panelTitle: "Broken links",
    unverifiedPanelTitle: "Links not verified",
    unverifiedGroup: (count) => `Not verified (${count})`,
    unverifiedHint:
      "These could not be checked: the site refused the request or did not answer. They are usually fine.",
    close: "Close",
    recheck: "Recheck",
    open: "Open link",
    places: (count) => `${count} places`,
    brokenTitle: "Broken link",
    unverifiedTitle: "Unverified link",
    notFound: "Not found (404)",
    gone: "Gone (410)",
    http: (code) => `HTTP ${code}`,
    network: "Unreachable",
    timeout: "Timed out",
    missingAnchor: "Missing anchor",
    blocked: (code) => `Could not verify (HTTP ${code})`,
    note: (checked, external, blocked) =>
      `${checked} link${checked === 1 ? "" : "s"} checked${
        external
          ? ` · ${external} external link${external === 1 ? "" : "s"} skipped (open GCPro to check them)`
          : ""
      }${
        blocked
          ? ` · ${blocked} link${blocked === 1 ? "" : "s"} not checked`
          : ""
      }.`,
  };
}

function isInternalHost(host) {
  return (
    host === ENV_PREVIEW_HOST ||
    host === "canada.ca" ||
    host.endsWith(".canada.ca")
  );
}

/**
 * What a link should be checked against. A same-page fragment is verified
 * against the live document; a fragment on another canada.ca page is verified
 * against that page downloaded over the network; every other internal page
 * is checked over the network. External links are counted but not checked.
 */
function checkableLinkTarget(anchor) {
  const href = anchor.getAttribute("href");
  if (!href) return null;

  let url;
  try {
    url = new URL(href, location.href);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const sameDocument =
    url.origin === location.origin &&
    url.pathname === location.pathname &&
    url.search === location.search;

  if (sameDocument) {
    if (!url.hash || url.hash === "#") return null;
    return {
      kind: "fragment",
      key: `gcpro-fragment:${url.hash}`,
      url: url.href,
      hash: url.hash,
    };
  }

  // The hash is not sent to the server. On a canada.ca page it can still be
  // verified by downloading the page (see requestLinkCheck); elsewhere only
  // the page itself is checked.
  const hash = url.hash;
  url.hash = "";

  if (!isInternalHost(url.hostname) && !linkCheckAllSites) {
    linkCheckExternal.add(url.href);
    return null;
  }

  if (hash && hash !== "#" && isInternalHost(url.hostname)) {
    return {
      kind: "remote-fragment",
      key: `gcpro-remote-fragment:${url.href}${hash}`,
      url: url.href,
      hash,
    };
  }

  return { kind: "remote", key: url.href, url: url.href };
}

/** Whether an in-page fragment has a matching id or named anchor. */
function fragmentExists(hash, anchor) {
  let id;
  try {
    id = decodeURIComponent(hash.replace(/^#/, ""));
  } catch {
    id = hash.replace(/^#/, "");
  }

  if (!id) return true;
  if (document.getElementById(id)) return true;
  if (document.getElementsByName(id).length > 0) return true;
  return Boolean(wetFootnoteRepairId(id, anchor));
}

/**
 * WET's footnote plugin repairs a return link whose href names the wrong
 * reference when the link is clicked. Canada.ca ships "#fn3-rf" for the
 * reference "fn3-1-rf" on some pages, so the anchor is reachable even though
 * the exact id is missing. Match the reference WET would relink to.
 */
function wetFootnoteRepairId(id, anchor) {
  if (!anchor?.closest(".wb-fnote dd p.fn-rtn")) return null;
  const match = /^(fn\d+)-/.exec(id);
  if (!match) return null;
  const reference = document.querySelector(`sup[id^="${match[1]}-"]`);
  return reference?.id || null;
}

/** Whether a downloaded page carries the fragment's id or named anchor. */
function fragmentExistsInDoc(doc, hash) {
  let id;
  try {
    id = decodeURIComponent(hash.replace(/^#/, ""));
  } catch {
    id = hash.replace(/^#/, "");
  }

  if (!id) return true;
  if (doc.getElementById(id)) return true;
  if (doc.getElementsByName(id).length > 0) return true;

  // Same WET footnote relinking as wetFootnoteRepairId, in the target page.
  const match = /^(fn\d+)-/.exec(id);
  return Boolean(match && doc.querySelector(`sup[id^="${match[1]}-"]`));
}

/** Download a page through the background script, for fragment checks. */
async function fetchFragmentPageViaBackground(url) {
  try {
    const response = await browser.runtime.sendMessage({
      type: "gcpro:fetch-html",
      url,
    });
    if (response?.ok) return { ok: true, status: 200, html: response.html };
    return { ok: false, error: response?.error || "network" };
  } catch {
    return { ok: false, error: "network" };
  }
}

/**
 * The HTML of a fragment's target page. Same-origin pages are read directly
 * (no host permission needed, session cookies included); anything else goes
 * through the background. Concurrent fragments on one page share the
 * download; the entry is dropped once it settles.
 */
function fetchFragmentPage(url) {
  const cached = linkCheckFragmentFetches.get(url);
  if (cached) return cached;

  const promise = (async () => {
    if (!isSameOriginLink(url)) return fetchFragmentPageViaBackground(url);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LINK_CHECK_LOCAL_TIMEOUT);
    try {
      const response = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        redirect: "follow",
        cache: "no-store",
        headers: { Accept: LINK_CHECK_ACCEPT },
        signal: controller.signal,
      });
      if (response.ok) {
        return { ok: true, status: response.status, html: await response.text() };
      }
      // A bot rule or content policy can stop the page's own request while
      // the same address opens normally; let the background try.
      const background = await fetchFragmentPageViaBackground(url);
      return background.ok
        ? background
        : { ok: false, error: `http-${response.status}` };
    } catch (error) {
      if (error?.name === "AbortError") return { ok: false, error: "timeout" };
      return fetchFragmentPageViaBackground(url);
    } finally {
      clearTimeout(timer);
    }
  })();

  linkCheckFragmentFetches.set(url, promise);
  promise.finally(() => {
    if (linkCheckFragmentFetches.get(url) === promise) {
      linkCheckFragmentFetches.delete(url);
    }
  });
  return promise;
}

/** The verdict for a fragment whose page was downloaded (or failed to be). */
function classifyFragmentFetch(fetched, hash) {
  if (fetched.ok) {
    if (fetched.html == null) return { status: "ok", code: fetched.status || 200 };
    const doc = new DOMParser().parseFromString(fetched.html, "text/html");
    return fragmentExistsInDoc(doc, hash)
      ? { status: "ok", code: fetched.status || 200 }
      : { status: "broken", error: "missing-anchor", code: fetched.status || 200 };
  }

  // A non-HTML target (a PDF, say) answered fine; its fragments are not ours
  // to judge.
  if (fetched.error === "not-html") return { status: "ok" };

  const http = /^http-(\d+)$/.exec(fetched.error || "");
  if (http) return classifyLinkCheckResult({ ok: true, status: Number(http[1]) });
  return classifyLinkCheckResult({ error: fetched.error || "network" });
}

function classifyLinkCheckResult(response) {
  if (!response) return { status: "broken", error: "network" };
  if (response.error === "unsupported-url") {
    return { status: "skipped", error: "unsupported-url" };
  }
  // The host was reachable but the browser would not let the extension read
  // the response, usually because Firefox has not granted canada.ca access.
  if (response.error === "blocked") {
    return { status: "skipped", error: "blocked" };
  }
  if (response.error) {
    return response.error === "timeout"
      ? { status: "unverified", error: "timeout" }
      : { status: "broken", error: "network" };
  }

  const code = Number(response.status) || 0;
  if (code >= 200 && code < 400) return { status: "ok", code };
  if (
    code === 401 ||
    code === 403 ||
    code === 406 ||
    code === 408 ||
    code === 425 ||
    code === 429 ||
    code === 451 ||
    code >= 500
  ) {
    return { status: "unverified", code };
  }
  return { status: "broken", code };
}

function linkCheckStatusLabel(result, labels) {
  if (result.status === "broken") {
    if (result.error === "missing-anchor") return labels.missingAnchor;
    if (result.code === 404) return labels.notFound;
    if (result.code === 410) return labels.gone;
    if (result.code) return labels.http(result.code);
    return labels.network;
  }
  if (result.status === "unverified") {
    if (result.error === "timeout") return labels.timeout;
    if (result.code) return labels.blocked(result.code);
    return labels.network;
  }
  return "";
}

function markLinkCheckAnchor(anchor, result) {
  if (!anchor.isConnected) return;
  const labels = linkCheckLabels();

  if (result.status !== "broken" && result.status !== "unverified") {
    if (!linkCheckTitles.has(anchor) && !anchor.dataset.gcproLink) return;

    delete anchor.dataset.gcproLink;
    const original = linkCheckTitles.get(anchor);
    if (original == null) anchor.removeAttribute("title");
    else anchor.setAttribute("title", original);
    linkCheckTitles.delete(anchor);
    return;
  }

  if (!linkCheckTitles.has(anchor)) {
    linkCheckTitles.set(anchor, anchor.getAttribute("title"));
  }

  anchor.dataset.gcproLink = result.status;
  const reason = linkCheckStatusLabel(result, labels);
  const prefix =
    result.status === "broken" ? labels.brokenTitle : labels.unverifiedTitle;
  anchor.setAttribute("title", reason ? `${prefix} — ${reason}` : prefix);
}

function applyLinkCheckResult(url, result) {
  const anchors = linkCheckAnchors.get(url);
  if (!anchors) return;

  for (const anchor of anchors) {
    if (!anchor.isConnected) {
      anchors.delete(anchor);
      continue;
    }
    markLinkCheckAnchor(anchor, result);
  }
}

/**
 * Put an anchor under a result key. A link whose href changed is moved from its
 * old key, so a stale result cannot keep marking the anchor.
 */
function registerLinkCheckAnchor(key, anchor) {
  const previous = linkCheckAnchorKeys.get(anchor);
  if (previous && previous !== key) {
    const old = linkCheckAnchors.get(previous);
    if (old) {
      old.delete(anchor);
      if (!old.size) {
        linkCheckAnchors.delete(previous);
        if (!linkCheckPending.has(previous)) linkCheckResults.delete(previous);
      }
    }
  }

  let anchors = linkCheckAnchors.get(key);
  if (!anchors) {
    anchors = new Set();
    linkCheckAnchors.set(key, anchors);
  }
  anchors.add(anchor);
  linkCheckAnchorKeys.set(anchor, key);
}

/** Remove every inline mark and restore the titles the page had before. */
function clearLinkCheckMarks() {
  for (const anchor of document.querySelectorAll("a[data-gcpro-link]")) {
    delete anchor.dataset.gcproLink;
    const original = linkCheckTitles.get(anchor);
    if (original == null) anchor.removeAttribute("title");
    else anchor.setAttribute("title", original);
    linkCheckTitles.delete(anchor);
  }
}

/** The address shown in the panel: local links keep only their path. */
function linkCheckUrlText(url) {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return parsed.origin === location.origin ? path : `${parsed.host}${path}`;
  } catch {
    return url;
  }
}

function linkCheckCounts() {
  let broken = 0;
  let unverified = 0;
  let ok = 0;
  let skipped = 0;

  for (const result of linkCheckResults.values()) {
    if (result.status === "broken") broken += 1;
    else if (result.status === "unverified") unverified += 1;
    else if (result.status === "ok") ok += 1;
    else if (result.status === "skipped") skipped += 1;
  }

  return { broken, unverified, ok, skipped, checked: broken + unverified + ok };
}

function linkCheckCountText(counts, labels) {
  const parts = [];
  if (counts.broken) parts.push(labels.broken(counts.broken));
  if (counts.unverified) parts.push(labels.unverified(counts.unverified));
  return parts.join(" · ");
}

function linkCheckText(anchor) {
  const text = (anchor.textContent || "").replace(/\s+/g, " ").trim();
  if (text) return text.length > 90 ? `${text.slice(0, 87)}…` : text;
  return anchor.getAttribute("href") || "";
}

function renderLinkCheckPanel() {
  if (!linkCheckPanel) return;
  const labels = linkCheckLabels();
  const broken = [];
  const unverified = [];

  for (const [key, result] of linkCheckResults) {
    if (result.status !== "broken" && result.status !== "unverified") continue;

    const anchors = linkCheckAnchors.get(key);
    if (!anchors) continue;

    const connected = [...anchors].filter((item) => item.isConnected);
    if (!connected.length) continue;
    connected.sort((a, b) => {
      const position = a.compareDocumentPosition(b);
      return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });

    const anchor = connected[0];
    // Keep a fragment on the address that is opened, even when the network
    // check itself is cached under the page URL without it.
    const url = anchor.hash ? anchor.href : key;
    const problem = { url, result, anchor, count: connected.length };
    if (result.status === "broken") broken.push(problem);
    else unverified.push(problem);
  }

  const byPosition = (a, b) => {
    const position = a.anchor.compareDocumentPosition(b.anchor);
    return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  };
  broken.sort(byPosition);
  unverified.sort(byPosition);

  linkCheckList.replaceChildren();

  const renderItem = (problem) => {
    const item = createEl("li", "gcpro-linkcheck-item");
    item.dataset.status = problem.result.status;

    const button = createEl("button", "gcpro-linkcheck-link");
    button.type = "button";
    button.title = problem.url;

    const text = createEl(
      "span",
      "gcpro-linkcheck-text",
      linkCheckText(problem.anchor)
    );
    const address = createEl(
      "span",
      "gcpro-linkcheck-url",
      linkCheckUrlText(problem.url)
    );
    const metaText = [linkCheckStatusLabel(problem.result, labels)];
    if (problem.count > 1) metaText.push(labels.places(problem.count));
    const meta = createEl(
      "span",
      "gcpro-linkcheck-meta",
      metaText.join(" · ")
    );

    button.append(text, address, meta);
    button.addEventListener("click", () =>
      showLinkCheckTarget(problem.anchor)
    );

    const open = document.createElement("a");
    open.className = "gcpro-linkcheck-open";
    open.href = problem.url;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.title = labels.open;
    open.setAttribute(
      "aria-label",
      `${labels.open}: ${linkCheckUrlText(problem.url)}`
    );
    open.append(createSvg(LINK_CHECK_OPEN_ICON, 15));

    item.append(button, open);
    linkCheckList.append(item);
  };

  for (const problem of broken) renderItem(problem);

  if (unverified.length) {
    const group = createEl(
      "li",
      "gcpro-linkcheck-group",
      labels.unverifiedGroup(unverified.length)
    );
    group.setAttribute("role", "presentation");
    linkCheckList.append(group);
    for (const problem of unverified) renderItem(problem);
  }

  const counts = linkCheckCounts();
  let title = labels.title;
  if (broken.length) title = labels.panelTitle;
  else if (unverified.length) title = labels.unverifiedPanelTitle;
  linkCheckTitle.textContent = title;
  linkCheckPanel.setAttribute("aria-label", title);

  const note = labels.note(
    counts.checked,
    linkCheckExternal.size,
    counts.skipped
  );
  linkCheckNote.textContent =
    unverified.length > 0 ? `${note} ${labels.unverifiedHint}` : note;
}

function showLinkCheckTarget(anchor) {
  if (!anchor.isConnected) return;

  revealCollapsedTarget(anchor);

  const scroll = () =>
    anchor.scrollIntoView({
      behavior: scrollBehavior(),
      block: "center",
      inline: "nearest",
    });

  scroll();
  // A tab panel is switched by its plugin's click handler, so measure again
  // after the browser has laid the newly opened box out.
  requestAnimationFrame(scroll);

  if (linkCheckFlashNode && linkCheckFlashNode !== anchor) {
    linkCheckFlashNode.classList.remove("gcpro-linkcheck-flash");
  }
  linkCheckFlashNode = anchor;
  anchor.classList.add("gcpro-linkcheck-flash");

  clearTimeout(linkCheckFlashTimer);
  linkCheckFlashTimer = setTimeout(() => {
    linkCheckFlashTimer = 0;
    if (linkCheckFlashNode === anchor) {
      anchor.classList.remove("gcpro-linkcheck-flash");
      linkCheckFlashNode = null;
    }
  }, 1800);

  anchor.focus({ preventScroll: true });
}

function setLinkCheckOpen(open, focusButton) {
  if (!linkCheckRoot || !linkCheckPanel) return;

  linkCheckOpen = open;
  linkCheckButton.setAttribute("aria-expanded", String(open));
  linkCheckPanel.hidden = !open;

  if (open) {
    renderLinkCheckPanel();
    const first =
      linkCheckPanel.querySelector(".gcpro-linkcheck-link") ||
      linkCheckPanel.querySelector("button");
    first?.focus({ preventScroll: true });
    return;
  }

  if (focusButton) linkCheckButton.focus({ preventScroll: true });
}

function toggleLinkCheckPanel() {
  if (!linkCheckRoot || linkCheckButton.disabled) return;
  setLinkCheckOpen(!linkCheckOpen, false);
}

/** Throw away the last pass and check the page's links again. */
function restartLinkCheck() {
  if (!linkCheckEnabled || !linkCheckRoot) return;

  linkCheckToken += 1;
  linkCheckQueue.length = 0;
  linkCheckPending.clear();
  linkCheckTotal = 0;
  linkCheckFinished = false;
  linkCheckAnnounced = "";

  clearLinkCheckMarks();
  linkCheckAnchors.clear();
  linkCheckResults.clear();
  linkCheckFragmentFetches.clear();
  linkCheckExternal.clear();
  if (linkCheckLive) linkCheckLive.textContent = "";

  renderLinkCheckPanel();
  scanLinks();
}

function onLinkCheckKeydown(event) {
  if (event.key !== "Escape" || !linkCheckOpen) return;
  event.preventDefault();
  setLinkCheckOpen(false, true);
}

function onLinkCheckDocumentClick(event) {
  if (!linkCheckOpen || !linkCheckRoot) return;
  // Opening a flagged link's collapsed box clicks its summary, and that click
  // bubbles here from outside the panel. Only a real click on the page should
  // dismiss the panel; a synthetic one from the panel must not.
  if (!event.isTrusted) return;
  if (linkCheckRoot.contains(event.target)) return;
  setLinkCheckOpen(false);
}

function announceLinkCheck(text) {
  if (!linkCheckLive || !text || linkCheckAnnounced === text) return;
  linkCheckAnnounced = text;
  linkCheckLive.textContent = text;
}

function updateLinkCheckUI() {
  if (!linkCheckRoot) return;

  const labels = linkCheckLabels();
  const counts = linkCheckCounts();
  const done = linkCheckResults.size;
  const checking = linkCheckPending.size > 0;

  if (checking) {
    linkCheckRoot.dataset.state = "checking";
    linkCheckLabel.textContent = labels.checking;
    linkCheckProgress.textContent = linkCheckTotal
      ? `${done}/${linkCheckTotal}`
      : "";
    linkCheckProgress.hidden = !linkCheckTotal;
    linkCheckButton.disabled = true;
    linkCheckButton.setAttribute(
      "aria-label",
      `${labels.title}: ${labels.checking}`
    );
    if (linkCheckOpen) {
      linkCheckNote.textContent = linkCheckTotal
        ? `${labels.checking} ${done}/${linkCheckTotal}`
        : labels.checking;
    }
    announceLinkCheck(labels.checking);
    return;
  }

  linkCheckProgress.hidden = true;

  if (!linkCheckTotal) {
    linkCheckRoot.dataset.state = "none";
    linkCheckLabel.textContent = labels.none;
    linkCheckButton.disabled = true;
    linkCheckButton.setAttribute("aria-label", `${labels.title}: ${labels.none}`);
    if (linkCheckOpen) renderLinkCheckPanel();
    if (linkCheckFinished) announceLinkCheck(labels.none);
    return;
  }

  if (counts.broken || counts.unverified) {
    // A link the server refused to confirm is not a broken link. Give it its
    // own amber state so the pill does not cry wolf.
    linkCheckRoot.dataset.state = counts.broken ? "issues" : "unverified";
    const text = counts.broken
      ? linkCheckCountText(counts, labels)
      : labels.unverified(counts.unverified);
    linkCheckLabel.textContent = text;
    linkCheckButton.disabled = false;
    linkCheckButton.setAttribute("aria-label", `${labels.title}: ${text}`);
    if (linkCheckOpen) renderLinkCheckPanel();
    if (linkCheckFinished) announceLinkCheck(text);
    return;
  }

  linkCheckRoot.dataset.state = "clean";
  linkCheckLabel.textContent = counts.skipped
    ? labels.partial(counts.checked, counts.skipped)
    : labels.clean(counts.checked);
  linkCheckButton.disabled = counts.skipped ? false : true;
  linkCheckButton.setAttribute(
    "aria-label",
    `${labels.title}: ${
      counts.skipped
        ? labels.partial(counts.checked, counts.skipped)
        : labels.clean(counts.checked)
    }`
  );
  if (linkCheckOpen) renderLinkCheckPanel();
  if (linkCheckFinished) {
    announceLinkCheck(
      counts.skipped
        ? labels.partial(counts.checked, counts.skipped)
        : labels.clean(counts.checked)
    );
  }
}

function maybeFinishLinkCheck() {
  if (!linkCheckEnabled || !linkCheckRoot) return;
  if (linkCheckPending.size || linkCheckQueue.length) return;
  if (linkCheckFinished) return;

  linkCheckFinished = true;
  if (linkCheckOpen) renderLinkCheckPanel();
  if (!linkCheckPending.size) updateLinkCheckUI();
}

function mountLinkCheck() {
  if (linkCheckRoot || !document.body) return;
  const labels = linkCheckLabels();

  const root = createEl("div", "gcpro-linkcheck");
  root.dataset.state = "checking";

  const button = createEl("button", "gcpro-linkcheck-toggle");
  button.type = "button";
  button.disabled = true;
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "gcpro-linkcheck-panel");
  button.setAttribute("aria-label", `${labels.title}: ${labels.checking}`);
  button.addEventListener("click", toggleLinkCheckPanel);

  const icon = createEl("span", "gcpro-linkcheck-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.append(createSvg(LINK_CHECK_ICON, 16));

  const label = createEl("span", "gcpro-linkcheck-label", labels.checking);
  const progress = createEl("span", "gcpro-linkcheck-progress");
  progress.hidden = true;
  button.append(icon, label, progress);

  const panel = createEl("div", "gcpro-linkcheck-panel");
  panel.id = "gcpro-linkcheck-panel";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", labels.panelTitle);
  panel.hidden = true;

  const head = createEl("div", "gcpro-linkcheck-head");
  const title = createEl("span", "gcpro-linkcheck-title", labels.panelTitle);

  const actions = createEl("div", "gcpro-linkcheck-actions");
  const recheck = createEl("button", "gcpro-linkcheck-recheck", labels.recheck);
  recheck.type = "button";
  recheck.title = labels.recheck;
  recheck.addEventListener("click", restartLinkCheck);

  const close = createEl("button", "gcpro-linkcheck-close");
  close.type = "button";
  close.setAttribute("aria-label", labels.close);
  close.title = labels.close;
  close.textContent = "×";
  close.addEventListener("click", () => setLinkCheckOpen(false, true));

  actions.append(recheck, close);
  head.append(title, actions);

  const list = createEl("ul", "gcpro-linkcheck-list");
  const note = createEl("p", "gcpro-linkcheck-note");
  const live = createEl("span", "gcpro-linkcheck-live");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");

  panel.append(head, list, note);
  root.append(button, panel, live);
  document.body.append(root);

  linkCheckRoot = root;
  linkCheckButton = button;
  linkCheckLabel = label;
  linkCheckProgress = progress;
  linkCheckPanel = panel;
  linkCheckTitle = title;
  linkCheckList = list;
  linkCheckNote = note;
  linkCheckLive = live;

  document.addEventListener("keydown", onLinkCheckKeydown);
  document.addEventListener("click", onLinkCheckDocumentClick);
}

function linkCheckScope() {
  return document.querySelector("main") || document.body;
}

function startLinkCheckObserver() {
  if (linkCheckObserver) return;

  const isOwnNode = (node) =>
    Boolean(
      node.closest?.(".gcpro-linkcheck, .gcpro-compare") ||
        node.matches?.(
          ".gcpro-linkcheck, .gcpro-linkcheck-item, .gcpro-linkcheck-open, .gcpro-linkcheck-live"
        )
    );

  linkCheckObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (isOwnNode(mutation.target)) continue;
        scheduleLinkCheckScan();
        return;
      }

      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element) || isOwnNode(node)) continue;
        if (node.matches("a[href]") || node.querySelector("a[href]")) {
          scheduleLinkCheckScan();
          return;
        }
      }

      // A removed link must stop counting toward the summary.
      for (const node of mutation.removedNodes) {
        if (!(node instanceof Element) || isOwnNode(node)) continue;
        if (node.matches("a[href]") || node.querySelector("a[href]")) {
          scheduleLinkCheckScan();
          return;
        }
      }
    }
  });

  linkCheckObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    // An id or name change can make an in-page fragment link good or broken.
    attributeFilter: ["href", "id", "name"],
  });
  window.addEventListener("load", scheduleLinkCheckScan);
}

function stopLinkCheckObserver() {
  if (linkCheckObserver) {
    linkCheckObserver.disconnect();
    linkCheckObserver = null;
  }
  window.removeEventListener("load", scheduleLinkCheckScan);
  clearTimeout(linkCheckScanTimer);
  linkCheckScanTimer = 0;
}

function scheduleLinkCheckScan() {
  if (!linkCheckEnabled || linkCheckScanTimer) return;
  linkCheckScanTimer = setTimeout(() => {
    linkCheckScanTimer = 0;
    if (linkCheckEnabled) scanLinks();
  }, 400);
}

function queueLinkCheck(target) {
  if (linkCheckResults.has(target.key) || linkCheckPending.has(target.key)) return;

  linkCheckPending.add(target.key);
  linkCheckTotal += 1;
  linkCheckFinished = false;
  linkCheckQueue.push(target);
  pumpLinkCheck();
}

function pumpLinkCheck() {
  while (linkCheckActive < LINK_CHECK_CONCURRENCY && linkCheckQueue.length) {
    const target = linkCheckQueue.shift();
    linkCheckActive += 1;
    requestLinkCheck(target).finally(() => {
      linkCheckActive -= 1;
      pumpLinkCheck();
    });
  }
  updateLinkCheckUI();
}

/** Whether the page can read this link's status without a host permission. */
function isSameOriginLink(url) {
  try {
    return new URL(url).origin === location.origin;
  } catch {
    return false;
  }
}

/**
 * Check a link on the page's own origin. A page's own fetch does not need the
 * extension's host permission, so the links on the current canada.ca site are
 * still tested when Firefox has not granted that permission. A failure is
 * reported as blocked rather than broken: the page itself came from this host,
 * so a dead server is unlikely, and the background gets another try.
 */
async function checkLinkHere(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LINK_CHECK_LOCAL_TIMEOUT);

  const request = async (method) => {
    const response = await fetch(url, {
      method,
      // The page is already on this origin, so its own cookies may be what
      // keeps a session-gated page from answering 403.
      credentials: "same-origin",
      redirect: "follow",
      cache: "no-store",
      headers: { Accept: LINK_CHECK_ACCEPT },
      signal: controller.signal,
    });
    try {
      await response.body?.cancel();
    } catch {
      // The status is all that is needed; a cancelled body is expected.
    }
    return response;
  };

  try {
    let response = await request("HEAD");
    // Some servers answer HEAD with an error for a page GET serves normally,
    // so confirm any failed HEAD with a GET before calling the link broken.
    if (response.status >= 400) response = await request("GET");
    return { ok: true, status: response.status, url: response.url || url };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, error: "timeout", url };
    }
    return { ok: false, error: "blocked", url };
  } finally {
    clearTimeout(timer);
  }
}

async function requestLinkCheck(target) {
  const token = linkCheckToken;
  const url = target.url;
  const key = target.key;
  let response;
  let result;

  const fromBackground = () =>
    browser.runtime.sendMessage({
      type: "gcpro:check-link",
      url,
    });

  try {
    if (target.kind === "remote-fragment") {
      const fetched = await fetchFragmentPage(url);
      result = classifyFragmentFetch(fetched, target.hash);
    } else if (isSameOriginLink(url)) {
      response = await checkLinkHere(url);
      // The page's fetch can be stopped by a content policy or an extension,
      // so let the background try before the link is counted as unverified.
      if (response.error === "blocked" || response.error === "network") {
        response = await fromBackground();
      } else if (
        response.ok &&
        response.status >= 400 &&
        response.status < 500
      ) {
        // A bot rule can reject the page's request headers with a 4xx while the
        // same address opens normally in a browser. The background sends its
        // own headers, so give it a say before this is called broken.
        const background = await fromBackground();
        if (background?.ok) response = background;
      }
    } else {
      response = await fromBackground();
    }
  } catch {
    response = { ok: false, error: "network" };
  }

  if (token !== linkCheckToken || !linkCheckEnabled) return;

  linkCheckPending.delete(key);

  // The link may have been removed while the request was in flight.
  if (!linkCheckAnchors.has(key)) {
    linkCheckTotal = Math.max(0, linkCheckTotal - 1);
    updateLinkCheckUI();
    maybeFinishLinkCheck();
    return;
  }

  if (!result) result = classifyLinkCheckResult(response);
  linkCheckResults.set(key, result);
  applyLinkCheckResult(key, result);
  updateLinkCheckUI();
  maybeFinishLinkCheck();
}

/** Drop links that left the page, and the results that belonged only to them. */
function pruneLinkCheckResults(scope) {
  for (const [key, anchors] of linkCheckAnchors) {
    for (const anchor of anchors) {
      if (!anchor.isConnected || !scope.contains(anchor)) anchors.delete(anchor);
    }

    if (!anchors.size) {
      linkCheckAnchors.delete(key);
      if (!linkCheckPending.has(key)) linkCheckResults.delete(key);
    }
  }
}

function scanLinks() {
  if (!linkCheckEnabled) return;
  const scope = linkCheckScope();
  if (!scope) return;

  linkCheckExternal.clear();
  linkCheckFinished = false;

  for (const anchor of scope.querySelectorAll("a[href]")) {
    if (anchor.closest(".gcpro-compare, .gcpro-linkcheck")) continue;

    const target = checkableLinkTarget(anchor);
    if (!target) continue;

    registerLinkCheckAnchor(target.key, anchor);

    if (target.kind === "fragment") {
      const result = fragmentExists(target.hash, anchor)
        ? { status: "ok" }
        : { status: "broken", error: "missing-anchor" };
      linkCheckResults.set(target.key, result);
      markLinkCheckAnchor(anchor, result);
      continue;
    }

    const result = linkCheckResults.get(target.key);
    if (result) applyLinkCheckResult(target.key, result);
    else queueLinkCheck(target);
  }

  pruneLinkCheckResults(scope);
  linkCheckTotal =
    linkCheckResults.size + linkCheckPending.size + linkCheckQueue.length;

  updateLinkCheckUI();
  maybeFinishLinkCheck();
}

/**
 * Ask the background whether the user granted access to sites outside
 * canada.ca. Only then are external links tested; otherwise they are counted
 * as skipped, since a request to them would be blocked by CORS.
 */
async function refreshLinkCheckAccess() {
  let canada = false;
  let allSites = false;
  try {
    const response = await browser.runtime.sendMessage({
      type: "gcpro:link-check-access",
    });
    canada = Boolean(response?.canada);
    allSites = Boolean(response?.allSites);
  } catch {
    canada = false;
    allSites = false;
  }

  const changed =
    canada !== linkCheckCanadaAccess || allSites !== linkCheckAllSites;
  linkCheckCanadaAccess = canada;
  linkCheckAllSites = allSites;
  return changed;
}

/**
 * Access can be granted from the popup while this page is open, and Firefox
 * may apply it after the first pass. When the page regains focus, look again
 * and run the pass over if the answer changed; otherwise every link checked
 * before the grant would stay marked as skipped.
 */
function onLinkCheckWake() {
  if (!linkCheckEnabled || document.visibilityState === "hidden") return;
  refreshLinkCheckAccess().then((changed) => {
    if (changed && linkCheckEnabled) restartLinkCheck();
  });
}

function startLinkCheck() {
  mountLinkCheck();
  startLinkCheckObserver();
  window.addEventListener("focus", onLinkCheckWake);
  document.addEventListener("visibilitychange", onLinkCheckWake);
  refreshLinkCheckAccess().finally(() => {
    if (linkCheckEnabled) scanLinks();
  });
}

function applyLinkChecker(enabled) {
  if (enabled === linkCheckEnabled) {
    if (enabled) scanLinks();
    return;
  }

  linkCheckEnabled = enabled;
  linkCheckToken += 1;

  if (enabled) {
    if (document.body) startLinkCheck();
    else document.addEventListener("DOMContentLoaded", onBodyReady, { once: true });
  } else {
    unmountLinkCheck();
  }
}

function unmountLinkCheck() {
  stopLinkCheckObserver();

  clearTimeout(linkCheckFlashTimer);
  linkCheckFlashTimer = 0;

  if (linkCheckFlashNode) {
    linkCheckFlashNode.classList.remove("gcpro-linkcheck-flash");
    linkCheckFlashNode = null;
  }

  clearLinkCheckMarks();

  linkCheckAnchors.clear();
  linkCheckResults.clear();
  linkCheckPending.clear();
  linkCheckFragmentFetches.clear();
  linkCheckExternal.clear();
  linkCheckQueue.length = 0;
  linkCheckTotal = 0;
  linkCheckFinished = false;
  linkCheckAllSites = false;
  linkCheckCanadaAccess = false;
  linkCheckOpen = false;
  linkCheckAnnounced = "";

  linkCheckRoot?.remove();
  linkCheckRoot = null;
  linkCheckButton = null;
  linkCheckLabel = null;
  linkCheckProgress = null;
  linkCheckPanel = null;
  linkCheckTitle = null;
  linkCheckList = null;
  linkCheckNote = null;
  linkCheckLive = null;

  document.removeEventListener("keydown", onLinkCheckKeydown);
  document.removeEventListener("click", onLinkCheckDocumentClick);
  window.removeEventListener("focus", onLinkCheckWake);
  document.removeEventListener("visibilitychange", onLinkCheckWake);
}

