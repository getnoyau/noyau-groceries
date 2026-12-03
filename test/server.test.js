import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { testPlugin } from "@noyau/plugin-sdk";
import { validateManifest } from "@noyau/plugin-sdk/manifest";
import plugin from "../server.js";
import { initialGroceries } from "../lib/groceries.js";
import { extractRecipe, importRecipe, publicTarget } from "../lib/recipe-import.js";
import { refreshStep, readBook } from "../lib/price-book.js";
import { enqueue, runImports } from "../lib/import-jobs.js";
import { mergeHouseholds } from "../lib/household.js";

const manifest = JSON.parse(fs.readFileSync(new URL("../noyau-plugin.json", import.meta.url), "utf8"));
const permissions = manifest.permissions;
const extra = (id, ingredientId = "milk", quantity = 1000) => ({ id, type: "extra", payload: { ingredientId, quantity } });
const setup = (options = {}) => testPlugin(plugin, { permissions, ...options });
const RECIPE_HTML = `<script type="application/ld+json">{"@graph":[{"@type":"Recipe","name":"Plat maison","recipeIngredient":["200 g de riz","3 tomates"],"totalTime":"PT1H5M","recipeYield":"3 portions","recipeInstructions":[{"@type":"HowToStep","text":"Cuire le riz"},{"@type":"HowToSection","itemListElement":[{"text":"Ajouter les tomates"}]}]}]}</script>`;

test("manifest is valid for a catalogue plugin", () => {
  const result = validateManifest(manifest, { official: true });
  assert.deepEqual(result.errors, []);
});

test("sync is atomic, idempotent on retries and isolated per account", async () => {
  const plugin = setup();
  const batch = { baseRevision: 0, operations: [extra("operation-one")] };
  const first = await plugin.route("POST", "/sync", { body: batch, as: "owner" });
  assert.equal(first.status, 200);
  assert.equal(first.body.state.revision, 1);
  assert.equal((await plugin.route("POST", "/sync", { body: batch, as: "owner" })).body.state.revision, 1);
  assert.equal((await plugin.route("GET", "/", { as: "other" })).body.state.extras.length, 0);
  const invalid = await plugin.route("POST", "/sync", { body: { baseRevision: 1, operations: [extra("operation-two", "milk", 2000), { id: "bad-operation", type: "invalid" }] }, as: "owner" });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.operationId, "bad-operation");
  assert.equal((await plugin.route("GET", "/", { as: "owner" })).body.state.extras[0].quantity, 1000);
  assert.deepEqual((await plugin.route("GET", "/", { as: "owner", query: { revision: "1" } })).body, { unchanged: true, revision: 1 });
  assert.equal((await plugin.route("POST", "/sync", { body: { baseRevision: "x", operations: [] }, as: "owner" })).status, 400);
});

test("a stale revision never overwrites another device silently", async () => {
  const plugin = setup();
  await plugin.route("POST", "/sync", { body: { baseRevision: 0, operations: [extra("first-device-op")] } });
  const conflict = await plugin.route("POST", "/sync", { body: { baseRevision: 0, operations: [extra("other-device-op", "milk", 2000)] } });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.state.extras[0].quantity, 1000);
});

test("the paired phone app reads and syncs its own account's list, not another one", async () => {
  const plugin = setup();
  const synced = await plugin.route("POST", "/sync", { body: { baseRevision: 0, operations: [extra("mobile-op-one")] }, as: "owner", device: true });
  assert.equal(synced.status, 200);
  assert.equal((await plugin.route("GET", "/", { as: "owner", device: true })).body.state.extras.length, 1);
  assert.equal((await plugin.route("GET", "/", { as: "victim" })).body.state.extras.length, 0);
  assert.deepEqual(manifest.contributes.devices.routes, ["GET /", "POST /sync"]);
});

