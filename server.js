// Courses: weekly menus, the household's shopping list (shared between accounts and with the paired phone app),
// imported recipes and dated store prices. Long work (price reading, recipe imports) runs in background tasks.
import { definePlugin } from "@noyau/plugin-sdk";
import { RETAILERS, compareBaskets, shoppingText } from "./lib/groceries.js";
import { applyOne, household, ownerOf, owners, readState, setMembers, sync } from "./lib/household.js";
import { enqueue, getJob, listJobs, removeJob, retryJob, runImports } from "./lib/import-jobs.js";
import { bookRunning, readBook, refreshStep } from "./lib/price-book.js";
import { readProductPage, readScan, scanHousehold, scanIsStale } from "./lib/product-page.js";

const STATE_ID = "state";
const SCAN_STUCK_MS = 15 * 60_000;
const TASK_BUDGET_MS = 8 * 60_000; // a background task is stopped after 10 minutes
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const reply = (status, body) => ({ status, body });
const errorReply = (error) => { if (!error?.status || error.status >= 500 && error.status !== 502) throw error; return reply(error.status, { error: error.message }); };
const account = (ctx) => { if (!ctx.profile?.id) throw fail("Compte inconnu.", 401); return ctx.profile.id; };
const kick = (ctx, task) => ctx.schedules.run(task).catch(() => null);

async function readList({ query }, ctx) {
  const state = await readState(ctx, account(ctx));
  return query?.revision !== undefined && Number(query.revision) === state.revision ? { unchanged: true, revision: state.revision } : { state };
}
async function syncList({ body }, ctx) {
  try {
    const result = await sync(ctx, account(ctx), body || {});
    return reply(result.conflict ? 409 : result.invalid ? 422 : 200, result);
  } catch (error) { return errorReply(error); }
}

// Store scan of the household plus the shared price book; a stale one is refreshed in the background.
async function catalogues(_request, ctx) {
  const ownerId = await ownerOf(ctx, account(ctx));
  const [scan, book, refreshing] = await Promise.all([readScan(ctx, ownerId), readBook(ctx), bookRunning(ctx)]);
  const now = Date.now();
  const stuck = scan.running && now - Number(scan.startedAt || 0) > SCAN_STUCK_MS;
  const bookStale = !book.updatedAt || now - Date.parse(book.updatedAt) > 12 * 3600_000;
  const wanted = (!scan.running || stuck) && scanIsStale(scan, now);
  // A household that never saved anything has no key yet: the scan key tells the task to read its stores too.
  if (wanted && !scan.startedAt) await ctx.sharedStorage.set(`scan:${ownerId}`, scan);
  if (wanted || bookStale && !refreshing) await kick(ctx, "prices");
  const fresh = await readScan(ctx, ownerId);
  const running = fresh.running && now - Number(fresh.startedAt || 0) <= SCAN_STUCK_MS || await bookRunning(ctx);
  return { ...fresh, running, products: [...fresh.products, ...book.products], deals: book.deals, bookStores: book.stores, bookUpdatedAt: book.updatedAt };
}

async function checkout(_request, ctx) {
  const state = await readState(ctx, account(ctx));
  const comparison = compareBaskets(state, new Date().toISOString());
  if (!comparison.best) return reply(400, { error: "Panier incomplet, minimum non atteint ou conditions magasin non confirmées." });
  return { ...comparison.best, carts: comparison.best.carts.map((cart) => ({ ...cart, retailer: RETAILERS.find((item) => item.id === cart.id) })), text: shoppingText(state, comparison), status: "draft", orderCreated: false, message: "Transfert assisté : aucun accès partenaire aux paniers des enseignes, aucune commande ni paiement effectués." };
}

