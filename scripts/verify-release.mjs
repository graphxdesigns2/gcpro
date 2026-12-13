#!/usr/bin/env node
/**
 * Verify a published GCPro release the way Firefox sees it.
 *
 * After `.github/workflows/release.yml` commits `docs/updates.json` and the
 * signed `.xpi` to `main`, GitHub Pages serves them to installed copies.
 * This script re-downloads both from the public site and checks that the
 * update Firefox would receive is actually usable:
 *
 *   1. `updates.json` offers the expected version for the add-on id;
 *   2. the update link is HTTPS and on the same host as the manifest;
 *   3. the downloaded file's SHA-512 hex digest matches `update_hash`;
 *   4. the `.xpi` carries a signature (META-INF) and its own manifest has
 *      the right id and version.
 *
 * Any failure exits non-zero, so a release that would silently strand
 * installs on an old version turns the workflow red instead.
 *
 * Usage:
 *   node scripts/verify-release.mjs --version 0.4.10
 *   node scripts/verify-release.mjs --version 0.4.10 --timeout 60
 *   node scripts/verify-release.mjs --version 0.4.10 --once
 *
 * Pages can take a minute to publish a new commit, so by default the
 * manifest is polled for up to 10 minutes. --once checks the current state
 * immediately and is meant for local checks.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "manifest.json");

export const DEFAULT_BASE_URL = "https://graphxdesigns2.github.io/gcpro";
export const DEFAULT_EXTENSION_ID = "@gcpro-canada.ca";
const HASH_PATTERN = /^sha512:[0-9a-f]{128}$/i;

function argValue(name) {
  const eq = process.argv.find((arg) => arg.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const hasFlag = (name) => process.argv.includes(name);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The update entry for `version`, or null while it is not published yet. */
export function findUpdate(updates, { version, extensionId }) {
  const addon = updates?.addons?.[extensionId];
  if (!addon) return null;
  const entries = Array.isArray(addon.updates) ? addon.updates : [];
  return entries.find((entry) => entry?.version === version) || null;
}

/** Versions the manifest currently offers, for error messages. */
export function offeredVersions(updates, { extensionId }) {
  const entries = updates?.addons?.[extensionId]?.updates;
  if (!Array.isArray(entries)) return "none";
  const versions = entries.map((entry) => entry?.version).filter(Boolean);
  return versions.length ? versions.join(", ") : "none";
}

/**
 * Check the update hash exactly as Firefox parses it: a "sha512:" prefix and
 * a lowercase (or uppercase) hex digest. `sha512=<base64>` is the mistake
 * that silently aborted installs before, so reject any other shape.
 */
export function checkUpdateHash(buffer, updateHash) {
  if (typeof updateHash !== "string" || !HASH_PATTERN.test(updateHash)) {
    throw new Error(
      `update_hash must look like "sha512:<128 hex characters>", got ${JSON.stringify(
        updateHash
      )}`
    );
  }
  const expected = updateHash.slice("sha512:".length).toLowerCase();
  const actual = createHash("sha512")
    .update(Buffer.from(buffer))
    .digest("hex");
  if (actual !== expected) {
    throw new Error(
      `update_hash does not match the downloaded file (manifest ${expected.slice(
        0,
        16
      )}…, file ${actual.slice(0, 16)}…)`
    );
  }
  return actual;
}

/**
 * Check the downloaded `.xpi`: it must be a readable archive, carry a
 * META-INF signature, and contain a manifest with the expected add-on id and
 * version. Returns the file count and parsed manifest for logging.
 */
export function inspectXpi(buffer, { version, extensionId }) {
  let files;
  try {
    files = unzipSync(new Uint8Array(buffer));
  } catch {
    throw new Error("the update file is not a valid ZIP/XPI archive");
  }

  const names = Object.keys(files);
  const signature = names.filter((name) =>
    /^META-INF\/[^/]+\.(rsa|dsa|ec)$/i.test(name)
  );
  const signatureManifest = names.some((name) =>
    /^META-INF\/manifest\.mf$/i.test(name)
  );
  if (!signature.length || !signatureManifest) {
    throw new Error(
      "the update file is not signed (expected META-INF signature files)"
    );
  }

  const manifestName = names.find(
    (name) => name.toLowerCase() === "manifest.json"
  );
  if (!manifestName) {
    throw new Error("the update file has no manifest.json at its root");
  }

  let inner;
  try {
    inner = JSON.parse(strFromU8(files[manifestName]));
  } catch {
    throw new Error("the update file's manifest.json is not valid JSON");
  }

  if (inner.version !== version) {
    throw new Error(
      `the update file contains version ${inner.version}, not ${version}`
    );
  }
  const id = inner.browser_specific_settings?.gecko?.id;
  if (id !== extensionId) {
    throw new Error(
      `the update file is for add-on ${JSON.stringify(id)}, not ${extensionId}`
    );
  }

  return { files: names.length, manifest: inner };
}