test("sharing joins a member's list to the owner's, keeps outsiders apart and lets a leaver keep a copy", async () => {
  const plugin = setup();
  await plugin.route("POST", "/sync", { body: { baseRevision: 0, operations: [extra("owner-123", "milk")] }, as: "owner" });
  await plugin.route("POST", "/sync", { body: { baseRevision: 0, operations: [extra("member-123", "rice", 300)] }, as: "member" });
  const shared = await plugin.route("POST", "/share", { body: { sharing: { mode: "users", users: [{ id: "member", access: "write" }] } }, as: "owner" });
  assert.deepEqual(shared.body, { ownerId: "owner", owner: true, members: ["member"] });
  const member = (await plugin.route("GET", "/", { as: "member" })).body.state;
  assert.deepEqual(member, (await plugin.route("GET", "/", { as: "owner" })).body.state);
  assert.deepEqual(member.extras.map((item) => item.ingredientId).sort(), ["milk", "rice"]);
  await plugin.route("POST", "/sync", { body: { baseRevision: member.revision, operations: [extra("member-456", "tomato", 200)] }, as: "member" });
  assert.equal((await plugin.route("GET", "/", { as: "owner" })).body.state.extras.length, 3);
  assert.equal((await plugin.route("GET", "/", { as: "outsider" })).body.state.extras.length, 0);
  assert.deepEqual((await plugin.route("GET", "/household", { as: "member" })).body, { ownerId: "owner", owner: false, members: ["member"] });
  assert.equal((await plugin.route("POST", "/share", { body: { sharing: { mode: "users", users: [] } }, as: "member" })).status, 403);
  // The member's paired phone writes into the shared list.
  const revision = (await plugin.route("GET", "/", { as: "member", device: true })).body.state.revision;
  await plugin.route("POST", "/sync", { body: { baseRevision: revision, operations: [extra("phone-1234", "oil", 100)] }, as: "member", device: true });
  assert.ok((await plugin.route("GET", "/", { as: "owner" })).body.state.extras.some((item) => item.ingredientId === "oil"));
  // Leaving: the member keeps a copy, later edits stay apart.
  await plugin.route("POST", "/share", { body: { sharing: { mode: "private", users: [] } }, as: "owner" });
  const left = (await plugin.route("GET", "/", { as: "member" })).body.state;
  assert.equal(left.extras.length, 4);
  await plugin.route("POST", "/sync", { body: { baseRevision: left.revision, operations: [extra("member-789", "lemon", 1)] }, as: "member" });
  assert.equal((await plugin.route("GET", "/", { as: "owner" })).body.state.extras.length, 4);
  // Former single-account form.
  assert.deepEqual((await plugin.route("POST", "/share", { body: { profileId: "member" }, as: "owner" })).body.members, ["member"]);
  assert.equal((await plugin.route("POST", "/share", { body: { profileId: "owner" }, as: "third" })).status, 409);
  assert.equal((await plugin.route("POST", "/share", { body: { sharing: { mode: "everyone" } }, as: "owner" })).status, 400);
});

test("sharing keeps both menus when their dates collide", () => {
  const a = initialGroceries(), b = initialGroceries();
  a.plan = [{ id: "2026-10-27-dinner", date: "2026-10-27", meal: "dinner", recipeId: "recipe-01", portions: 2, status: "accepted" }];
  b.plan = [{ id: "2026-10-27-dinner", date: "2026-10-27", meal: "dinner", recipeId: "recipe-02", portions: 2, status: "accepted" }];
  const plan = mergeHouseholds(a, b).plan;
  assert.equal(plan.length, 2);
  assert.equal(new Set(plan.map((slot) => slot.id)).size, 2);
});

test("offline edits are folded into the list one by one, replayed on the current state", async () => {
  const plugin = setup();
  assert.deepEqual((await plugin.pull("groceries")).map((record) => [record.id, record.rev]), [["state", 0]]);
  // Another device moved the list on meanwhile: the offline edit still lands.
  await plugin.route("POST", "/sync", { body: { baseRevision: 0, operations: [extra("online-op-1", "rice", 300)] } });
  const [result] = await plugin.push("groceries", [{ id: "q1", type: "put", recordId: "offline-op-1", data: { type: "extra", payload: { ingredientId: "milk", quantity: 1000 }, at: Date.now() }, baseRev: null }]);
  assert.equal(result.status, "ok");
  assert.equal(result.record.id, "state");
  assert.equal(result.record.rev, 2);
  assert.deepEqual(result.record.state.extras.map((item) => item.ingredientId).sort(), ["milk", "rice"]);
  // Sent twice after a lost answer: applied once.
  const [again] = await plugin.push("groceries", [{ id: "q2", type: "put", recordId: "offline-op-1", data: { type: "extra", payload: { ingredientId: "milk", quantity: 1000 } } }]);
  assert.equal(again.record.rev, 2);
  const [invalid] = await plugin.push("groceries", [{ id: "q3", type: "put", recordId: "offline-op-2", data: { type: "nope", payload: {} } }]);
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.record.rev, 2);
  const [dropped] = await plugin.push("groceries", [{ id: "q4", type: "delete", recordId: "offline-op-3" }]);
  assert.equal(dropped.status, "ok");
});