// Noyau's share dialog ({ sharing }) or the former one-account form ({ profileId }).
async function share({ body }, ctx) {
  const me = account(ctx);
  try {
    const current = await household(ctx, me);
    if (!current.owner) throw fail("Seul le propriétaire du foyer peut le partager.", 403);
    let wanted;
    if (body?.sharing && typeof body.sharing === "object") {
      if (body.sharing.mode === "everyone") throw fail("Choisissez les comptes du foyer un par un.");
      wanted = body.sharing.mode === "users" && Array.isArray(body.sharing.users) ? body.sharing.users.map((entry) => entry?.id) : [];
    } else if (typeof body?.profileId === "string") wanted = [...current.members, body.profileId];
    else throw fail("Comptes du foyer invalides.");
    await setMembers(ctx, me, wanted);
    const result = await household(ctx, me);
    return body?.sharing ? result : { ...result, memberId: body.profileId };
  } catch (error) { return errorReply(error); }
}

const jobRoute = (work) => async (request, ctx) => { try { return await work(request, ctx, account(ctx)); } catch (error) { return errorReply(error); } };

export default definePlugin({
  routes: {
    "GET /": readList,
    "POST /sync": syncList,
    "GET /household": (_request, ctx) => household(ctx, account(ctx)),
    "POST /share": share,
    "GET /catalogues": catalogues,
    "POST /checkout": checkout,
    "GET /import-jobs": jobRoute(async (_request, ctx, me) => ({ jobs: await listJobs(ctx, me) })),
    "POST /import-jobs": jobRoute(async ({ body }, ctx, me) => { const job = await enqueue(ctx, me, body?.url); await kick(ctx, "imports"); return reply(202, { job }); }),
    "GET /import-jobs/:id": jobRoute(async ({ params }, ctx, me) => { const job = await getJob(ctx, me, params.id); return job ? { job } : reply(404, { error: "Import introuvable." }); }),
    "DELETE /import-jobs/:id": jobRoute(async ({ params }, ctx, me) => await removeJob(ctx, me, params.id) ? reply(204, null) : reply(404, { error: "Import introuvable." })),
    "POST /import-jobs/:id/retry": jobRoute(async ({ params }, ctx, me) => { if (!await retryJob(ctx, me, params.id)) return reply(400, { error: "Import non réessayable." }); await kick(ctx, "imports"); return { ok: true }; }),
    // An import takes longer than a page request may last: it joins the queue and the page follows the job.
    "POST /recipe-import": jobRoute(async ({ body }, ctx, me) => { const job = await enqueue(ctx, me, body?.url); await kick(ctx, "imports"); return reply(202, { job }); }),
    "POST /product-page": jobRoute(async ({ body }, ctx) => readProductPage(ctx, body?.url, body?.storeId)),
  },
  schedules: {
    // Price book first (one source per step, saved between steps), then the stale store scans of the households.
    async prices(ctx) {
      const started = Date.now();
      while (Date.now() - started < TASK_BUDGET_MS && await refreshStep(ctx)) { /* next source */ }
      let scanned = 0;
      const keys = await ctx.sharedStorage.list();
      const requested = keys.filter((key) => key.startsWith("scan:")).map((key) => key.slice(5));
      for (const ownerId of new Set([...requested, ...await owners(ctx)])) {
        if (scanned >= 20 || Date.now() - started > TASK_BUDGET_MS) break;
        const scan = await readScan(ctx, ownerId);
        if (scan.running && Date.now() - Number(scan.startedAt || 0) <= SCAN_STUCK_MS || !scanIsStale(scan)) continue;
        await scanHousehold(ctx, ownerId);
        scanned++;
      }
    },
    imports: (ctx) => runImports(ctx, { budgetMs: TASK_BUDGET_MS }),
  },
  offline: {
    // Record "state" is the household list; every other record is one edit made offline, folded in on push.
    groceries: {
      async pull(_query, ctx) {
        const state = await readState(ctx, account(ctx));
        return [{ id: STATE_ID, rev: state.revision, state }];
      },
      async push(op, ctx) {
        const me = account(ctx);
        const record = (state) => ({ id: STATE_ID, rev: state.revision, state });
        if (op.recordId === STATE_ID || op.type === "delete") return { status: "ok", record: record(await readState(ctx, me)) };
        const { type, payload } = op.data || {};
        try { return { status: "ok", record: record(await applyOne(ctx, me, { id: op.recordId, type, payload })) }; } catch (error) {
          return { status: "invalid", error: String(error?.message || "Action invalide.").slice(0, 250), record: record(await readState(ctx, me)) };
        }
      },
    },
  },
});
