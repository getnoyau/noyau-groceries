// One grocery household per owner account, in the plugin's shared storage: members read and write the owner's list.
// Same sync semantics as the former built-in module, so the paired phone app keeps working unchanged.
import { applyGroceryOperation, initialGroceries } from "./groceries.js";

export const MEMBERS_KEY = "members";
const householdKey = (ownerId) => `household:${ownerId}`;
const OPERATION_ID = /^[a-zA-Z0-9_-]{8,100}$/;
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SEEN_MAX = 5000;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// Writes of one household run one after the other inside this plugin process.
const queues = new Map();
function serialize(key, work) {
  const previous = queues.get(key) || Promise.resolve();
  const run = previous.catch(() => {}).then(work);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

export async function members(ctx) { return (await ctx.sharedStorage.get(MEMBERS_KEY)) || {}; }
export async function ownerOf(ctx, profileId) { return (await members(ctx))[profileId] || profileId; }

async function load(ctx, ownerId) {
  const saved = await ctx.sharedStorage.get(householdKey(ownerId));
  return saved?.state ? saved : { state: initialGroceries(), seen: [] };
}

export async function readState(ctx, profileId) {
  return (await load(ctx, await ownerOf(ctx, profileId))).state;
}

// Batch from the phone app or an older page: refused as a whole when based on a stale revision.
export async function sync(ctx, profileId, { baseRevision, operations } = {}) {
  if (!Array.isArray(operations) || operations.length > 200 || !Number.isSafeInteger(baseRevision)) throw fail("Lot de synchronisation invalide (200 actions maximum).");
  if (operations.some((operation) => !operation || typeof operation.id !== "string" || !OPERATION_ID.test(operation.id))) throw fail("Identifiant d'action invalide.");
  const ownerId = await ownerOf(ctx, profileId);
  return serialize(ownerId, async () => {
    // Joined or left a household while waiting: replay against the right one.
    if (await ownerOf(ctx, profileId) !== ownerId) return sync(ctx, profileId, { baseRevision, operations });
    const saved = await load(ctx, ownerId);
    const ids = new Set(saved.seen);
    const unseen = operations.filter((operation) => !ids.has(operation.id));
    if (unseen.length && saved.state.revision !== baseRevision) return { conflict: true, state: saved.state };
    let state = structuredClone(saved.state);
    for (const operation of unseen) {
      if (ids.has(operation.id)) continue;
      try { state = applyGroceryOperation(state, operation); } catch (error) {
        return { invalid: true, operationId: operation.id, error: String(error?.message || "Action invalide.").slice(0, 250), state: saved.state };
      }
      state.revision++;
      ids.add(operation.id);
    }
    if (unseen.length) {
      state.updatedAt = new Date().toISOString();
      await ctx.sharedStorage.set(householdKey(ownerId), { ...saved, state, seen: [...ids].slice(-SEEN_MAX) });
    }
    return { state, accepted: operations.map((operation) => operation.id) };
  });
}

// One edit made offline, replayed on the current list (not on the revision it was made on): edits are small
// and commutative enough (toggle, add, plan a meal) that replaying beats refusing a whole afternoon of work.
export async function applyOne(ctx, profileId, operation) {
  if (!operation || typeof operation.id !== "string" || !OPERATION_ID.test(operation.id)) throw fail("Identifiant d'action invalide.");
  const ownerId = await ownerOf(ctx, profileId);
  return serialize(ownerId, async () => {
    if (await ownerOf(ctx, profileId) !== ownerId) return applyOne(ctx, profileId, operation);
    const saved = await load(ctx, ownerId);
    if (saved.seen.includes(operation.id)) return saved.state;
    const state = applyGroceryOperation(structuredClone(saved.state), operation);
    state.revision++;
    state.updatedAt = new Date().toISOString();
    await ctx.sharedStorage.set(householdKey(ownerId), { ...saved, state, seen: [...saved.seen, operation.id].slice(-SEEN_MAX) });
    return state;
  });
}

const union = (first = [], second = [], key) => [...first, ...second.filter((item) => !first.some((existing) => existing[key] === item[key]))];

// The member's own list joins the owner's: recipes, history and pantry merged, menus kept side by side.
export function mergeHouseholds(a, b) {
  const merged = structuredClone(a);
  if (!b) return merged;
  merged.customRecipes = union(merged.customRecipes, b.customRecipes, "id");
  merged.orders = union(merged.orders, b.orders, "id");
  merged.shoppingHistory = union(merged.shoppingHistory, b.shoppingHistory, "id");
  merged.offers = union(merged.offers, b.offers, "id");
  merged.extras = union(merged.extras, b.extras, "ingredientId");
  merged.pantry = { ...b.pantry, ...merged.pantry };
  merged.preferences = { ...b.preferences, ...merged.preferences };
  const used = new Set(merged.plan.map((slot) => slot.id));
  for (const slot of b.plan || []) {
    if (merged.plan.some((item) => item.id === slot.id && item.recipeId === slot.recipeId && item.status === slot.status)) continue;
    let id = slot.id;
    for (let suffix = 1; used.has(id); suffix++) id = `${slot.id}-shared-${suffix}`;
    used.add(id);
    merged.plan.push({ ...slot, id });
  }
  merged.revision = Math.max(merged.revision || 0, b.revision || 0);
  return merged;
}

export async function household(ctx, profileId) {
  const map = await members(ctx);
  const ownerId = map[profileId] || profileId;
  return { ownerId, owner: ownerId === profileId, members: Object.entries(map).filter(([, owner]) => owner === ownerId).map(([id]) => id) };
}

// Owner picks the accounts of the household (Noyau's share dialog). A newcomer brings their list into the
// household; someone removed leaves with a copy, so nobody loses their recipes.
export async function setMembers(ctx, ownerId, wanted) {
  if (!Array.isArray(wanted) || wanted.length > 50 || wanted.some((id) => typeof id !== "string" || !ACCOUNT_ID.test(id))) throw fail("Comptes du foyer invalides.");
  const target = [...new Set(wanted)].filter((id) => id !== ownerId);
  return serialize("members", async () => {
    const map = await members(ctx);
    if (map[ownerId]) throw fail("Seul le propriétaire du foyer peut le partager.", 403);
    const busy = target.find((id) => map[id] && map[id] !== ownerId || Object.values(map).includes(id));
    if (busy) throw fail("Ce compte a déjà son propre foyer partagé ou en rejoint un autre.", 409);
    const current = Object.entries(map).filter(([, owner]) => owner === ownerId).map(([id]) => id);
    const joining = target.filter((id) => !current.includes(id));
    const leaving = current.filter((id) => !target.includes(id));
    await serialize(ownerId, async () => {
      let owner = await load(ctx, ownerId);
      for (const memberId of joining) {
        const member = await ctx.sharedStorage.get(householdKey(memberId));
        const state = mergeHouseholds(owner.state, member?.state);
        state.revision++;
        state.updatedAt = new Date().toISOString();
        owner = { ...owner, state, seen: [...new Set([...owner.seen, ...(member?.seen || [])])].slice(-SEEN_MAX) };
        if (member) await ctx.sharedStorage.delete(householdKey(memberId));
      }
      for (const memberId of leaving) await ctx.sharedStorage.set(householdKey(memberId), { state: { ...structuredClone(owner.state), revision: owner.state.revision + 1 }, seen: [] });
      if (joining.length) await ctx.sharedStorage.set(householdKey(ownerId), owner);
    });
    const next = Object.fromEntries(Object.entries(map).filter(([id]) => !leaving.includes(id)));
    for (const id of joining) next[id] = ownerId;
    await ctx.sharedStorage.set(MEMBERS_KEY, next);
    return { ownerId, members: target };
  });
}

// Every household owner, for background price scans.
export async function owners(ctx) {
  return (await ctx.sharedStorage.list()).filter((key) => key.startsWith("household:")).map((key) => key.slice("household:".length));
}