test("checkout prepares a draft transfer and never claims an order", async () => {
  const plugin = setup();
  const empty = await plugin.route("POST", "/checkout");
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /Panier incomplet/);
});

test("product pages: store sites only, a redirect must stay on the store, structured prices in euros", async () => {
  let reads = 0;
  const pages = {
    "https://www.carrefour.fr/x": { status: 200, url: "https://www.carrefour.fr/x", text: '<script type="application/ld+json">{"@type":"Product","name":"Riz","offers":{"price":"2.30","priceCurrency":"EUR"}}</script>' },
    "https://www.carrefour.fr/away": { status: 200, url: "https://evil.example/", text: "" },
  };
  const plugin = setup({ web: async (url) => { reads++; return pages[url]; } });
  assert.equal((await plugin.route("POST", "/product-page", { body: { url: "https://attacker.invalid/x", storeId: "carrefour" } })).status, 400);
  assert.equal(reads, 0);
  assert.match((await plugin.route("POST", "/product-page", { body: { url: "https://www.carrefour.fr/away", storeId: "carrefour" } })).body.error, /officielle/);
  const found = await plugin.route("POST", "/product-page", { body: { url: "https://www.carrefour.fr/x", storeId: "carrefour" } });
  assert.equal(found.body.products[0].priceCents, 230);
  assert.equal(found.body.products[0].currencyConfirmed, true);
  const denied = setup({ web: async () => { throw Object.assign(new Error("robots"), { code: "robots-denied" }); } });
  assert.match((await denied.route("POST", "/product-page", { body: { url: "https://www.carrefour.fr/x", storeId: "carrefour" } })).body.error, /interdite/);
});

test("catalogue scan reads the household's leaflets in the background and stops at a refusal", async () => {
  let carrefour = 0;
  const plugin = setup({
    web: async (url) => {
      if (url.includes("carrefour")) { if (url.endsWith("/catalogue")) carrefour++; return { status: 429, url, text: "" }; }
      return { status: 200, url, text: '<script type="application/ld+json">{"@type":"Product","name":"Produit","offers":{"price":"1.00","priceCurrency":"EUR"}}</script>' };
    },
    fetch: async () => new Response("", { status: 503 }),
    capture: async () => { throw new Error("offline"); },
  });
  const result = (await plugin.route("GET", "/catalogues", { as: "owner" })).body;
  assert.equal(result.running, false);
  assert.equal(carrefour, 1);
  assert.equal(result.sources.find((source) => source.storeId === "carrefour").httpStatus, 429);
  assert.ok(result.products.some((item) => item.storeId === "leclerc" && item.priceCents === 100));
  assert.ok(Array.isArray(result.deals));
  // Fresh scan: served from storage without new reads.
  const before = carrefour;
  await plugin.route("GET", "/catalogues", { as: "owner" });
  assert.equal(carrefour, before);
});

