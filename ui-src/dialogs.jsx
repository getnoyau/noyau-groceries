import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "./i18n.js";

// Styled replacement for window.confirm (blocked in a sandboxed frame).
let push = null;
const queue = [];
function enqueue(entry) { if (push) push(entry); else queue.push(entry); }

export function noyauConfirm(message, { title = "", confirmLabel = "", cancelLabel = "", tone = "accent" } = {}) {
  return new Promise((resolve) => enqueue({ kind: "confirm", title: title || t("Confirmation"), message: String(message || ""), confirmLabel: confirmLabel || t("Confirmer"), cancelLabel: cancelLabel || t("Annuler"), tone, resolve }));
}

export function DialogHost() {
  const [items, setItems] = useState([]);
  const box = useRef(null);
  useEffect(() => {
    push = (entry) => setItems((old) => [...old, entry]);
    if (queue.length) { const waiting = queue.splice(0); setItems((old) => [...old, ...waiting]); }
    return () => { push = null; };
  }, []);
  const current = items[0] || null;
  useEffect(() => {
    if (!current) return undefined;
    const focus = setTimeout(() => box.current?.querySelector(current.tone === "danger" ? ".ny-dialog-cancel" : ".ny-dialog-ok")?.focus(), 0);
    return () => clearTimeout(focus);
  }, [current]);
  if (!current) return null;
  const close = (accepted) => {
    setItems((old) => old.slice(1));
    current.resolve(Boolean(accepted));
  };
  const danger = current.tone === "danger";
  return createPortal(<div className="ny-dialog-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) close(false); }} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(false); } }}>
    <section ref={box} className="ny-dialog" role="alertdialog" aria-modal="true" aria-labelledby="ny-dialog-title">
      <h2 id="ny-dialog-title">{current.title}</h2>
      {current.message && <p>{current.message}</p>}
      <footer>
        <button type="button" className="ny-dialog-cancel" onClick={() => close(false)}>{current.cancelLabel}</button>
        <button type="button" className={`ny-dialog-ok${danger ? " danger" : ""}`} onClick={() => close(true)}>{current.confirmLabel}</button>
      </footer>
    </section>
  </div>, document.body);
}
