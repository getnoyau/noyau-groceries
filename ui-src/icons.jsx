import React from "react";

const PATHS = { leaf: "M20 4C10 2 3 8 5 15c4 7 14 2 15-11ZM5 20 15 9", clock: "M12 8v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z", cart: "m3 3 3 2 2 11h10l3-9H6m3 13h.01M18 20h.01", heart: "M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z", shuffle: "m3 5 4 0 10 14h4m-4-4 4 4-4 3M3 19h4L17 5h4m-4-3 4 3-4 4", check: "m5 12 4 4L19 6", close: "m6 6 12 12M6 18 18 6", arrow: "M4 12h16m-6-6 6 6-6 6", search: "M21 21l-5-5M18 10A8 8 0 1 1 2 10a8 8 0 0 1 16 0Z", settings: "M4 7h16M4 17h16M8 4v6m8 4v6", calendar: "M8 2v4m8-4v4M3 10h18M3 5h18v16H3Z", wifi: "M3 8a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0m-8 4a4 4 0 0 1 4 0m-2 4h.01", plus: "M12 4v16M4 12h16", trash: "M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v5m4-5v5", tag: "M3 12V4h8l10 10-8 8L3 12Zm5-4h.01", history: "M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l4 2", ban: "M5.6 5.6l12.8 12.8M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z", book: "M12 5c-4-3-8-2-10-1v15c4-2 7-2 10 0 3-2 6-2 10 0V4c-2-1-6-2-10 1Zm0 0v14", users: "M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm13 9v-1a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8", alert: "M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" };
PATHS.basket = PATHS.cart;

export function Icon({ name, size = 20 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name] || PATHS.leaf} /></svg>;
}
