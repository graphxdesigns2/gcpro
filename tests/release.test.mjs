import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import {
  checkUpdateHash,
  findUpdate,
  inspectXpi,
  verifyRelease,
} from "../scripts/verify-release.mjs";

const BASE = "https://example.test/gcpro";
const ID = "@gcpro-canada.ca";
const VERSION = "0.4.10";

const hashHex = (bytes) =>
  createHash("sha512").update(Buffer.from(bytes)).digest("hex");

/** A minimal XPI, signed or not, with the given internal manifest values. */
function makeXpi({
  version = VERSION,
  id = ID,
  signed = true,
  extra = {},
} = {}) {
  const files = {
    "manifest.json": strToU8(
      JSON.stringify({
        manifest_version: 2,
        version,
        browser_specific_settings: { gecko: { id } },
      })
    ),
    "content.js": strToU8("// fixture\n"),
    ...extra,
  };
  if (signed) {
    files["META-INF/manifest.mf"] = strToU8("Manifest-Version: 1.0\n");
    files["META-INF/mozilla.sf"] = strToU8("Signature-Version: 1.0\n");
    files["META-INF/mozilla.rsa"] = new Uint8Array([1, 2, 3, 4]);
  }
  return zipSync(files);
}

function manifestFor({ hash, link = `${BASE}/releases/gcpro-${VERSION}.xpi` }) {
  return {
    addons: {
      [ID]: {
        updates: [{ version: VERSION, update_link: link, update_hash: hash }],
      },
    },
  };
}

function jsonResponse(body) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    arrayBuffer: async () => {
      throw new Error("not a binary response");
    },
  };
}

function binaryResponse(bytes) {
  return {
    ok: true,
    status: 200,
    json: async () => {
      throw new Error("not a JSON response");
    },
    arrayBuffer: async () => bytes.slice().buffer,
  };
}

function fetcherFor({ updates, xpi }) {
  return async (url) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/updates.json")) return jsonResponse(updates);
    if (pathname.endsWith(".xpi")) {
      return xpi ? binaryResponse(xpi) : { ok: false, status: 404 };
    }
    return { ok: false, status: 404 };
  };
}

const run = (options) =>
  verifyRelease({ baseUrl: BASE, log: () => {}, ...options });

test("verifies a correctly published release end to end", async () => {
  const xpi = makeXpi();
  const result = await run({
    version: VERSION,
    fetcher: fetcherFor({
      updates: manifestFor({ hash: `sha512:${hashHex(xpi)}` }),
      xpi,
    }),
  });
  assert.equal(result.entry.version, VERSION);
  assert.equal(result.entry.update_hash, `sha512:${hashHex(xpi)}`);
});

test("waits for Pages to publish the new version", async () => {
  const xpi = makeXpi();
  const fresh = manifestFor({ hash: `sha512:${hashHex(xpi)}` });
  const stale = {
    addons: {
      [ID]: {
        updates: [
          {
            version: "0.4.9",
            update_link: `${BASE}/releases/gcpro-0.4.9.xpi`,
            update_hash: `sha512:${"0".repeat(128)}`,
          },
        ],
      },
    },
  };
  let calls = 0;
  const fetcher = async (url) => {
    if (new URL(url).pathname.endsWith("/updates.json")) {
      calls++;
      return jsonResponse(calls === 1 ? stale : fresh);
    }
    return binaryResponse(xpi);
  };
  const result = await run({ version: VERSION, intervalMs: 1, fetcher });
  assert.equal(result.entry.version, VERSION);
  assert.equal(calls, 2);
});

test("fails clearly when the version is never offered", async () => {
  const xpi = makeXpi();
  const stale = manifestFor({ hash: `sha512:${hashHex(xpi)}` });
  stale.addons[ID].updates[0].version = "0.4.9";
  await assert.rejects(
    run({
      version: VERSION,
      once: true,
      fetcher: fetcherFor({ updates: stale, xpi }),
    }),
    /did not offer 0\.4\.10 in time .*offers 0\.4\.9/
  );
});

test("rejects a hash that does not match the file", async () => {
  const xpi = makeXpi();
  const wrong = `sha512:${hashHex(new Uint8Array([9, 9, 9]))}`;
  await assert.rejects(
    run({
      version: VERSION,
      once: true,
      fetcher: fetcherFor({ updates: manifestFor({ hash: wrong }), xpi }),
    }),
    /update_hash does not match/
  );
});

test("rejects the old sha512=base64 hash shape", () => {
  assert.throws(
    () => checkUpdateHash(makeXpi(), "sha512=YWJjZA=="),
    /sha512:<128 hex characters>/
  );
});

test("rejects an unsigned .xpi", () => {
  assert.throws(
    () => inspectXpi(makeXpi({ signed: false }), { version: VERSION, extensionId: ID }),
    /not signed/
  );
});

test("rejects a .xpi built for another version", async () => {
  const xpi = makeXpi({ version: "0.4.9" });
  await assert.rejects(
    run({
      version: VERSION,
      once: true,
      fetcher: fetcherFor({
        updates: manifestFor({ hash: `sha512:${hashHex(xpi)}` }),
        xpi,
      }),
    }),
    /contains version 0\.4\.9, not 0\.4\.10/
  );
});

test("rejects a .xpi built for another add-on id", () => {
  assert.throws(
    () =>
      inspectXpi(makeXpi({ id: "@someone-else" }), {
        version: VERSION,
        extensionId: ID,
      }),
    /not @gcpro-canada\.ca/
  );
});

test("rejects an update link on another host", async () => {
  const xpi = makeXpi();
  const updates = manifestFor({
    hash: `sha512:${hashHex(xpi)}`,
    link: `https://downloads.example.test/gcpro-${VERSION}.xpi`,
  });
  await assert.rejects(
    run({
      version: VERSION,
      once: true,
      fetcher: fetcherFor({ updates, xpi }),
    }),
    /must be served from https:\/\/example\.test/
  );
});

test("rejects a non-HTTPS update link", async () => {
  const xpi = makeXpi();
  const updates = manifestFor({
    hash: `sha512:${hashHex(xpi)}`,
    link: `http://example.test/gcpro/releases/gcpro-${VERSION}.xpi`,
  });
  await assert.rejects(
    run({
      version: VERSION,
      once: true,
      fetcher: fetcherFor({ updates, xpi }),
    }),
    /must use HTTPS/
  );
});

test("findUpdate ignores entries for a different version", () => {
  const updates = manifestFor({ hash: `sha512:${"a".repeat(128)}` });
  assert.equal(findUpdate(updates, { version: VERSION, extensionId: ID })?.version, VERSION);
  assert.equal(findUpdate(updates, { version: "0.4.11", extensionId: ID }), null);
  assert.equal(findUpdate({}, { version: VERSION, extensionId: ID }), null);
});
