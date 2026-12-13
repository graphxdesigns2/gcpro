"use strict";

/**
 * Environment switcher: the movable Live / Preview bar. It navigates to the
 * same page on the other host and remembers where the bar was left. Shared
 * helpers (createEl) and the preview-host constant live in content.js; the
 * sliders icon for the comparison panel lives in compare-panel.js.
 */

/** Environment switcher state. */
let envEnabled = false;
let envRoot = null;
let envHandle = null;
let envLiveSwitch = null;
let envPreviewSwitch = null;
let envHighlight = null;
let envMode = /(^|\.)canada-preview\.adobecqms\.net$/i.test(location.hostname)
  ? "preview"
  : "live";
let envDrag = null;

/* ------------------------------------------------------ environment switcher */

const ENV_POSITION_KEY = "environmentSwitcherPosition";
const ENV_MARGIN = 8;
const ENV_STEP = 16;
const ENV_STEP_LARGE = 40;

const ENV_LIVE_HOST = "www.canada.ca";
/* The bar is extension chrome, not page content, so it stays in English on
   French pages too. */
const ENV_LABELS = Object.freeze({
  title: "Environment",
  live: "Live",
  preview: "Preview",
  move: "Move environment switcher",
});

/** A grip of six dots, used as the drag handle. */
function createGripIcon() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  for (const [cx, cy] of [
    [6, 4],
    [10, 4],
    [6, 8],
    [10, 8],
    [6, 12],
    [10, 12],
  ]) {
    const dot = document.createElementNS(NS, "circle");
    dot.setAttribute("cx", String(cx));
    dot.setAttribute("cy", String(cy));
    dot.setAttribute("r", "1.25");
    dot.setAttribute("fill", "currentColor");
    svg.append(dot);
  }

  return svg;
}

function createEnvSwitch(mode, label) {
  const button = createEl("button", "gcpro-env-switch", label);
  button.type = "button";
  button.dataset.env = mode;
  button.setAttribute("role", "switch");
  button.setAttribute("aria-checked", String(mode === envMode));
  button.addEventListener("click", () => setEnvironmentMode(mode, true));

  return button;
}

/** Line the highlight up with the label of the selected environment. */
function positionEnvHighlight() {
  if (!envRoot || !envHighlight) return;

  const active = envMode === "live" ? envLiveSwitch : envPreviewSwitch;
  if (!active) return;

  envHighlight.style.width = `${active.offsetWidth}px`;
  envHighlight.style.transform = `translateX(${active.offsetLeft}px)`;
}

/** Whether the current host is the live canada.ca site. */
function isEnvLiveHost(host) {
  return host === "canada.ca" || host === ENV_LIVE_HOST;
}

/**
 * The same page in the requested environment, or null when the current host
 * has no counterpart. The preview site mirrors canada.ca paths, so only the
 * host changes; path, query and fragment are kept.
 */
function environmentUrl(mode) {
  const url = new URL(location.href);
  const target = mode === "preview" ? ENV_PREVIEW_HOST : ENV_LIVE_HOST;
  if (url.hostname === target) return null;

  const canSwitch =
    mode === "preview"
      ? isEnvLiveHost(url.hostname)
      : isEnvPreviewHost(url.hostname);
  if (!canSwitch) return null;

  url.protocol = "https:";
  url.hostname = target;
  url.port = "";
  return url.href;
}

function setEnvironmentMode(mode, navigate = false) {
  if (mode !== "live" && mode !== "preview") return;

  if (navigate) {
    const target = environmentUrl(mode);
    if (target) {
      location.assign(target);
      return;
    }
  }

  envMode = mode;
  if (!envRoot) return;

  envRoot.dataset.environment = mode;
  envLiveSwitch?.setAttribute("aria-checked", String(mode === "live"));
  envPreviewSwitch?.setAttribute("aria-checked", String(mode === "preview"));
  positionEnvHighlight();
}

function mountEnvironmentSwitcher() {
  if (envRoot || !document.body) return;

  const labels = ENV_LABELS;
  const root = createEl("div", "gcpro-env");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", labels.title);
  root.lang = "en";
  root.dataset.environment = envMode;

  const handle = createEl("button", "gcpro-env-handle");
  handle.type = "button";
  handle.setAttribute("aria-label", labels.move);
  handle.title = labels.move;
  handle.append(createGripIcon());

  const options = createEl("div", "gcpro-env-options");
  const highlight = createEl("span", "gcpro-env-highlight");
  highlight.setAttribute("aria-hidden", "true");
  const live = createEnvSwitch("live", labels.live);
  const preview = createEnvSwitch("preview", labels.preview);
  options.append(highlight, live, preview);

  root.append(handle, options);
  document.body.append(root);

  envRoot = root;
  envHandle = handle;
  envLiveSwitch = live;
  envPreviewSwitch = preview;
  envHighlight = highlight;

  handle.addEventListener("pointerdown", onEnvPointerDown);
  handle.addEventListener("pointermove", onEnvPointerMove);
  handle.addEventListener("pointerup", endEnvDrag);
  handle.addEventListener("pointercancel", endEnvDrag);
  handle.addEventListener("keydown", onEnvHandleKeydown);
  window.addEventListener("resize", onEnvViewportChange);

  setEnvironmentMode(envMode);
  positionEnvHighlight();
  document.fonts?.ready.then(() => positionEnvHighlight());
  restoreEnvPosition();
}

