import React, { useRef } from "react";
import { Icon } from "./icons.jsx";

// Horizontal swipe on a list row (touch only). leading = revealed when swiping right, trailing = left:
// { label, icon, tone: success|danger|warning|info|accent, onAction, dismiss }. Every action must also exist as a button.
const LOCK_DISTANCE = 8;
const FLICK_SPEED = 0.5; // px/ms
const FLICK_MIN = 40;
const EDGE_WIDTH = 20; // left edge reserved for the iOS back gesture
const FIELD = "input, textarea, select, [contenteditable='true'], [contenteditable='']";
const keepsGesture = (target) => !!target?.closest?.("[data-no-swipe]") || (!!target?.closest?.(FIELD) && target.closest(FIELD) === document.activeElement);
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const threshold = (width) => Math.max(72, (width || 0) * 0.35);
const lockDirection = (dx, dy) => (Math.abs(dx) < LOCK_DISTANCE && Math.abs(dy) < LOCK_DISTANCE ? null : Math.abs(dx) > Math.abs(dy) ? "x" : "y");

function offsetFor(dx, { width, leading, trailing }) {
  const allowed = dx > 0 ? leading : trailing;
  const sign = Math.sign(dx); const distance = Math.abs(dx);
  if (!allowed) return sign * Math.min(24, distance * 0.15);
  const limit = width * 0.6;
  return sign * (distance <= limit ? distance : limit + (distance - limit) * 0.25);
}

function decision(dx, velocity, { width, leading, trailing }) {
  const side = dx > 0 ? "leading" : dx < 0 ? "trailing" : null;
  if (!side || (side === "leading" ? !leading : !trailing)) return null;
  const flick = Math.abs(velocity) >= FLICK_SPEED && Math.sign(velocity) === Math.sign(dx) && Math.abs(dx) >= FLICK_MIN;
  return Math.abs(dx) >= threshold(width) || flick ? side : null;
}

function Reveal({ side, action }) {
  return <span className={`ny-swipe-action ny-swipe-${side} ny-swipe-tone-${action.tone || "accent"}`} aria-hidden="true">
    {action.icon && <Icon name={action.icon} size={18} />}
    <span>{action.label}</span>
  </span>;
}

export function SwipeRow({ className = "", leading = null, trailing = null, children }) {
  const root = useRef(null);
  const content = useRef(null);
  const gesture = useRef(null);
  const suppressClick = useRef(false);
  const sides = { leading: !!leading, trailing: !!trailing };

  const place = (offset, animate = false) => {
    const node = content.current; const host = root.current;
    if (!node || !host) return;
    node.style.transition = animate && !reducedMotion() ? "" : "none";
    node.style.transform = offset ? `translate3d(${offset}px, 0, 0)` : "";
    host.dataset.swipe = offset > 0 ? "leading" : offset < 0 ? "trailing" : "";
  };

  const finish = (event, cancelled = false) => {
    const state = gesture.current; gesture.current = null;
    if (!state || state.axis !== "x") return;
    root.current?.removeAttribute("data-armed");
    const dx = event.clientX - state.x;
    const last = state.samples[0];
    const velocity = last ? (event.clientX - last.x) / Math.max(1, event.timeStamp - last.t) : 0;
    const side = cancelled ? null : decision(dx, velocity, { width: state.width, ...sides });
    const action = side === "leading" ? leading : side === "trailing" ? trailing : null;
    if (!action) { place(0, true); return; }
    if (action.dismiss) {
      place((side === "leading" ? 1 : -1) * state.width, true);
      setTimeout(() => { action.onAction?.(); place(0); }, reducedMotion() ? 0 : 180);
    } else { place(0, true); action.onAction?.(); }
  };

  const handlers = leading || trailing ? {
    onPointerDownCapture: (event) => {
      if (event.pointerType !== "touch" || !event.isPrimary || event.clientX <= EDGE_WIDTH || keepsGesture(event.target)) return;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, axis: null, armed: false, width: root.current?.getBoundingClientRect().width || 360, samples: [] };
    },
    onPointerMoveCapture: (event) => {
      const state = gesture.current;
      if (!state || event.pointerId !== state.id) return;
      const dx = event.clientX - state.x; const dy = event.clientY - state.y;
      if (!state.axis) {
        state.axis = lockDirection(dx, dy);
        if (state.axis === "y") { gesture.current = null; return; }
        if (state.axis === "x") try { root.current?.setPointerCapture(event.pointerId); } catch { /* already released */ }
      }
      if (state.axis !== "x") return;
      state.samples = [{ x: event.clientX, t: event.timeStamp }, ...state.samples].slice(0, 2);
      const armed = (dx > 0 ? sides.leading : sides.trailing) && Math.abs(dx) >= threshold(state.width);
      if (armed !== state.armed) { state.armed = armed; root.current?.toggleAttribute("data-armed", armed); }
      place(offsetFor(dx, { width: state.width, ...sides }));
    },
    onPointerUpCapture: (event) => { if (gesture.current?.axis === "x") suppressClick.current = true; finish(event); },
    onPointerCancelCapture: (event) => finish(event, true),
    onClickCapture: (event) => { if (!suppressClick.current) return; suppressClick.current = false; event.preventDefault(); event.stopPropagation(); },
  } : {};

  return <div ref={root} className={`ny-swipe ${className}`.trim()} {...handlers}>
    {leading && <Reveal side="leading" action={leading} />}
    {trailing && <Reveal side="trailing" action={trailing} />}
    <div ref={content} className="ny-swipe-content">{children}</div>
  </div>;
}
