// The offline cache. On install it stores every file the app needs (the "app shell",
// the compiler included); after that every same-origin GET is answered from the cache
// at once while the network refreshes the cache in the background ("stale while
// revalidate"). So a venue with bad wifi still works, and a new version arrives on the
// next load. Paths are relative to this file, so it works under any sub-path.
//
// Change VERSION whenever PRECACHE changes; tests/web/ui-precache.test.mjs checks that
// the list has every file the app can load, and only files that exist.

const VERSION = "runforge-v7";

const PRECACHE = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/app.css",
  "css/faceplate.css",
  "img/favicon-48.png",
  "img/icon-192.png",
  "img/logo-128.webp",
  "img/logo-512.webp",
  "js/core/codegen.js",
  "js/core/config.js",
  "js/core/lines.js",
  "js/core/path_math.js",
  "js/core/programs.js",
  "js/core/session.js",
  "js/core/setup_flow.js",
  "js/core/units.js",
  "js/core/songs.js",
  "js/hub/base.js",
  "js/hub/ble.js",
  "js/hub/compiler.js",
  "js/hub/errors.js",
  "js/hub/fake.js",
  "js/hub/protocol.js",
  "js/ui/banner.js",
  "js/ui/brand.js",
  "js/ui/codepanel.js",
  "js/ui/controls.js",
  "js/ui/copy.js",
  "js/ui/dialogs.js",
  "js/ui/dom.js",
  "js/ui/gears.js",
  "js/ui/hubgate.js",
  "js/ui/keys.js",
  "js/ui/look.js",
  "js/ui/main.js",
  "js/ui/map.js",
  "js/ui/onboarding.js",
  "js/ui/settings.js",
  "js/ui/song.js",
  "js/ui/syntax.js",
  "js/ui/theme.js",
  "vendor/atkinson-hyperlegible/atkinson-hyperlegible-mono-latin-wght-normal.woff2",
  "vendor/atkinson-hyperlegible/atkinson-hyperlegible-next-latin-wght-normal.woff2",
  "vendor/mpy-cross-v6/mpy-cross-v6.js",
  "vendor/mpy-cross-v6/mpy-cross-v6.wasm",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(PRECACHE.map((path) => new Request(path, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("runforge-") && key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(staleWhileRevalidate(event, request));
});

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(VERSION);
  // "?demo" and "?fake" are the same page: look the page up without its query.
  const cached = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
  const refresh = fetch(request)
    .then((response) => {
      if (response.ok && response.type === "basic") {
        const key = request.mode === "navigate" ? new URL("./", self.location.href).href : request;
        cache.put(key, response.clone());
      }
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(refresh);
    return cached;
  }
  const response = await refresh;
  return response || new Response("RunForge is offline and this file isn't saved yet.", { status: 503, headers: { "Content-Type": "text/plain" } });
}
