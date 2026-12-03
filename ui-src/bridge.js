// postMessage bridge to Noyau. The page has an opaque origin and no network: everything goes through the parent window.
let counter = 0;
const pending = new Map();
const contextListeners = new Set();
const syncListeners = new Set();
let context = null;

window.addEventListener("message", (event) => {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (data?.type === "noyau:result" && pending.has(data.id)) {
    const { resolve, reject } = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) reject(Object.assign(new Error(data.error), { status: data.status }));
    else resolve(data.result);
  } else if (data?.type === "noyau:context" && data.context) {
    context = data.context;
    for (const listener of contextListeners) listener(context);
  } else if (data?.type === "noyau:synced") {
    for (const listener of syncListeners) listener(data.collections || []);
  }
});

function call(type, payload = {}) {
  const id = `m${++counter}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    window.parent.postMessage({ ...payload, type, id }, "*");
  });
}

export const noyau = {
  context: () => call("noyau:context"),
  request: (path, { method = "GET", body } = {}) => call("noyau:request", { path, method, ...(method === "GET" ? {} : { body: body ?? null }) }),
  share: (options) => call("noyau:share", options),
  asset: (path) => call("noyau:asset", { path }),
  // open and shareText must run inside a click handler: the parent checks the user gesture.
  open: (url) => call("noyau:open", { url }),
  shareText: (text, title) => call("noyau:shareText", { text, ...(title ? { title } : {}) }),
  download: (content, filename, mimeType = "text/plain") => call("noyau:download", { content, filename, mimeType }),
  reminders: (reminders) => call("noyau:reminders", { reminders }),
  offline: (op, collection, extra = {}) => call("noyau:offline", { op, collection, ...extra }),
  status: () => call("noyau:offline", { op: "status" }),
};

export function onContext(listener) {
  contextListeners.add(listener);
  if (context) listener(context);
  return () => contextListeners.delete(listener);
}

export function onSynced(listener) {
  syncListeners.add(listener);
  return () => syncListeners.delete(listener);
}

// Noyau's design tokens, theme and language on the page root.
export function applyContext(next) {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(next.tokens || {})) root.style.setProperty(name, value);
  root.dataset.theme = next.theme === "light" ? "light" : "dark";
  root.lang = next.language || "fr";
}

// Package images (dish photos, recipe atlases) come back as Blobs; one object URL per path for the page's lifetime.
const assetUrls = new Map();
export function assetUrl(path) {
  if (!assetUrls.has(path)) {
    const promise = noyau.asset(path).then((blob) => URL.createObjectURL(blob));
    promise.catch(() => assetUrls.delete(path));
    assetUrls.set(path, promise);
  }
  return assetUrls.get(path);
}
