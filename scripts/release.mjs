#!/usr/bin/env node
/**
 * GCPro release: bump the version, lint, sign with AMO, hash the signed
 * .xpi, and write docs/updates.json — the manifest Firefox polls (via the
 * update_url in manifest.json) to offer users the new version.
 *
 * Usage:
 *   node scripts/release.mjs [--bump patch|minor|major] [--version X.Y.Z]
 *                            [--channel unlisted|listed]
 *                            [--skip-sign] [--bump-only] [--dry-run]
 *
 * Signing needs AMO API credentials (addons.mozilla.org -> Management ->
 * API keys) in AMO_API_KEY / AMO_API_SECRET, or WEB_EXT_API_KEY /
 * WEB_EXT_API_SECRET. The GitHub workflow supplies them from secrets.
 * The signed .xpi it leaves in web-ext-artifacts/ is copied to
 * docs/releases/ for GitHub Pages to serve at the update_link target, and
 * the workflow also uploads it to the GitHub Release as an archive.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectXpi } from "./verify-release.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = path.join(root, "package.json");
const manifestPath = path.join(root, "manifest.json");
const artifactsDir = path.join(root, "web-ext-artifacts");
const updatesPath = path.join(root, "docs", "updates.json");
const pagesReleasesDir = path.join(root, "docs", "releases");
const webExtBin = path.join(root, "node_modules", "web-ext", "bin", "web-ext.js");
// The signed .xpi is served from GitHub Pages alongside updates.json, not
// only as a GitHub Release asset: a network can let Firefox poll the
// manifest yet block the release-asset download host, failing the update
// silently after the check succeeds. The workflow still uploads the signed
// file to the Release as an archive.
const pagesBaseUrl =
  process.env.PAGES_BASE_URL || "https://graphxdesigns2.github.io/gcpro";

function argValue(name) {
  const eq = process.argv.find((arg) => arg.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const hasFlag = (name) => process.argv.includes(name);
const dryRun = hasFlag("--dry-run") || hasFlag("--dryrun");
const skipSign = hasFlag("--skip-sign") || hasFlag("--bump-only");
const channel = argValue("--channel") || "unlisted";

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function bumpVersion(version, kind) {
  const parts = String(version).split(".").map((part) => parseInt(part, 10));
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
    throw new Error(`Cannot bump version "${version}"; expected X.Y.Z.`);
  }
  if (kind === "major") return `${parts[0] + 1}.0.0`;
  if (kind === "minor") return `${parts[0]}.${parts[1] + 1}.0`;
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

function runWebExt(args) {
  const result = spawnSync(process.execPath, [webExtBin, ...args], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error(`web-ext ${args[0]} failed (exit ${result.status}).`);
  }
}

/**
 * Lint the source, tolerating the one error that does not apply here:
 * MANIFEST_UPDATE_URL is rejected for AMO-hosted listings, but an unlisted,
 * self-hosted build needs update_url to receive updates at all.
 */
function lintRelease() {
  const result = spawnSync(
    process.execPath,
    [webExtBin, "lint", "--source-dir", ".", "--output", "json"],
    { cwd: root, encoding: "utf8" }
  );

  let report = null;
  try {
    report = JSON.parse(result.stdout || "{}");
  } catch {
    // Fall through to the status check below.
  }

  const errors = (report?.errors || []).filter(
    (error) => error.code !== "MANIFEST_UPDATE_URL"
  );
  if (errors.length) {
    console.error(JSON.stringify(errors, null, 2));
    throw new Error(`web-ext lint failed with ${errors.length} error(s).`);
  }
  if (!report) {
    throw new Error(`web-ext lint failed (exit ${result.status}).`);
  }
  console.log(
    `Lint clean (${report.summary?.warnings || 0} warning(s), ` +
      "update_url accepted for self-hosted updates)."
  );
}

const pkg = readJson(pkgPath);
const manifest = readJson(manifestPath);
const extensionId = manifest.browser_specific_settings?.gecko?.id;
if (!extensionId) throw new Error("manifest.json has no browser_specific_settings.gecko.id.");

const requested = argValue("--version");
const bump = argValue("--bump") || "patch";
const version = requested || bumpVersion(pkg.version, bump);
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`Version "${version}" is not X.Y.Z.`);
}

