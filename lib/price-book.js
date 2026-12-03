// Real, dated prices from public sources: Carrefour shelf pages, E.Leclerc digital catalogues and Open Prices (Open Food Facts).
// Nothing here estimates a price: every record carries its source, date and place. A refresh runs in steps (one source
// per step) because a background task of a plugin is stopped after 10 minutes; each step is saved before the next.
import { parseLeclercCatalogues } from "./grocery-catalogues.js";
import { keepBestOffers, normalizeOpenPrice, parseCarrefourCards, parseLeclercProduct, rankDeals } from "./price-parsing.js";

export const BOOK_KEY = "priceBook";
const WORK_KEY = "priceBookWork";
export const REGION_KEY = "region";
const OPEN_PRICES = "https://prices.openfoodfacts.org/api/v1";
const USER_AGENT = "NoyauCatalogue/1.0";
const MAX_AGE_MS = 12 * 3600_000;
const STEPS = ["carrefour", "leclerc", "openPrices"];
const CATALOGUE_HOST = "nos-catalogues-promos-v2.e.leclerc";
const CATALOGUE_API = "https://nos-catalogues-promos-v2-api.e.leclerc";
const OPEN_PRICE_TAGS = ["en:carrots", "en:potatoes", "en:onions", "en:tomatoes", "en:leeks", "en:zucchini", "en:eggplants", "en:bell-peppers", "en:broccoli", "en:cauliflowers", "en:cabbages", "en:white-cabbages", "en:spinachs", "en:fennel-bulbs", "en:mushrooms", "en:cucumbers", "en:lettuces", "en:green-beans", "en:lemons", "en:apples", "en:bananas", "en:avocados", "en:pumpkins", "en:squashes", "en:sweet-potatoes", "en:garlic", "en:fennels", "en:turnips", "en:beetroots", "en:ginger", "en:parsley"];
const CARREFOUR_SEEDS = ["/r/fruits-et-legumes/legumes", "/r/fruits-et-legumes/fruits", "/r/viandes-et-poissons/boucherie", "/r/viandes-et-poissons/volaille-et-rotisserie", "/r/viandes-et-poissons/poissonnerie", "/r/cremerie", "/r/epicerie-salee", "/r/pains-et-patisseries"];

const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
const defaults = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), pageLimit: 25, carrefourPages: 40, carrefourDelayMs: 3000 };

export function emptyBook() { return { updatedAt: null, products: [], deals: [], stores: [], leclercCatalogues: [] }; }
export async function readBook(ctx) { return (await ctx.sharedStorage.get(BOOK_KEY)) || emptyBook(); }
export async function bookRunning(ctx) { return Boolean(await ctx.sharedStorage.get(WORK_KEY)); }

// Stores are kept near the user: the "postcodes" setting ("75,92"), else the region imported from the former module; empty = whole country.
export async function postcodePrefixes(ctx) {
  const fromSetting = String(ctx.settings?.postcodes || "").split(",").map((value) => value.trim()).filter((value) => /^\d{1,5}$/.test(value));
  if (fromSetting.length) return fromSetting;
  const stored = (await ctx.sharedStorage.get(REGION_KEY)) || {};
  return (Array.isArray(stored.postcodePrefixes) ? stored.postcodePrefixes : []).map(String).filter((value) => /^\d{1,5}$/.test(value));
}

async function json(ctx, url) {
  const response = await ctx.fetch(url, { headers: { accept: "application/json", "user-agent": USER_AGENT } });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  return response.json();
}

export async function readOpenPrices(ctx, iso, options = {}) {
  const { now, sleep, pageLimit } = { ...defaults, ...options };
  const since = new Date(now() - 365 * 86400_000).toISOString().slice(0, 10);
  const raw = [];
  let requests = 0;
  for (const tag of OPEN_PRICE_TAGS) {
    const data = await json(ctx, `${OPEN_PRICES}/prices?category_tag=${encodeURIComponent(tag)}&currency=EUR&date__gte=${since}&size=100&order_by=-date`);
    raw.push(...(data.items || [])); requests++; await sleep(250);
  }
  const locations = [];
  const prefixes = await postcodePrefixes(ctx);
  for (const name of ["Carrefour", "Leclerc"]) {
    const data = await json(ctx, `${OPEN_PRICES}/locations?osm_name__like=${name}&size=100&order_by=-price_count`); requests++;
    const nearby = (data.items || []).filter((item) => item.osm_address_country_code === "FR" && (!prefixes.length || prefixes.some((prefix) => String(item.osm_address_postcode || "").startsWith(prefix))) && item.price_count >= 100);
    const hypers = nearby.filter((item) => !/market|city|express|contact|montagne/i.test(item.osm_name));
    locations.push(...(hypers.length >= 3 ? hypers : nearby).slice(0, 4));
    await sleep(250);
  }
  for (const location of locations) for (let page = 1; page <= pageLimit; page++) {
    const data = await json(ctx, `${OPEN_PRICES}/prices?location_id=${location.id}&currency=EUR&date__gte=${since}&size=100&page=${page}&order_by=-date`);
    requests++; raw.push(...(data.items || [])); await sleep(250);
    if (page >= (data.pages || 1)) break;
  }
  const offers = raw.map((item) => normalizeOpenPrice(item, iso)).filter(Boolean);
  return { offers: keepBestOffers(offers), locations: locations.map((item) => `${item.osm_name}, ${item.osm_address_city}`), requests, matched: offers.length, read: raw.length };
}

