import type { ReactNode } from "react";

const HTML = /<\/?(a|b|br|center|code|div|em|h[1-6]|i|img|li|p|small|span|strong|table|td|th|tr|u|ul)\b[^>]*>/i;
/** Many helper scripts write HTML notes. Keep the words: a parsed document runs nothing and loads nothing. */
function words(s: string) {
  if (!HTML.test(s)) return s;
  const d = new DOMParser().parseFromString(s, "text/html");
  d.querySelectorAll("script, style").forEach((e) => e.remove());
  d.querySelectorAll("br").forEach((e) => e.replaceWith("\n"));
  d.querySelectorAll("a[href]").forEach((e) => { const t = e.textContent!.trim(), u = e.getAttribute("href")!; e.replaceWith(t ? `[${t}](${u})` : ""); });
  return (d.body.textContent ?? "").replace(/^[ \t]+/gm, "").replace(/\n{3,}/g, "\n\n");
}
const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)|(?<!\w)_([^_]+)_(?!\w)|!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g;
function inline(s: string): ReactNode[] {
  const out: ReactNode[] = []; let at = 0;
  for (const m of s.matchAll(INLINE)) {
    out.push(s.slice(at, m.index)); at = m.index + m[0].length;
    const [all, code, bold, it1, it2, label, url] = m, k = m.index;
    out.push(code ? <kbd key={k}>{code}</kbd> : bold ? <b key={k}>{inline(bold)}</b> : it1 ?? it2 ? <i key={k}>{it1 ?? it2}</i> : all[0] === "!" ? label : label === url ? url : <span key={k}>{label} <span className="muted">{url}</span></span>);
  }
  return [...out, s.slice(at)];
}
/** Enough Markdown for guest notes, built as elements, so nothing in a note can become markup. */
export function Notes({ text }: { text: string }) {
  const out: ReactNode[] = [], lines = words(text).trim().split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], h = /^(#{1,6})\s+(.*)/.exec(l), li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)/.exec(l);
    if (/^\s*```/.test(l)) { const code: string[] = []; while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]); out.push(<pre key={i}>{code.join("\n")}</pre>); }
    else if (h) out.push(<h4 key={i}>{inline(h[2])}</h4>);
    else if (li) out.push(<div key={i} className="li">{inline(li[1])}</div>);
    else if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(l)) out.push(<hr key={i} />);
    else out.push(l.trim() ? <div key={i}>{inline(l)}</div> : <br key={i} />);
  }
  return <div className="notes">{out}</div>;
}