async function fetchOk(fetcher, url, timeoutMs = 30_000) {
  const controller =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetcher(url, {
      cache: "no-store",
      signal: controller?.signal,
    });
    if (!response?.ok) {
      throw new Error(`HTTP ${response?.status ?? "error"} for ${url}`);
    }
    return response;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Run every public check. Resolves with the update entry on success and
 * rejects with a readable reason on failure.
 */
export async function verifyRelease({
  version,
  extensionId = DEFAULT_EXTENSION_ID,
  baseUrl = DEFAULT_BASE_URL,
  timeoutMs = 600_000,
  intervalMs = 10_000,
  once = false,
  fetcher = globalThis.fetch,
  log = console.log,
} = {}) {
  if (!/^\d+\.\d+\.\d+$/.test(String(version || ""))) {
    throw new Error(`--version must be X.Y.Z, got ${JSON.stringify(version)}`);
  }
  if (typeof fetcher !== "function") {
    throw new Error("no fetch implementation available");
  }

  const site = baseUrl.replace(/\/+$/, "");
  const manifestUrl = `${site}/updates.json`;
  const deadline = Date.now() + (once ? 0 : timeoutMs);
  let entry = null;
  let lastState = "not checked yet";

  for (;;) {
    try {
      const response = await fetchOk(
        fetcher,
        `${manifestUrl}?verify=${Date.now()}`,
        30_000
      );
      const updates = await response.json();
      entry = findUpdate(updates, { version, extensionId });
      if (!entry) {
        lastState = `it offers ${offeredVersions(updates, {
          extensionId,
        })}`;
        if (!updates?.addons?.[extensionId]) {
          lastState = `it has no entry for ${extensionId}`;
        }
      }
    } catch (error) {
      lastState = error.message;
    }

    if (entry) break;
    if (Date.now() >= deadline) {
      throw new Error(
        `${manifestUrl} did not offer ${version} in time (${lastState})`
      );
    }
    log(`Waiting for ${manifestUrl} to offer ${version} (${lastState})…`);
    await sleep(intervalMs);
  }

  log(`ok - updates.json offers ${version} for ${extensionId}`);

  let link;
  try {
    link = new URL(entry.update_link);
  } catch {
    throw new Error(
      `update_link is not a valid URL: ${JSON.stringify(entry.update_link)}`
    );
  }
  if (link.protocol !== "https:") {
    throw new Error(`update_link must use HTTPS, got ${link.href}`);
  }
  if (link.origin !== new URL(manifestUrl).origin) {
    throw new Error(
      `update_link must be served from ${new URL(manifestUrl).origin}, ` +
        `not ${link.origin} (update checks must not depend on a second host)`
    );
  }
  log(`ok - update_link is HTTPS on the manifest host`);

  const download = await fetchOk(
    fetcher,
    `${link.href}${link.search ? "&" : "?"}verify=${Date.now()}`,
    60_000
  );
  const bytes = new Uint8Array(await download.arrayBuffer());
  checkUpdateHash(bytes, entry.update_hash);
  log(`ok - sha512 matches (${bytes.byteLength} bytes)`);

  const inspected = inspectXpi(bytes, { version, extensionId });
  log(
    `ok - signed .xpi, ${inspected.files} files, manifest ${inspected.manifest.version} (${extensionId})`
  );

  return { entry, bytes: bytes.byteLength };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const version = argValue("--version");
  if (!version) {
    console.error(
      "Usage: node scripts/verify-release.mjs --version X.Y.Z [--once] " +
        "[--timeout seconds] [--interval seconds] [--base-url url] [--extension-id id]"
    );
    process.exit(2);
  }

  let extensionId = argValue("--extension-id");
  if (!extensionId) {
    try {
      extensionId =
        JSON.parse(readFileSync(manifestPath, "utf8")).browser_specific_settings
          ?.gecko?.id || DEFAULT_EXTENSION_ID;
    } catch {
      extensionId = DEFAULT_EXTENSION_ID;
    }
  }

  const seconds = (flag, fallback) => {
    const value = Number(argValue(flag));
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };

  verifyRelease({
    version,
    extensionId,
    baseUrl: argValue("--base-url") || process.env.PAGES_BASE_URL || DEFAULT_BASE_URL,
    timeoutMs: seconds("--timeout", 600) * 1000,
    intervalMs: seconds("--interval", 10) * 1000,
    once: hasFlag("--once"),
  })
    .then(() => {
      console.log(`\nRelease ${version} verified from the public site.`);
    })
    .catch((error) => {
      console.error(`\nRelease verification failed: ${error.message}`);
      process.exit(1);
    });
}