function unmountEnvironmentSwitcher() {
  if (!envRoot) return;

  envHandle?.removeEventListener("pointerdown", onEnvPointerDown);
  envHandle?.removeEventListener("pointermove", onEnvPointerMove);
  envHandle?.removeEventListener("pointerup", endEnvDrag);
  envHandle?.removeEventListener("pointercancel", endEnvDrag);
  envHandle?.removeEventListener("keydown", onEnvHandleKeydown);
  window.removeEventListener("resize", onEnvViewportChange);

  envRoot.remove();
  envRoot = null;
  envHandle = null;
  envLiveSwitch = null;
  envPreviewSwitch = null;
  envHighlight = null;
  envDrag = null;
}

function applyEnvironmentSwitcher(enabled) {
  envEnabled = enabled;

  if (enabled) {
    if (document.body) mountEnvironmentSwitcher();
    else document.addEventListener("DOMContentLoaded", onBodyReady, { once: true });
  } else {
    unmountEnvironmentSwitcher();
  }
}

function applyEnvPosition(position) {
  if (!envRoot) return;

  envRoot.style.left = `${Math.round(position.left)}px`;
  envRoot.style.top = `${Math.round(position.top)}px`;
  envRoot.style.right = "auto";
  envRoot.style.bottom = "auto";
  // Explicit coordinates replace the default bottom-centre anchoring.
  envRoot.style.transform = "none";
}

/** Keep the whole box inside the viewport, even after a resize. */
function clampEnvPosition(left, top) {
  const rect = envRoot?.getBoundingClientRect();
  const width = rect?.width || 190;
  const height = rect?.height || 96;

  return {
    left: Math.min(
      Math.max(ENV_MARGIN, left),
      Math.max(ENV_MARGIN, window.innerWidth - width - ENV_MARGIN)
    ),
    top: Math.min(
      Math.max(ENV_MARGIN, top),
      Math.max(ENV_MARGIN, window.innerHeight - height - ENV_MARGIN)
    ),
  };
}

function onEnvPointerDown(event) {
  if (!envRoot || !envHandle) return;
  if (event.pointerType === "mouse" && event.button !== 0) return;

  const rect = envRoot.getBoundingClientRect();
  envDrag = {
    pointerId: event.pointerId,
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
  };

  // Switch from the default left anchoring to explicit coordinates before
  // moving, so the drag follows the pointer from wherever the box sits.
  applyEnvPosition({ left: rect.left, top: rect.top });
  envRoot.classList.add("is-dragging");

  try {
    envHandle.setPointerCapture(event.pointerId);
  } catch {
    // The pointer may already be gone; dragging simply does not start.
  }

  event.preventDefault();
}

function onEnvPointerMove(event) {
  if (!envDrag || !envRoot || event.pointerId !== envDrag.pointerId) return;

  applyEnvPosition(
    clampEnvPosition(
      event.clientX - envDrag.offsetX,
      event.clientY - envDrag.offsetY
    )
  );
  event.preventDefault();
}

function endEnvDrag(event) {
  if (!envDrag) return;
  if (event && event.pointerId !== envDrag.pointerId) return;

  const pointerId = envDrag.pointerId;
  envDrag = null;
  envRoot?.classList.remove("is-dragging");

  if (envHandle?.hasPointerCapture(pointerId)) {
    envHandle.releasePointerCapture(pointerId);
  }

  saveEnvPosition();
}

/** Arrow keys move the box while the handle has focus. */
function onEnvHandleKeydown(event) {
  if (!envRoot) return;

  const step = event.shiftKey ? ENV_STEP_LARGE : ENV_STEP;
  let dx = 0;
  let dy = 0;

  switch (event.key) {
    case "ArrowLeft":
      dx = -step;
      break;
    case "ArrowRight":
      dx = step;
      break;
    case "ArrowUp":
      dy = -step;
      break;
    case "ArrowDown":
      dy = step;
      break;
    default:
      return;
  }

  event.preventDefault();
  const rect = envRoot.getBoundingClientRect();
  applyEnvPosition(clampEnvPosition(rect.left + dx, rect.top + dy));
  saveEnvPosition();
}

function onEnvViewportChange() {
  positionEnvHighlight();

  if (!envRoot || !envRoot.style.left) return;

  const rect = envRoot.getBoundingClientRect();
  applyEnvPosition(clampEnvPosition(rect.left, rect.top));
}

async function restoreEnvPosition() {
  try {
    const stored = await browser.storage.local.get(ENV_POSITION_KEY);
    const position = stored?.[ENV_POSITION_KEY];
    if (!envRoot || !position || envDrag || envRoot.style.left) return;

    const left = Number(position.left);
    const top = Number(position.top);
    if (!Number.isFinite(left) || !Number.isFinite(top)) return;

    applyEnvPosition(clampEnvPosition(left, top));
  } catch {
    // A missing position leaves the default bottom-centre spot.
  }
}

function saveEnvPosition() {
  if (!envRoot) return;

  const rect = envRoot.getBoundingClientRect();
  try {
    browser.storage.local
      .set({
        [ENV_POSITION_KEY]: {
          left: Math.round(rect.left),
          top: Math.round(rect.top),
        },
      })
      .catch(() => {});
  } catch {
    // Storage can be unavailable in private windows; the position is cosmetic.
  }
}

