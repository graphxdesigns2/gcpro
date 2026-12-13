"use strict";

/**
 * "Date modified at top": relocates the page's own date-modified element into
 * a wrapper at the start of <main>, and puts it back when switched off.
 */

/**
 * The page's date-modified element: the GCDS component on current pages, the
 * older definition list on some departmental sites. Deliberately not scoped to
 * .pagedetails: "Date modified at top" moves this same element into <main>, and
 * page health has to find it there too.
 */
const DATE_MODIFIED = "gcds-date-modified, #wb-dtmd";

/** Give up waiting for the element if a page never renders it. */
const WATCH_TIMEOUT = 10000;

/** Date-modified state. */
let placement = null;
let watcher = null;
let watchTimer = 0;

/** Move the page's date to the top of <main>. */
function placeDateModified() {
  if (placement) return true;

  const element = document.querySelector(DATE_MODIFIED);
  if (!element) return false;

  const main = element.closest("main") || document.querySelector("main");
  const anchor = main || document.getElementById("wb-cont")?.parentElement;
  if (!anchor) return false;

  const wrapper = document.createElement("div");
  wrapper.className = "gcpro-datemod";

  // Some landing pages (CRA, ECCC, campaign pages) let <main> run edge to edge
  // and put their content in an inner container. Give the wrapper the same
  // container so the date lines up with the page title instead of the window.
  if (anchor === main && !main.classList.contains("container")) {
    wrapper.classList.add("container");
  }

  placement = {
    element,
    wrapper,
    parent: element.parentNode,
    nextSibling: element.nextSibling,
  };

  wrapper.append(element);
  anchor.insertBefore(wrapper, anchor.firstChild);
  return true;
}

function restoreDateModified() {
  if (!placement) return;

  const { element, wrapper, parent, nextSibling } = placement;
  placement = null;

  if (parent && parent.isConnected) {
    const before =
      nextSibling && nextSibling.parentNode === parent ? nextSibling : null;
    parent.insertBefore(element, before);
  }

  wrapper.remove();
}

function stopWatching() {
  if (watcher) {
    watcher.disconnect();
    watcher = null;
  }
  clearTimeout(watchTimer);
  watchTimer = 0;
}

/** Pages can add the element after document_start (or replace it via ajax). */
function watchForDateModified() {
  if (watcher || placement) return;

  watcher = new MutationObserver(() => {
    if (placeDateModified()) stopWatching();
  });
  watcher.observe(document.documentElement, { childList: true, subtree: true });

  watchTimer = setTimeout(stopWatching, WATCH_TIMEOUT);
}

function applyDateAtTop(enabled) {
  if (enabled) {
    if (!placeDateModified()) watchForDateModified();
  } else {
    stopWatching();
    restoreDateModified();
  }
}