test("recipe pages: structured recipe, robots refusal, video through Noyau's reader and model", async () => {
  const thumbnails = [];
  const ctx = (overrides = {}) => ({
    web: { read: async (url) => ({ status: 200, url, text: `<meta property="og:image" content="https://example.com/photo.jpg">${RECIPE_HTML}` }) },
    ai: { complete: async () => ({ json: { ingredients: [{ ingredientId: "rice", quantity: 200 }, { ingredientId: "invalid", quantity: 1 }, { ingredientId: "oil", quantity: -4 }], title: "Plat", rawIngredients: ["200 g de riz"], steps: ["Cuire"] } }) },
    media: { thumbnail: async (url, options) => { thumbnails.push([url, options.size]); return { dataUrl: "data:image/webp;base64,AA==" }; }, video: async () => null },
    fetch: async () => new Response("", { status: 404 }),
    ...overrides,
  });
  const data = await importRecipe(ctx(), "https://example.com/recipe");
  assert.equal(data.title, "Plat maison");
  assert.equal(data.minutes, 65);
  assert.deepEqual(data.ingredients, [{ ingredientId: "rice", quantity: 200 }]);
  assert.equal(data.imageData, "data:image/webp;base64,AA==");
  assert.deepEqual(thumbnails, [["https://example.com/photo.jpg", 512]]);
  await assert.rejects(importRecipe(ctx({ web: { read: async () => { throw Object.assign(new Error("no"), { code: "robots-denied" }); } } }), "https://example.com/x"), /interdit/);
  await assert.rejects(importRecipe(ctx(), "https://127.0.0.1:4242/"), /requis|privée/);
  assert.throws(() => publicTarget("http://example.com/"), /https/);
  let source = "";
  const video = await importRecipe(ctx({
    media: { video: async () => ({ title: "Poulet", description: "Poulet et riz", transcript: "Faire cuire le poulet puis le riz", thumbnail: "" }), thumbnail: async () => ({ dataUrl: "" }) },
    ai: { complete: async ({ prompt }) => { source = prompt; return { json: { title: "Poulet et riz", rawIngredients: ["200 g riz"], ingredients: [{ ingredientId: "rice", quantity: 200 }], steps: ["Cuire le riz"] } }; } },
  }), "https://www.youtube.com/watch?v=123");
  assert.match(source, /Faire cuire/);
  assert.equal(video.title, "Poulet et riz");
  assert.equal(video.sourceUrl, "https://www.youtube.com/watch?v=123");
  assert.equal(extractRecipe(RECIPE_HTML, "https://x.example/").servings, 3);
});

test("import jobs: queued, worked through in the background, retried and removed", async () => {
  let fail = true;
  const plugin = setup({
    web: async (url) => { if (fail) return { status: 503, url, text: "" }; return { status: 200, url, text: RECIPE_HTML }; },
    ai: async () => ({ found: false }),
    thumbnail: async () => ({ dataUrl: "" }),
  });
  const queued = await plugin.route("POST", "/import-jobs", { body: { url: "https://example.com/recipe" } });
  assert.equal(queued.status, 202);
  const id = queued.body.job.id;
  const failed = (await plugin.route("GET", "/import-jobs")).body.jobs[0];
  assert.equal(failed.status, "error");
  assert.match(failed.error, /inaccessible/);
  assert.equal((await plugin.route("GET", "/import-jobs", { as: "other" })).body.jobs.length, 0);
  fail = false;
  assert.deepEqual((await plugin.route("POST", `/import-jobs/${id}/retry`)).body, { ok: true });
  const ready = (await plugin.route("GET", `/import-jobs/${id}`)).body.job;
  assert.equal(ready.status, "ready");
  assert.equal(ready.result.title, "Plat maison");
  assert.equal((await plugin.route("GET", "/import-jobs")).body.jobs[0].title, "Plat maison");
  assert.equal((await plugin.route("POST", `/import-jobs/${id}/retry`)).status, 400);
  assert.equal((await plugin.route("DELETE", `/import-jobs/${id}`)).status, 204);
  assert.equal((await plugin.route("GET", `/import-jobs/${id}`)).status, 404);
  assert.equal((await plugin.route("POST", "/import-jobs", { body: { url: "http://example.com/" } })).status, 400);
});

test("import jobs: at most 20 per account; a job left loading by a stopped task runs again", async () => {
  const store = new Map();
  const ctx = { sharedStorage: { get: async (k) => store.get(k) ?? null, set: async (k, v) => { store.set(k, structuredClone(v)); }, delete: async (k) => { store.delete(k); }, list: async () => [...store.keys()] } };
  store.set("jobs:p", { jobs: Array.from({ length: 20 }, (_, index) => ({ id: `j${index}`, url: "https://example.com/", status: "ready", createdAt: "2026-01-01T00:00:00Z", error: null, result: null })) });
  await assert.rejects(enqueue(ctx, "p", "https://example.com/r"), /Maximum 20/);
  store.set("jobs:p", { jobs: [{ id: "stuck", url: "https://example.com/r", status: "loading", startedAt: "2026-01-01T00:00:00Z", createdAt: "2026-01-01T00:00:00Z", error: null, result: null }] });
  let now = Date.parse("2026-01-01T00:10:00Z");
  const done = await runImports(ctx, { now: () => now++, importer: async () => ({ title: "Repris" }) });
  assert.equal(done, 1);
  assert.equal(store.get("jobs:p").jobs[0].status, "ready");
});