// Shelf pages read through ctx.web.read: Noyau checks the site's robots.txt at every hop and paces the reads.
export async function readCarrefour(ctx, iso, options = {}) {
  const { sleep, carrefourPages, carrefourDelayMs } = { ...defaults, ...options };
  const origin = "https://www.carrefour.fr";
  const queue = [...CARREFOUR_SEEDS];
  const seen = new Set(queue);
  const offers = [];
  let pages = 0, blocked = null;
  while (queue.length && pages < carrefourPages) {
    const pathname = queue.shift();
    let page;
    try { page = await ctx.web.read(origin + pathname); } catch (error) {
      if (error?.code === "robots-denied") continue;
      if (error?.code === "rate-limited") { blocked = 429; break; }
      throw error;
    }
    if (page.status === 403 || page.status === 429) { blocked = page.status; break; } // A refusal ends the read; nothing retries around it.
    if (page.status < 200 || page.status >= 300 || new URL(page.url).hostname !== "www.carrefour.fr") continue;
    pages++;
    offers.push(...parseCarrefourCards(page.text, iso));
    for (const match of page.text.matchAll(/href="(\/r\/[a-z0-9/-]+)"/g)) {
      const next = match[1];
      if (!seen.has(next) && CARREFOUR_SEEDS.some((seed) => next.startsWith(`${seed}/`)) && !/aperitif|plats-cuisines|soupes|sauces-chaudes|traiteur/.test(next)) { seen.add(next); queue.push(next); }
    }
    await sleep(carrefourDelayMs);
  }
  if (!pages && blocked) throw Object.assign(new Error(`HTTP ${blocked}`), { status: blocked });
  return { offers: keepBestOffers(offers), pages, blocked };
}

// The catalogue API answers only the catalogue page itself, so the page is opened by Noyau's isolated browser
// (ctx.web.capture) and its two API answers are kept: the operation and its products.
export async function browseLeclercCatalogue(ctx, code, { sleep = defaults.sleep } = {}) {
  const options = { responses: [`${CATALOGUE_API}/${code}/0100`, `${CATALOGUE_API}/document/*/products`] };
  let page;
  for (let attempt = 0; ; attempt++) {
    try { page = await ctx.web.capture(`https://${CATALOGUE_HOST}/catalog/${code}/0100`, options); break; } catch (error) {
      if (error?.code !== "capture-busy" || attempt >= 3) throw error;
      await sleep(15_000);
    }
  }
  let operation = null, products = [];
  for (const response of page.responses || []) {
    const pathname = new URL(response.url).pathname;
    try {
      if (pathname === `/${code}/0100`) operation = JSON.parse(response.body);
      else if (/^\/document\/[a-f0-9]+\/products$/.test(pathname)) { const list = JSON.parse(response.body); if (Array.isArray(list)) products = list; }
    } catch { /* unreadable answer: the catalogue is skipped */ }
  }
  return { code, status: page.status ?? null, operation, products };
}

export async function readLeclerc(ctx, iso, options = {}) {
  const today = iso.slice(0, 10);
  const response = await ctx.fetch("https://www.e.leclerc/prospectus?type=001", { headers: { accept: "text/html", "user-agent": USER_AGENT } });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  const listed = parseLeclercCatalogues(await response.text(), today, { keepVariants: true });
  const codes = listed.map((item) => new URL(item.sourceUrl).pathname.split("/")[2]).filter((code) => /^[A-Za-z0-9_-]{1,40}$/.test(code || "")).slice(0, 12);
  const pages = [];
  for (const code of codes) pages.push(await browseLeclercCatalogue(ctx, code, options).catch(() => ({ code, operation: null, products: [] })));
  const deals = new Map(), offers = [], read = [];
  for (const page of pages) {
    if (!page.operation || page.operation.is_food === false) continue;
    const end = String(page.operation.end_date || "").slice(0, 10);
    if (end && end < today) continue;
    const parsed = page.products.map((product) => parseLeclercProduct(product, page.operation, iso)).filter(Boolean);
    read.push({ code: page.code, title: clean(page.operation.catch_phrase), startsAt: String(page.operation.start_date || "").slice(0, 10), endsAt: end, products: parsed.length });
    for (const item of parsed) {
      const { offer, ...deal } = item;
      const key = `${deal.label}:${deal.priceCents}`;
      if (!deals.has(key)) deals.set(key, deal);
      if (offer) offers.push({ ...deal, ...offer, place: `Catalogue ${deal.catalogue}`, currencyConfirmed: true, validFrom: deal.startsAt, validUntil: deal.endsAt });
    }
  }
  if (!read.length) throw new Error(pages.length ? "Aucun catalogue alimentaire lu." : "Aucun catalogue alimentaire en cours.");
  return { deals: rankDeals([...deals.values()]), offers: keepBestOffers(offers), catalogues: read };
}

