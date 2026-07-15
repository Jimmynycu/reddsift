import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

let workerPromise;

async function loadWorker() {
  if (workerPromise) return workerPromise;
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  workerPromise = import(workerUrl.href).then((module) => module.default);
  return workerPromise;
}

const context = { waitUntil() {}, passThroughOnException() {} };

async function render() {
  const worker = await loadWorker();

  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    context,
  );
}

test("server-renders the Community Relay localhost preview", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Community Relay — Local Control Panel Preview<\/title>/i);
  assert.match(html, /Community Relay/);
  assert.match(html, /Safe API preview/);
  assert.match(html, />Home<\/button>/);
  assert.match(html, />Communities<\/button>/);
  assert.match(html, />Filters<\/button>/);
  assert.match(html, /Loading your setup/);
});

test("compiled worker serves the versioned same-origin control API", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(
    new Request("http://localhost/api/v1/bootstrap", {
      headers: {
        accept: "application/json",
        "x-community-relay-api-version": "1.0",
        "x-request-id": "rendered-api-check",
      },
    }),
    {},
    context,
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/i);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const envelope = await response.json();
  assert.equal(envelope.apiVersion, "1.0");
  assert.equal(envelope.requestId, "rendered-api-check");
  assert.equal(envelope.data.capabilities.backendMode, "preview");
  assert.equal(envelope.data.capabilities.liveWrites, false);
  assert.equal(envelope.data.connection.authenticated, false);
  assert.match(envelope.data.configuration.revision, /^preview-\d+$/);
});

test("frontend uses the same-origin API boundary without exposing backend credentials", async () => {
  const [page, client, worker, layout, styles, packageText, design] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../frontend/control-plane-client.ts", import.meta.url), "utf8"),
    readFile(new URL("../worker/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../design.md", import.meta.url), "utf8"),
  ]);
  const packageJson = JSON.parse(packageText);

  assert.match(page, /"use client"/);
  assert.match(page, /createControlPlaneClient/);
  assert.match(page, /client\.bootstrap\(/);
  assert.match(page, /client\.saveConfiguration\(/);
  assert.match(page, /client\.previewRules\(/);
  assert.match(page, /client\.suggestCommunities\(/);
  assert.match(page, /client\.resolveCommunity\(/);
  assert.match(page, /role="combobox"/);
  assert.match(page, /aria-autocomplete="list"/);
  assert.match(page, /role="listbox"/);
  assert.match(page, /Photos & videos only/);
  assert.match(page, /No photo-only posts/);
  assert.match(page, /Built-in safety is always on/);
  assert.match(page, /Save filter rules/);
  assert.match(page, /Notes for a future smart filter/);
  assert.doesNotMatch(page, /requiredAny:\s*checked\s*\?\s*\["rescue"\]/);
  assert.doesNotMatch(page, /blockedAny:\s*checked\s*\?\s*\["sale"\]/);
  assert.match(page, /destinationDraft/);
  assert.match(page, /Backend details/);
  assert.match(page, /Local control API connected/);
  assert.match(client, /"\/api\/v1\/bootstrap"/);
  assert.match(client, /"\/api\/v1\/configuration"/);
  assert.match(client, /"\/api\/v1\/rules\/preview"/);
  assert.match(client, /"\/api\/v1\/commands"/);
  assert.doesNotMatch(client, /https?:\/\//);
  assert.doesNotMatch(`${page}\n${client}`, /DEVVIT_CONTROL_TOKEN|Authorization:\s*`Bearer/);
  assert.doesNotMatch(`${page}\n${client}`, /localStorage|sessionStorage|serviceWorker|XMLHttpRequest|window\.open|location\.href/);
  assert.match(styles, /\.activity-row\s*>\s*div\s*>\s*span/);
  assert.match(styles, /\.community-row\s*>\s*div\s*>\s*span/);
  assert.doesNotMatch(styles, /\.activity-row\s+span\s*\{/);
  assert.doesNotMatch(styles, /\.community-row\s+span\s*\{/);
  assert.match(styles, /\.filter-action-bar\s*\{/);

  const apiRouteIndex = worker.indexOf('url.pathname === "/api/v1"');
  const vinextIndex = worker.indexOf("return handler.fetch");
  assert.ok(apiRouteIndex >= 0 && apiRouteIndex < vinextIndex, "the Worker must route API requests before Vinext");

  assert.ok(packageJson.scripts.typecheck);
  assert.ok(packageJson.scripts["test:core"]);
  assert.ok(packageJson.scripts["test:api"]);
  assert.ok(packageJson.scripts["test:client"]);
  assert.ok(packageJson.scripts["test:render"]);
  assert.doesNotMatch(packageText, /react-loading-skeleton/);
  assert.doesNotMatch(layout, /next\/font|codex-preview|_sites-preview/);
  assert.match(design, /Never use Snoo/);
  assert.match(design, /not affiliated with or endorsed by Reddit/i);
  assert.match(design, /redditinc\.com\/policies\/trademark-use-policy/);
});