test("price book refreshes one source per step and keeps a failed source's last good data", async () => {
  const store = new Map();
  const ctx = {
    settings: { postcodes: "75" },
    sharedStorage: { get: async (k) => store.get(k) ?? null, set: async (k, v) => { store.set(k, structuredClone(v)); }, delete: async (k) => { store.delete(k); }, list: async () => [...store.keys()] },
    web: { read: async () => { throw Object.assign(new Error("robots"), { code: "robots-denied" }); } },
    fetch: async () => new Response("", { status: 503 }),
    media: { thumbnail: async () => ({ dataUrl: "" }) },
  };
  ctx.web.capture = async () => { throw new Error("offline"); };
  const old = { source: "open-prices", label: "Carottes", priceCents: 199 };
  store.set("priceBook", { updatedAt: "2026-01-01T00:00:00Z", products: [old], deals: [], stores: [], leclercCatalogues: [] });
  const options = { now: () => Date.parse("2026-02-01T00:00:00Z"), sleep: async () => {} };
  assert.equal(await refreshStep(ctx, options), true);
  assert.ok(store.has("priceBookWork"));
  assert.equal(await refreshStep(ctx, options), true);
  assert.equal(await refreshStep(ctx, options), false);
  const book = await readBook(ctx);
  assert.equal(book.updatedAt, "2026-02-01T00:00:00.000Z");
  assert.deepEqual(book.products, [old]);
  assert.deepEqual(book.stores.map((item) => [item.storeId, item.ok]), [["carrefour", true], ["leclerc", false], ["all", false]]);
  assert.equal(store.has("priceBookWork"), false);
  assert.equal(await refreshStep(ctx, options), false); // fresh: nothing to do
});

test("Leclerc catalogues: the page is opened by Noyau's browser and only its two API answers are read", async () => {
  const { readLeclerc } = await import("../lib/price-book.js");
  const prospectus = `<button data-operation-code="A" href="https://nos-catalogues-promos-v2.e.leclerc/catalog/00X000A/0000" aria-label="Afficher le catalogue Pouvoir d'achat Du 27 oct. au 07 nov. 2026"></button>`;
  const captured = [];
  let busy = 1;
  const ctx = {
    fetch: async (url) => { assert.equal(url, "https://www.e.leclerc/prospectus?type=001"); return new Response(prospectus); },
    web: {
      capture: async (url, options) => {
        if (busy-- > 0) throw Object.assign(new Error("busy"), { code: "capture-busy" });
        captured.push([url, options.responses]);
        return { url, status: 200, responses: [
          { url: "https://nos-catalogues-promos-v2-api.e.leclerc/00X000A/0100", status: 200, body: JSON.stringify({ code: "00X000A", is_food: true, catch_phrase: "Pouvoir d'achat", start_date: "2026-10-27", end_date: "2026-11-07" }) },
          { url: "https://nos-catalogues-promos-v2-api.e.leclerc/document/abc123/products", status: 200, body: JSON.stringify([{ uid: "1", name: "Carottes", description: "Le sachet de 1 kg", price: "0.99", section: "Fruits et légumes" }]) },
        ] };
      },
    },
  };
  const result = await readLeclerc(ctx, "2026-11-01T10:00:00.000Z", { sleep: async () => {} });
  assert.deepEqual(captured, [["https://nos-catalogues-promos-v2.e.leclerc/catalog/00X000A/0100", ["https://nos-catalogues-promos-v2-api.e.leclerc/00X000A/0100", "https://nos-catalogues-promos-v2-api.e.leclerc/document/*/products"]]]);
  assert.equal(result.catalogues[0].products, 1);
  assert.equal(result.deals[0].priceCents, 99);
});