// Small product pictures of the catalogue, made by Noyau (ctx.media.thumbnail); known ones are kept.
export async function attachImages(ctx, deals, previous, { sleep = defaults.sleep } = {}) {
  const known = new Map(previous.filter((item) => item.imageData).map((item) => [item.id, item.imageData]));
  const result = [];
  let fetched = 0;
  for (const { imageUrl, ...deal } of deals) {
    let imageData = known.get(deal.id) || "";
    let host = "";
    try { host = imageUrl ? new URL(imageUrl).hostname : ""; } catch { host = ""; }
    if (!imageData && host === CATALOGUE_HOST && fetched < 60) {
      fetched++;
      imageData = await ctx.media.thumbnail(imageUrl, { size: 112, quality: 46 }).then((thumb) => thumb.dataUrl, () => "");
      await sleep(100);
    }
    result.push({ ...deal, imageData });
  }
  return result;
}

const SOURCES = {
  carrefour: { storeId: "carrefour", source: "rayons", read: readCarrefour, summary: (data) => ({ offers: data.offers.length, pages: data.pages, httpStatus: data.blocked }) },
  leclerc: { storeId: "leclerc", source: "catalogue", read: readLeclerc, summary: (data) => ({ offers: data.deals.length, catalogues: data.catalogues.length }) },
  openPrices: { storeId: "all", source: "open-prices", read: readOpenPrices, summary: (data) => ({ offers: data.offers.length, read: data.read, matched: data.matched, locations: data.locations }) },
};

// One step of a refresh: starts one when the book is stale, reads the next source, publishes the book after the last.
// Returns true while a refresh is under way.
export async function refreshStep(ctx, options = {}) {
  const { now } = { ...defaults, ...options };
  const book = await readBook(ctx);
  let work = await ctx.sharedStorage.get(WORK_KEY);
  // A refresh left half-done for a day starts over rather than mixing old and new sources.
  if (work && now() - Date.parse(work.startedAt) > 24 * 3600_000) work = null;
  if (!work) {
    if (book.updatedAt && now() - Date.parse(book.updatedAt) <= MAX_AGE_MS && !options.force) return false;
    work = { startedAt: new Date(now()).toISOString(), done: {}, stores: [] };
  }
  const step = STEPS.find((name) => !(name in work.done));
  if (step) {
    const source = SOURCES[step];
    const iso = new Date(now()).toISOString();
    try {
      const data = await source.read(ctx, iso, options);
      work.done[step] = data;
      work.stores.push({ storeId: source.storeId, source: source.source, ok: true, ...source.summary(data) });
    } catch (error) {
      work.done[step] = null;
      work.stores.push({ storeId: source.storeId, source: source.source, ok: false, httpStatus: error?.status || null, error: String(error?.message || error).slice(0, 160) });
    }
    if (STEPS.some((name) => !(name in work.done))) { await ctx.sharedStorage.set(WORK_KEY, work); return true; }
  }
  // A failed source keeps its last good data: stale-but-dated beats an empty comparison.
  const { carrefour, leclerc, openPrices } = work.done;
  const deals = await attachImages(ctx, (leclerc?.deals || book.deals || []).slice(0, 120), book.deals || [], options);
  const keep = (fresh, source) => fresh?.offers || (book.products || []).filter((item) => item.source === source);
  const products = [...keep(carrefour, "carrefour-page"), ...keep(leclerc, "catalogue"), ...keep(openPrices, "open-prices")].map(({ imageUrl, ...item }) => item);
  await ctx.sharedStorage.set(BOOK_KEY, { updatedAt: new Date(now()).toISOString(), deals, products, stores: work.stores, leclercCatalogues: leclerc?.catalogues || book.leclercCatalogues || [] });
  await ctx.sharedStorage.delete(WORK_KEY);
  return false;
}
