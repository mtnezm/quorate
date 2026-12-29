import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";

/** `null` draws a line. */
export type Item = { label: string; run: () => void; danger?: boolean; disabled?: string } | null;
export interface At { x: number; y: number }
/** Where to open the menu. The keyboard's menu key has no pointer position, so use the row. */
export const menuAt = (e: MouseEvent): At => {
  e.preventDefault();
  if (e.clientX || e.clientY) return { x: e.clientX, y: e.clientY };
  const b = e.currentTarget.getBoundingClientRect();
  return { x: b.left + 24, y: b.bottom };
};

export function Menu({ at, title, items, onClose }: { at: At; title: string; items: Item[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null), [pos, setPos] = useState(at), close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const el = ref.current!, back = document.activeElement as HTMLElement | null;
    setPos({ x: Math.max(4, Math.min(at.x, innerWidth - el.offsetWidth - 4)), y: Math.max(4, Math.min(at.y, innerHeight - el.offsetHeight - 4)) });
    el.focus();
    return () => { if (!document.activeElement || document.activeElement === document.body) back?.focus?.(); };
  }, [at]);
  useEffect(() => {
    const out = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close.current(); }, gone = () => close.current();
    addEventListener("pointerdown", out, true); addEventListener("wheel", out, true); addEventListener("resize", gone); addEventListener("blur", gone);
    return () => { removeEventListener("pointerdown", out, true); removeEventListener("wheel", out, true); removeEventListener("resize", gone); removeEventListener("blur", gone); };
  }, []);
  return <div className="menu" role="menu" aria-label={title} tabIndex={-1} ref={ref} style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()} onKeyDown={(e) => {
    const all = [...ref.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")], i = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") all[(i + 1) % all.length]?.focus(); else if (e.key === "ArrowUp") all[(Math.max(i, 0) - 1 + all.length) % all.length]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") onClose(); else return;
    e.preventDefault(); e.stopPropagation();
  }}><small>{title}</small>
    {items.map((x, i) => x ? <button key={i} role="menuitem" className={x.danger ? "danger" : ""} disabled={!!x.disabled} title={x.disabled} onClick={() => { onClose(); x.run(); }}>{x.label}</button> : <hr key={i} />)}</div>;
}
