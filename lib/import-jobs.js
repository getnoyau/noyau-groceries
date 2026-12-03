// Recipe imports that keep going when the page or the phone is closed: queued per account in shared storage,
// worked through by the "imports" background task. Same job shape as the former built-in queue.
import { importRecipe, publicTarget } from "./recipe-import.js";

const MAX_JOBS = 20;
const STALE_LOADING_MS = 5 * 60_000;
const key = (profileId) => `jobs:${profileId}`;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

const queues = new Map();
function serialize(name, work) {
  const run = (queues.get(name) || Promise.resolve()).catch(() => {}).then(work);
  const tail = run.catch(() => {});
  queues.set(name, tail);
  tail.then(() => { if (queues.get(name) === tail) queues.delete(name); });
  return run;
}

async function jobs(ctx, profileId) { return (await ctx.sharedStorage.get(key(profileId)))?.jobs || []; }
const save = (ctx, profileId, list) => list.length ? ctx.sharedStorage.set(key(profileId), { jobs: list }) : ctx.sharedStorage.delete(key(profileId));

export async function listJobs(ctx, profileId) {
  return (await jobs(ctx, profileId)).map(({ result, startedAt, ...job }) => ({ ...job, title: result?.title || null }));
}
export async function getJob(ctx, profileId, id) { return (await jobs(ctx, profileId)).find((job) => job.id === id) || null; }

export async function enqueue(ctx, profileId, value, now = Date.now()) {
  const url = publicTarget(value).href;
  return serialize(key(profileId), async () => {
    const list = await jobs(ctx, profileId);
    if (list.length >= MAX_JOBS) throw fail("Maximum 20 imports : retirez ou enregistrez les anciens.");
    const job = { id: crypto.randomUUID(), url, status: "queued", createdAt: new Date(now).toISOString(), error: null, result: null };
    await save(ctx, profileId, [...list, job]);
    return { ...job, result: undefined };
  });
}

export async function removeJob(ctx, profileId, id) {
  return serialize(key(profileId), async () => {
    const list = await jobs(ctx, profileId);
    if (!list.some((job) => job.id === id)) return false;
    await save(ctx, profileId, list.filter((job) => job.id !== id));
    return true;
  });
}

export async function retryJob(ctx, profileId, id) {
  return serialize(key(profileId), async () => {
    const list = await jobs(ctx, profileId);
    if (!list.some((job) => job.id === id && job.status === "error")) return false;
    await save(ctx, profileId, list.map((job) => job.id === id ? { ...job, status: "queued", error: null } : job));
    return true;
  });
}

// Background task: takes queued jobs one by one until none is left or time runs short. A job left "loading" by a
// task that was stopped (restart, 10-minute limit) is queued again.
export async function runImports(ctx, { now = () => Date.now(), budgetMs = 8 * 60_000, importer = importRecipe } = {}) {
  const started = now();
  let done = 0;
  while (now() - started < budgetMs) {
    let picked = null;
    for (const name of (await ctx.sharedStorage.list()).filter((item) => item.startsWith("jobs:"))) {
      const profileId = name.slice(5);
      picked = await serialize(name, async () => {
        const list = await jobs(ctx, profileId);
        const job = list.find((item) => item.status === "queued" || item.status === "loading" && now() - Date.parse(item.startedAt || 0) > STALE_LOADING_MS);
        if (!job) return null;
        await save(ctx, profileId, list.map((item) => item.id === job.id ? { ...item, status: "loading", startedAt: new Date(now()).toISOString() } : item));
        return { profileId, job };
      });
      if (picked) break;
    }
    if (!picked) break;
    let result = null, error = null;
    try { result = await importer(ctx, picked.job.url); } catch (reason) { error = String(reason?.message || "Import impossible.").slice(0, 250); }
    await serialize(key(picked.profileId), async () => {
      const list = await jobs(ctx, picked.profileId);
      if (!list.some((job) => job.id === picked.job.id)) return; // removed meanwhile
      await save(ctx, picked.profileId, list.map((job) => job.id === picked.job.id ? { ...job, status: error ? "error" : "ready", result, error } : job));
    });
    done++;
  }
  return done;
}
