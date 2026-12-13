"use strict";

/**
 * "Back to top": adds a floating button of our own; it is removed again when
 * switched off. Scrolling behaviour is shared with the other features and
 * lives in content.js.
 */

/** Show the back-to-top button once the page is scrolled this far. */
const TOP_AFTER_PX = 300;

/** Back-to-top state. */
let topEnabled = false;
let topButton = null;
let topVisible = false;
let topTicking = false;

/** The arrow, built with DOM calls so no markup is parsed at runtime. */
function createArrowIcon() {
  return createSvg(
    ["m6.4 12.7 5.6-5.6 5.6 5.6", "m6.4 18.5 5.6-5.6 5.6 5.6"],
    20,
  );
}

function topLabel() {
  const lang = (document.documentElement.lang || "en").toLowerCase();
  return lang.startsWith("fr") ? "Haut de la page" : "Back to top";
}

/** Scroll up, then put focus on the page title so the page announces itself. */
function scrollToTop() {
  window.scrollTo({ top: 0, behavior: scrollBehavior() });

  const heading = document.getElementById("wb-cont");
  if (!heading) return;
  if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
}

function mountTopButton() {
  if (topButton || !document.body) return;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "gcpro-top";
  button.setAttribute("aria-label", topLabel());
  button.title = topLabel();
  button.append(createArrowIcon());
  button.addEventListener("click", scrollToTop);

  document.body.append(button);
  topButton = button;
  topVisible = false;

  window.addEventListener("scroll", scheduleTopCheck, { passive: true });
  window.addEventListener("resize", scheduleTopCheck);
  updateTopVisibility();
}

function unmountTopButton() {
  if (!topButton) return;

  window.removeEventListener("scroll", scheduleTopCheck);
  window.removeEventListener("resize", scheduleTopCheck);
  topButton.removeEventListener("click", scrollToTop);
  topButton.remove();

  topButton = null;
  topVisible = false;
}

function scheduleTopCheck() {
  if (topTicking) return;
  topTicking = true;
  requestAnimationFrame(() => {
    topTicking = false;
    updateTopVisibility();
  });
}

function updateTopVisibility() {
  if (!topButton) return;

  // Stay put at the very bottom of the page: the button is still useful there,
  // and hiding it near the footer made it flicker in and out on short pages.
  const show = window.scrollY > TOP_AFTER_PX;

  if (show === topVisible) return;
  topVisible = show;
  topButton.classList.toggle("is-visible", show);
}

function applyBackToTop(enabled) {
  topEnabled = enabled;

  if (enabled) {
    if (document.body) mountTopButton();
    else document.addEventListener("DOMContentLoaded", onBodyReady, { once: true });
  } else {
    unmountTopButton();
  }
}
