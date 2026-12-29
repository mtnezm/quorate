import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
export interface Col<T> { name: string; value: (r: T) => string | number; cell?: (r: T) => ReactNode; right?: boolean }

export function Table<T>({ rows, cols, id, selected, onOpen, onMenu, empty }: { rows: T[]; cols: Col<T>[]; id: (r: T) => string; selected?: string; onOpen?: (r: T) => void; onMenu?: (r: T, e: MouseEvent) => void; empty: string }) {
  const [sort, setSort] = useState({ col: 0, dir: 1 });
  const sorted = useMemo(() => {
    const v = (cols[sort.col] ?? cols[0]).value;
    return [...rows].sort((a, b) => {
      const x = v(a), y = v(b);
      return sort.dir * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }));
    });
  }, [rows, cols, sort]);
  if (!rows.length) return <div className="empty">{empty}</div>;
  return (
    <table>
      <thead><tr>{cols.map((c, i) => (
        <th key={c.name} className={c.right ? "right" : ""} aria-sort={sort.col === i ? (sort.dir > 0 ? "ascending" : "descending") : "none"}>
          <button onClick={() => setSort({ col: i, dir: sort.col === i ? -sort.dir : 1 })}>{c.name}{sort.col === i && (sort.dir > 0 ? " ↑" : " ↓")}</button>
        </th>))}</tr></thead>
      <tbody>{sorted.map((r) => (
        <tr key={id(r)} tabIndex={0} className={selected === id(r) ? "sel" : ""} onClick={() => onOpen?.(r)} onContextMenu={onMenu && ((e) => onMenu(r, e))} onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter") onOpen?.(r);
          const to = e.key === "ArrowDown" ? e.currentTarget.nextElementSibling : e.key === "ArrowUp" ? e.currentTarget.previousElementSibling : null;
          if (to) { e.preventDefault(); (to as HTMLElement).focus(); }
        }}>{cols.map((c) => <td key={c.name} className={c.right ? "right" : ""}>{c.cell ? c.cell(r) : c.value(r)}</td>)}</tr>))}</tbody>
    </table>
  );
}
