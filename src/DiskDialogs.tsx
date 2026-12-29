import { useState } from "react";
import { guest, invoke, title, type Resource } from "./api";
import { Check, Choose, follow, FormDialog, same, Text, useFormats, useStores } from "./fields";
import { Needs, type Run } from "./ui";

export interface Disk { key: string; volume: string; size?: string }
export function GrowDisk({ r, d, run, onClose }: { r: Resource; d: Disk; run: Run; onClose: () => void }) {
  const [add, setAdd] = useState("");
  return <FormDialog title={`Enlarge ${d.key}`} ok="Enlarge" onClose={onClose} disabled={!/^[1-9]\d{0,5}$/.test(add)} job={() => invoke("disk_grow", { ...guest(r), disk: d.key, add: Number(add) })} done={follow(run, `enlarge ${d.key} of`, r)}>
    <p className="muted">{d.volume}{d.size && `, ${d.size} now`}</p><Text label="Add (GiB)" type="number" min={1} required autoFocus value={add} onValue={setAdd} />
    <p>A disk can't be made smaller again. {r.type === "qemu" ? "The partition and file system inside the VM still need to be extended there." : "The container's file system grows with it."}</p></FormDialog>;
}
export function MoveDisk({ r, d, run, onClose }: { r: Resource; d: Disk; run: Run; onClose: () => void }) {
  const vm = r.type === "qemu", here = d.volume.split(":")[0], all = useStores(r.cluster, r.node, vm ? "images" : "rootdir"), stores = vm ? all : all.filter((s) => s !== here), formats = useFormats(r.cluster, r.node!);
  const [f, setF] = useState({ storage: stores.find((s) => s !== here) ?? stores[0] ?? "", format: "", delete: false }), set = (x: Partial<typeof f>) => setF((p) => ({ ...p, ...x })), can = vm ? formats(f.storage) : [];
  return <FormDialog title={`Move ${d.key} of ${title(r)}`} ok="Move" onClose={onClose} disabled={!f.storage || (f.storage === here && !f.format)} job={() => invoke("disk_move", { ...guest(r), disk: d.key, ...f })} done={follow(run, `move ${d.key} of`, r)}>
    <p className="muted">{d.volume}</p>{stores.length ? <div className="pair"><Choose label="To storage" value={f.storage} options={same(stores)} onValue={(storage) => set({ storage, format: "" })} />{can.length > 1 && <Choose label="Disk format" value={f.format} options={[["", "Automatic"], ...same(can)]} onValue={(format) => set({ format })} />}</div> : <p>No other storage on {r.node} can hold this disk.</p>}
    <Check on={f.delete} onValue={(x) => set({ delete: x })}>Delete the original once copied</Check><p className="muted">{f.delete ? "This fails if the disk has snapshots." : "Otherwise it stays as an unused disk, taking up space until you delete it."}</p>
    {f.storage && <Needs cluster={r.cluster} path={`/storage/${f.storage}`} priv="Datastore.AllocateSpace" why="Proxmox will refuse this." />}</FormDialog>;
}
