// Prices read from a store's own public page (product sheet, shelf, leaflet list), and the per-household scan of the
// pages the household follows. Pages go through ctx.web.read: Noyau honours robots.txt and paces the reads.
import { parseCarrefourRayon } from "./carrefour-prices.js";
import { parseLeclercCatalogues } from "./grocery-catalogues.js";
import { RETAILERS, dateParis } from "./groceries.js";
import { readState } from "./household.js";

const STORE_HOSTS = { carrefour: ["carrefour.fr"], leclerc: ["leclercdrive.fr", "e.leclerc"], picnic: ["picnic.app"] };
const SCAN_MAX_AGE_MS = 6 * 3600_000;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const scanKey = (ownerId) => `scan:${ownerId}`;

function storeUrl(value, storeId) {
  let target;
  try { target = new URL(String(value || "")); } catch { throw fail("URL officielle de l'enseigne requise."); }
  if (target.protocol !== "https:" || target.username || target.password || target.port && target.port !== "443" || !STORE_HOSTS[storeId]?.some((host) => target.hostname === host || target.hostname.endsWith(`.${host}`))) throw fail("URL officielle de l'enseigne requise.");
  return target;
}

export async function readProductPage(ctx, url, storeId, now = Date.now()) {
  storeUrl(url, storeId);
  let page;
  try { page = await ctx.web.read(String(url)); } catch (error) {
    if (error?.code === "robots-denied") throw fail("Consultation automatique interdite par le site.", 403);
    if (error?.code === "rate-limited") throw fail("Trop de pages lues d'un coup. Réessayez dans une minute.", 429);
    throw fail("Site de l'enseigne injoignable.", 502);
  }
  const target = storeUrl(page.url, storeId); // a redirect must stay on the store's site
  if (page.status < 200 || page.status >= 300) throw fail(`Accès refusé par le site (HTTP ${page.status ?? "?"}).`, page.status === 403 || page.status === 429 ? page.status : 502);
  const html = page.text || "";
  const observedAt = new Date(now).toISOString();
  const products = [];
  const visit = (value) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach(visit);
    if ([value["@type"]].flat().includes("Product")) {
      const offer = [value.offers].flat().find((item) => item && Number.isFinite(Number(item.price)) && (item.priceCurrency === "EUR" || !item.priceCurrency));
      if (offer) products.push({ label: String(value.name || "Produit").slice(0, 200), priceCents: Math.round(Number(offer.price) * 100), currencyConfirmed: offer.priceCurrency === "EUR", sourceUrl: target.href, observedAt, source: "Donnée structurée publique — magasin et conditionnement à confirmer" });
    }
    for (const child of Object.values(value)) if (typeof child === "object") visit(child);
  };
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) { try { visit(JSON.parse(match[1])); } catch { /* unrelated structured data */ } }
  if (storeId === "carrefour") products.push(...parseCarrefourRayon(html, target.href, observedAt));
  const catalogues = storeId === "leclerc" && target.pathname === "/prospectus" ? parseLeclercCatalogues(html, dateParis(new Date(now))) : [];
  if (!products.length && !catalogues.length) throw fail("Aucun prix lisible sur cette page.", 422);
  return { products: products.slice(0, 50), catalogues, fetchedAt: observedAt };
}

export const emptyScan = () => ({ running: false, startedAt: null, completedAt: null, sources: [], products: [], catalogues: [] });
export async function readScan(ctx, ownerId) { return (await ctx.sharedStorage.get(scanKey(ownerId))) || emptyScan(); }
export const scanIsStale = (scan, now = Date.now()) => !scan.completedAt || now - Date.parse(scan.completedAt) > SCAN_MAX_AGE_MS;

// Leaflets of the household's stores and the product pages it follows; a store that refuses (403/429) is left alone.
export async function scanHousehold(ctx, ownerId, now = () => Date.now()) {
  const state = await readState(ctx, ownerId);
  const stores = new Set(state.stores.filter((item) => item.enabled).map((item) => item.id));
  // Picnic publishes no price page: its prices exist only behind the app login.
  const sources = RETAILERS.filter((item) => stores.has(item.id) && item.id !== "picnic").map((item) => ({ storeId: item.id, url: item.leaflet, kind: "catalogue" }));
  for (const offer of state.offers.filter((item) => stores.has(item.storeId))) if (sources.length < 23 && !sources.some((item) => item.storeId === offer.storeId && item.url === offer.sourceUrl)) sources.push({ storeId: offer.storeId, url: offer.sourceUrl, kind: "produit" });
  const result = { running: true, startedAt: now(), completedAt: null, sources: [], products: [], catalogues: [] };
  await ctx.sharedStorage.set(scanKey(ownerId), result);
  const refused = new Set();
  for (const source of sources) {
    if (refused.has(source.storeId)) continue;
    try {
      const data = await readProductPage(ctx, source.url, source.storeId, now());
      const products = data.products.filter((item) => item.currencyConfirmed && item.priceCents >= 0 && item.priceCents <= 1000000);
      for (const item of products) if (result.products.length < 250 && !result.products.some((existing) => existing.storeId === source.storeId && existing.sourceUrl === item.sourceUrl && existing.label === item.label)) result.products.push({ ...item, storeId: source.storeId });
      for (const item of data.catalogues || []) result.catalogues.push({ ...item, storeId: source.storeId });
      result.sources.push({ storeId: source.storeId, url: source.url, kind: source.kind, status: products.length ? `${products.length} prix lus` : data.catalogues?.length ? `${data.catalogues.length} catalogues lus` : "aucun prix en euros" });
    } catch (error) {
      if (error.status === 429 || error.status === 403) refused.add(source.storeId);
      result.sources.push({ storeId: source.storeId, url: source.url, kind: source.kind, httpStatus: error.status || null, status: String(error.message || "Source inaccessible").slice(0, 180) });
    }
  }
  const done = { ...result, running: false, completedAt: new Date(now()).toISOString() };
  await ctx.sharedStorage.set(scanKey(ownerId), done);
  return done;
}
