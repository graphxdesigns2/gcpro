// Shared packaging rules for web-ext lint / build / run.
// Everything listed here is development-only and must never ship in the
// extension ZIP that is uploaded to addons.mozilla.org.
export default {
  ignoreFiles: [
    "node_modules/**",
    "node_modules",
    "web-ext-artifacts/**",
    "web-ext-artifacts",
    ".openchamber/**",
    ".openchamber",
    "demo/**",
    "demo",
    "tests/**",
    "tests",
    "skills/**",
    "skills",
    "popup/designs/**",
    "popup/designs",
    "icons/alternates/**",
    "icons/alternates",
    "_test-*.html",
    "scripts/**",
    "scripts",
    ".github/**",
    ".github",
    "docs/**",
    "docs",
    "popup/_js-test.html",
    "package.json",
    "package-lock.json",
    "web-ext-config.mjs",
  ],
};
