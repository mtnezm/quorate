import { useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { get, type Resource } from "./api";
import { Modal } from "./Dialogs";
import { useApi } from "./hooks";
import type { Run } from "./ui";
import { Everything, type Volume } from "./Volumes";

type Opt = [value: string, text: string];
/** A list that also shows a value it doesn't know, so opening a form never changes anything. */
export const Pick = ({ value, options, onValue, label, required }: { value: string; options: Opt[]; onValue: (v: string) => void; label?: string; required?: boolean }) =>
  <select aria-label={label} value={value} required={required} onChange={(e) => onValue(e.target.value)}>{(options.some(([v]) => v === value) ? options : [[value, value || "Choose…"] as Opt, ...options]).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
export const Check = ({ on, onValue, children, disabled }: { on: boolean; onValue: (on: boolean) => void; children: ReactNode; disabled?: boolean }) => <label className="check"><input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onValue(e.target.checked)} /> {children}</label>;
export const Text = ({ label, value, onValue, ...rest }: { label: string; value: string; onValue: (v: string) => void; type?: string; min?: number; max?: number; placeholder?: string; required?: boolean; pattern?: string; title?: string; autoFocus?: boolean }) =>
  <label>{label}<input aria-label={label} autoComplete="off" spellCheck={false} {...rest} value={value} onChange={(e) => onValue(e.target.value)} /></label>;
export const Choose = ({ label, ...p }: { label: string; value: string; options: Opt[]; onValue: (v: string) => void; required?: boolean }) => <label>{label}<Pick label={label} {...p} /></label>;
export const same = (l: string[]): Opt[] => l.map((x) => [x, x]);

export const holds = (s: Resource, content: string) => s.type === "storage" && !!s.content?.split(",").includes(content);
export const useStores = (cluster: string, node: string | undefined, content: string) => useContext(Everything).filter((x) => x.cluster === cluster && x.node === node && holds(x, content)).map((x) => x.storage!);
/** Files of one kind on every storage the node reaches. */
export function useFiles(cluster: string, node: string, content: "iso" | "vztmpl") {
  const [files, setFiles] = useState<string[]>([]), names = useStores(cluster, node, content).join();
  useEffect(() => {
    let live = true;
    Promise.allSettled(names.split(",").filter(Boolean).map((s) => get<Volume[]>(cluster, `/nodes/${node}/storage/${s}/content?content=${content}`))).then((l) => { if (live) setFiles(l.flatMap((x) => (x.status === "fulfilled" && Array.isArray(x.value) ? x.value.map((i) => i.volid) : []))); });
    return () => { live = false; };
  }, [cluster, node, names, content]);
  return files;
}
export const fileText = (v: string) => v.replace(/:(iso|vztmpl)\//, ": ");
/** Which disk formats a storage can hold. */
export function useFormats(cluster: string, node: string) {
  const { data } = useApi<{ storage: string; formats?: { supported?: string[] }; format?: [Record<string, number>, string] }[]>(cluster, `/nodes/${node}/storage?format=1`, 300000);
  return (storage: string) => { const s = Array.isArray(data) ? data.find((x) => x.storage === storage) : undefined, known = Array.isArray(s?.formats?.supported) ? s.formats.supported : Object.keys(s?.format?.[0] ?? {}); return ["qcow2", "raw", "vmdk"].filter((x) => known.includes(x)); };
}
/** A new disk. File storages would make it raw, which can't have snapshots there, so ask for qcow2 like the web UI. */
export const newDisk = (store: string, gb: string | number, formats: string[]) => `${store}:${gb}${formats.includes("qcow2") ? ",format=qcow2" : ""}`;
export function useBridges(cluster: string, node: string) {
  const { data } = useApi<{ iface: string }[]>(cluster, `/nodes/${node}/network?type=any_bridge`, 300000);
  return Array.isArray(data) ? data.map((b) => b.iface) : [];
}

/** A dialog that stays open, with everything typed, when the server refuses. */
export function FormDialog({ title, ok, wide, disabled, danger, onClose, job, done, children }: { title: string; ok: string; wide?: boolean; disabled?: boolean; danger?: boolean; onClose: () => void; job: () => Promise<unknown>; done: (result: unknown) => void; children: ReactNode }) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => { e.preventDefault(); setBusy(true); setError(""); try { const r = await job(); onClose(); done(r); } catch (x) { setError(String(x)); setBusy(false); } };
  return <Modal label={title} onClose={onClose} wide={wide}><form className="stack" onSubmit={submit}><h2>{title}</h2>{children}{error && <p className="error" role="alert">{error}</p>}
    <footer><button type="button" onClick={onClose}>Cancel</button><button className={danger ? "danger" : "primary"} disabled={busy || disabled}>{busy ? "Working…" : ok}</button></footer></form></Modal>;
}
/** Shows the log of a task that a dialog started. */
export const follow = (run: Run, label: string, r: Resource) => (result: unknown) => run(label, r, () => Promise.resolve(result));
