// The offline cache (web/sw.js) must hold every file the app can load, and only files
// that exist: a missing file breaks the app offline, a listed file that doesn't exist
// makes the whole install fail (cache.addAll is all or nothing).
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = fileURLToPath(new URL("../../web/", import.meta.url));
const LOADABLE = /\.(html|css|js|mjs|wasm|webmanifest|svg|png|jpe?g|gif|webp|ico|woff2)$/i;

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [relative(WEB, path).split(sep).join("/")];
  });
}

function precacheList() {
  const source = readFileSync(join(WEB, "sw.js"), "utf8");
  const block = /const PRECACHE = \[([\s\S]*?)\];/.exec(source);
  assert.ok(block, "sw.js has a PRECACHE list");
  return [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

test("every file the app can load is precached", () => {
  const listed = new Set(precacheList());
  const loadable = walk(WEB).filter((p) => LOADABLE.test(p) && p !== "sw.js" && !p.endsWith(".md") && !p.endsWith("package.json"));
  const missing = loadable.filter((p) => !listed.has(p));
  assert.deepEqual(missing, [], `add these to PRECACHE in web/sw.js: ${missing.join(", ")}`);
});

test("every precached file exists", () => {
  for (const path of precacheList()) {
    if (path === "./") continue; // the folder itself: index.html
    assert.ok(existsSync(join(WEB, path)), `${path} is in PRECACHE but not in web/`);
  }
  assert.ok(precacheList().includes("./"), "the start page (./) is precached");
});

test("the precache list has no repeats and only relative paths", () => {
  const list = precacheList();
  assert.equal(new Set(list).size, list.length);
  for (const path of list) assert.ok(!path.startsWith("/") && !/^https?:/.test(path), `${path} must be relative`);
});

test("the cache name is versioned", () => {
  const source = readFileSync(join(WEB, "sw.js"), "utf8");
  assert.match(source, /const VERSION = "runforge-v\d+"/);
});