const apiKey = process.env.AMO_API_KEY || process.env.WEB_EXT_API_KEY;
const apiSecret = process.env.AMO_API_SECRET || process.env.WEB_EXT_API_SECRET;
if (!skipSign && !dryRun && (!apiKey || !apiSecret)) {
  throw new Error(
    "AMO API credentials missing: set AMO_API_KEY and AMO_API_SECRET " +
      "(addons.mozilla.org -> Management -> API keys), or pass --skip-sign."
  );
}
if (!existsSync(webExtBin)) {
  throw new Error("web-ext not installed; run `npm ci` first.");
}

console.log(`GCPro ${pkg.version} -> ${version} (channel: ${channel})`);
if (dryRun) {
  console.log(
    "Dry run: would bump manifest.json/package.json, lint, sign" +
      (skipSign ? " (skipped)" : "") +
      ", hash the .xpi, copy it to docs/releases/, and write docs/updates.json. Nothing was changed."
  );
  process.exit(0);
}

// Keep the two version numbers in sync; the manifest's is authoritative for
// Firefox, package.json's is what this script bumps from. Replace only the
// version string so the files keep their formatting.
for (const file of [pkgPath, manifestPath]) {
  const text = readFileSync(file, "utf8");
  if (!/"version"\s*:/.test(text)) {
    throw new Error(`No version field found in ${path.basename(file)}.`);
  }
  writeFileSync(
    file,
    text.replace(/"version"\s*:\s*"[^"]*"/, `"version": "${version}"`)
  );
}
console.log(`Bumped version to ${version} in package.json and manifest.json.`);

if (hasFlag("--bump-only")) {
  console.log("Bump only: commit these files, tag v" + version + ", and push the tag.");
  process.exit(0);
}

lintRelease();

if (skipSign) {
  runWebExt(["build", "--source-dir", ".", "--overwrite-dest"]);
  console.log("Signed nothing (--skip-sign); unsigned build left in web-ext-artifacts/.");
  process.exit(0);
}

runWebExt([
  "sign",
  "--source-dir",
  ".",
  "--api-key",
  apiKey,
  "--api-secret",
  apiSecret,
  "--channel",
  channel,
]);

const candidates = readdirSync(artifactsDir)
  .filter((name) => name.endsWith(`-${version}.xpi`))
  .map((name) => {
    const filePath = path.join(artifactsDir, name);
    return { name, path: filePath, mtime: statSync(filePath).mtimeMs };
  })
  .sort((a, b) => b.mtime - a.mtime);
if (candidates.length !== 1) {
  // Never fall back to "the newest .xpi": a stale build would be signed
  // under a version it does not contain, and nobody would notice.
  const found = candidates.map((entry) => entry.name).join(", ") || "none";
  throw new Error(
    `Expected exactly one signed .xpi for ${version} in ${artifactsDir}; ` +
      `found ${candidates.length} (${found}).`
  );
}
const signedFile = candidates[0];
const signedBytes = readFileSync(signedFile.path);
// The file's own manifest must agree with the release before it is hashed.
inspectXpi(signedBytes, { version, extensionId });
console.log(`Signed build checked: ${signedFile.name} has ${version} and ${extensionId}.`);

const hash = createHash("sha512").update(signedBytes).digest("hex");
const updateFileName = `gcpro-${version}.xpi`;
mkdirSync(pagesReleasesDir, { recursive: true });
copyFileSync(signedFile.path, path.join(pagesReleasesDir, updateFileName));
const updateLink = `${pagesBaseUrl}/releases/${updateFileName}`;

mkdirSync(path.dirname(updatesPath), { recursive: true });
writeFileSync(
  updatesPath,
  `${JSON.stringify(
    {
      addons: {
        [extensionId]: {
          updates: [
            {
              version,
              update_link: updateLink,
              // Firefox splits update_hash on ":" and compares the data
              // against the lowercase hex digest it computes for the file,
              // so the separator must be ":" and the hash must be hex, not
              // base64: "sha512=<base64>" makes it try to init a hash
              // algorithm literally named "sha512=<hash>" and the install
              // aborts before it starts.
              update_hash: `sha512:${hash}`,
            },
          ],
        },
      },
    },
    null,
    2
  )}\n`
);

console.log(`Signed ${signedFile.name} and wrote docs/updates.json.`);
console.log("");
console.log("Next steps:");
console.log(`  git add manifest.json package.json docs/updates.json`);
console.log(`  git commit -m "Release v${version}"`);
console.log(`  git tag v${version} && git push origin main v${version}`);
console.log("The tag triggers .github/workflows/release.yml, which uploads");
console.log("the signed .xpi to the GitHub Release and publishes updates.json.");
