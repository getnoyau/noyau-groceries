import { useCallback, useEffect, useRef, useState } from "react";
import { applyGroceryOperation, initialGroceries } from "../lib/groceries.js";
import { noyau, onSynced } from "./bridge.js";

// Offline collection "groceries": record "state" = the household state from the server; every edit is one more
// record (a fresh id) holding the operation, sent when the network allows and folded into "state" by the server.
const COLLECTION = "groceries";
const STATE_ID = "state";
const PULL_EVERY_MS = 30_000;

export function uid() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Server state, then the edits still waiting to sync, in the order they were made.
function project(records, inflight) {
  const server = records.find((record) => record.id === STATE_ID);
  const listed = new Set(records.map((record) => record.id));
  const ops = [
    ...records.filter((record) => record.id !== STATE_ID && record.pendingSync && typeof record.type === "string"),
    ...[...inflight.values()].filter((op) => !listed.has(op.id)),
  ].sort((a, b) => (a.at || 0) - (b.at || 0));
  let state = structuredClone(server?.state || initialGroceries());
  const invalid = [];
  for (const op of ops) {
    try { state = applyGroceryOperation(state, { type: op.type, payload: op.payload }); }
    catch (error) { invalid.push({ id: op.id, type: op.type, error: error.message }); }
  }
  return { state, pending: ops.length, invalid, synced: Boolean(server) };
}

export function useGroceries({ online, onError }) {
  const [view, setView] = useState(null);
  const [syncError, setSyncError] = useState(null);
  const records = useRef([]);
  const inflight = useRef(new Map());
  const latest = useRef(null);
  const sequence = useRef({ started: 0, applied: 0 });
  const errorRef = useRef(onError); errorRef.current = onError;

  const recompute = useCallback(() => { latest.current = project(records.current, inflight.current); setView(latest.current); return latest.current; }, []);

  const relist = useCallback(async (settle = []) => {
    const seq = ++sequence.current.started;
    try {
      const list = await noyau.offline("list", COLLECTION);
      // A list started later already holds this put: only the newest answer counts.
      if (seq > sequence.current.applied) {
        sequence.current.applied = seq;
        records.current = Array.isArray(list) ? list : [];
      }
    } catch (error) {
      if (!latest.current) errorRef.current?.(error.message);
    }
    for (const id of settle) inflight.current.delete(id);
    recompute();
  }, [recompute]);

  const pull = useCallback(async () => {
    try { await noyau.offline("pull", COLLECTION); setSyncError(null); }
    catch (error) { setSyncError(error?.status === 401 ? "auth" : "network"); }
    await relist();
  }, [relist]);

  useEffect(() => { void relist(); }, [relist]);
  useEffect(() => { if (online) void pull(); }, [online, pull]);
  useEffect(() => onSynced((collections) => { if (!collections.length || collections.includes("plugins")) void relist(); }), [relist]);
  useEffect(() => {
    if (!online) return undefined;
    const tick = () => { if (document.visibilityState !== "hidden") void pull(); };
    const timer = setInterval(tick, PULL_EVERY_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [online, pull]);

  // Same contract as before: the next state, or null when the operation is refused here.
  const dispatch = useCallback((type, payload, { onError: fail } = {}) => {
    const report = fail || errorRef.current;
    const current = latest.current?.state || initialGroceries();
    let next;
    try { next = applyGroceryOperation(current, { type, payload }); }
    catch (error) { report?.(error.message); return null; }
    const op = { id: uid(), type, payload, at: Date.now() };
    inflight.current.set(op.id, op);
    recompute();
    noyau.offline("put", COLLECTION, { recordId: op.id, data: { type, payload, at: op.at } })
      .then(() => relist([op.id]), (error) => { inflight.current.delete(op.id); report?.(error.message); return relist(); });
    return next;
  }, [recompute, relist]);

  // An edit the current state refuses (another member changed the same thing): dropped on request only.
  const discard = useCallback(async (id) => {
    inflight.current.delete(id);
    await noyau.offline("delete", COLLECTION, { recordId: id });
    await relist();
  }, [relist]);

  return { view, syncError, dispatch, pull, discard };
}
