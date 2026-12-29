import { useState } from "react";
import { invoke, type Resource } from "./api";
import { Modal } from "./Dialogs";
import { Choose, follow, FormDialog, holds, same, Text } from "./fields";
import { useApi } from "./hooks";
import { Table } from "./Table";
import { Needs, type Run } from "./ui";

const KINDS: [string, string][] = [["iso", "Disc image (ISO)"], ["vztmpl", "Container template"]];
const kinds = (at: Resource) => KINDS.filter(([k]) => holds(at, k));
export type StartUpload = (at: Resource, content: string) => void;

function FromUrl({ at, run, onClose }: { at: Resource; run: Run; onClose: () => void }) {
  const [f, setF] = useState({ url: "", content: kinds(at)[0][0], filename: "", algorithm: "sha256", checksum: "" }), [named, setNamed] = useState(false), set = (x: Partial<typeof f>) => setF((p) => ({ ...p, ...x }));
  const guess = (url: string) => { try { return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "").replace(/[^\w.+-]/g, "_"); } catch { return ""; } };
  return <FormDialog title={`Download to ${at.storage}`} ok="Download" onClose={onClose} job={() => invoke("url_download", { cluster: at.cluster, node: at.node, storage: at.storage, ...f, url: f.url.trim(), checksum: f.checksum.trim() })} done={follow(run, `download ${f.filename}`, at)}>
    <p className="muted">{at.node} fetches the file itself, so the address must be reachable from there.</p>
    <Text label="Address" required autoFocus placeholder="https://…" value={f.url} onValue={(url) => set({ url, ...(named ? {} : { filename: guess(url.trim()) }) })} />
    <div className="pair"><Choose label="Kind" value={f.content} options={kinds(at)} onValue={(content) => set({ content })} /><Text label="Save as" required value={f.filename} onValue={(filename) => { setNamed(true); set({ filename }); }} />
      <Choose label="Checksum type" value={f.algorithm} options={same(["sha256", "sha512", "sha1", "md5"])} onValue={(algorithm) => set({ algorithm })} /><Text label="Checksum" placeholder="optional" value={f.checksum} onValue={(checksum) => set({ checksum })} /></div>
    <Needs cluster={at.cluster} path={`/nodes/${at.node}`} priv="Sys.AccessNetwork" why="Proxmox will refuse to download from an address you give." /></FormDialog>;
}

interface Appliance { template: string; package?: string; version?: string; headline?: string; section?: string; architecture?: string }
function Templates({ at, run, onClose }: { at: Resource; run: Run; onClose: () => void }) {
  const { data, error } = useApi<Appliance[]>(at.cluster, `/nodes/${at.node}/aplinfo`, 3600000), [q, setQ] = useState("");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), list = (Array.isArray(data) ? data : []).filter((a) => { const t = `${a.package} ${a.version} ${a.headline} ${a.section}`.toLowerCase(); return words.every((w) => t.includes(w)); });
  return <Modal label="Container templates" onClose={onClose} wide><h2>Download a container template to {at.storage}</h2><input type="search" autoFocus aria-label="Find a template" placeholder="debian, alpine, wordpress…" value={q} onChange={(e) => setQ(e.target.value)} />
    {error && <p className="error">{error}</p>}<div className="scroll">{data ? <Table rows={list} id={(a) => a.template} empty="Nothing matches. The node refreshes this list daily." cols={[{ name: "Name", value: (a) => a.package ?? a.template, cell: (a) => <><b>{a.package ?? a.template}</b><small>{a.headline}</small></> }, { name: "Version", value: (a) => a.version ?? "" }, { name: "Section", value: (a) => a.section ?? "" },
      { name: "", value: () => 0, right: true, cell: (a) => <span className="rowact"><button onClick={() => { onClose(); run(`download ${a.template}`, at, () => invoke("template_download", { cluster: at.cluster, node: at.node, storage: at.storage, template: a.template })); }}>Download</button></span> }]} /> : !error && <p className="muted">Loading…</p>}</div>
    <footer><button onClick={onClose}>Close</button></footer></Modal>;
}

/** Ways to put files on a storage. */
export function AddFiles({ at, run, upload, busy }: { at: Resource; run: Run; upload: StartUpload; busy: boolean }) {
  const [open, setOpen] = useState<"url" | "templates">();
  if (!kinds(at).length) return null;
  return <><div className="inline">{kinds(at).map(([k]) => <button key={k} disabled={busy} title={busy ? "One upload at a time" : undefined} onClick={() => upload(at, k)}>{k === "iso" ? "Upload ISO…" : "Upload template…"}</button>)}<button onClick={() => setOpen("url")}>Download from URL…</button>{holds(at, "vztmpl") && <button onClick={() => setOpen("templates")}>Container templates…</button>}</div>
    <Needs cluster={at.cluster} path={`/storage/${at.storage}`} priv="Datastore.AllocateTemplate" why="Proxmox will refuse new files here." />
    {open === "url" && <FromUrl at={at} run={run} onClose={() => setOpen(undefined)} />}{open === "templates" && <Templates at={at} run={run} onClose={() => setOpen(undefined)} />}</>;
}
export interface Uploading { name: string; done: number; to: string }
export const UploadBar = ({ u }: { u: Uploading }) => <div className="uploading" role="status"><span>{u.name ? `Uploading ${u.name} to ${u.to}` : "Choose a file…"}</span><progress max={1} value={u.done} /><span>{Math.floor(u.done * 100)}%{u.done >= 1 && ", waiting for the server"}</span>{u.name && <button onClick={() => invoke("upload_cancel")}>Cancel</button>}</div>;
