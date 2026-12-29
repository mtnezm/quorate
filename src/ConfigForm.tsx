import { useEffect, useState } from "react";
import type { Resource } from "./api";
import { GrowDisk, MoveDisk, type Disk } from "./DiskDialogs";
import { Check, newDisk, Pick, useBridges, useFiles, useFormats, useStores } from "./fields";
import { useApi } from "./hooks";
import { Needs, type Run } from "./ui";

// Property strings: "virtio=MAC,bridge=vmbr0,tag=5". Unknown parts are always kept as they are.
export const prop = (s: string, k: string) => s.split(",").find((p) => p.startsWith(`${k}=`))?.slice(k.length + 1);
export function setProp(s: string, k: string, v?: string) {
  const parts = s.split(",").filter(Boolean), i = parts.findIndex((p) => p.startsWith(`${k}=`)), clean = v?.replace(/[,\s]/g, "");
  if (!clean) return parts.filter((_, n) => n !== i).join(",");
  if (i < 0) parts.push(`${k}=${clean}`); else parts[i] = `${k}=${clean}`;
  return parts.join(",");
}
/** The first part, which may be written with or without its name. */
export const head = (s = "", ...names: string[]) => { const h = s.split(",")[0]; const n = names.find((x) => h.startsWith(`${x}=`)); return n ? h.slice(n.length + 1) : h; };
const setHead = (s: string, v: string) => [v, ...s.split(",").slice(1)].join(",");

export const DISK = /^((ide|sata|scsi|virtio|efidisk|tpmstate|unused|mp)\d+|rootfs)$/;
const NIC = /^(virtio|e1000e?|e1000-82\w+|rtl8139|vmxnet3|ne2k_\w+|i825\w+|pcnet)(=|,|$)/;
export const isNet = (k: string, v: string, vm: boolean) => /^net\d+$/.test(k) && (!vm || NIC.test(v));
export const nic = (v: string, vm: boolean) => { const [model, mac] = vm ? head(v).split("=") : ["", prop(v, "hwaddr")]; return { model, mac, bridge: prop(v, "bridge"), tag: prop(v, "tag") }; };
export const isCd = (v: string) => /(^|,)media=cdrom(,|$)/.test(v);
export const OS: Record<string, string> = { l26: "Linux", l24: "Linux 2.4", win11: "Windows 11 / 2022 / 2025", win10: "Windows 10 / 2016 / 2019", win8: "Windows 8 / 2012", win7: "Windows 7 / 2008 R2", solaris: "Solaris", other: "Other" };
export const byName = ([a]: [string, unknown], [b]: [string, unknown]) => a.localeCompare(b, undefined, { numeric: true });

const list = (x: unknown) => (Array.isArray(x) ? x as { id: string }[] : []);
/** Proxmox keeps SSH keys percent-encoded. */
export const plain = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };
type Patch = Record<string, string | undefined>;
type Props = { r: Resource; base: Map<string, string>; now: Map<string, string>; set: (p: Patch) => void; run: Run; clean: boolean };

/** Keeps what is being typed, such as a trailing space, until the config really says something else. */
function Input({ value, onValue, area, ...rest }: { value: string; onValue: (v: string) => void; area?: boolean; type?: string; min?: number; max?: number; placeholder?: string; disabled?: boolean; "aria-label"?: string }) {
  const [d, setD] = useState(value);
  useEffect(() => { setD((x) => (x.trimEnd() === value.trimEnd() ? x : value)); }, [value]);
  const p = { ...rest, value: d, spellCheck: false, onChange: (e: { target: { value: string } }) => { setD(e.target.value); onValue(e.target.value.trim() ? e.target.value.trimEnd() : ""); } };
  return area ? <textarea rows={3} {...p} /> : <input {...p} />;
}
function Cd({ r, k, v, set }: { r: Resource; k: string; v: string; set: (p: Patch) => void }) {
  const isos = useFiles(r.cluster, r.node!, "iso");
  const now = head(v, "file");
  if (/cloudinit/.test(now)) return <span className="grow">Cloud-init drive <small>{now}</small></span>;
  // Size and the rest describe the old disc.
  return <span className="grow"><Pick label={`Disc in ${k}`} value={now} options={[["none", "No disc"], ["cdrom", "The node's own drive"], ...isos.map((i): [string, string] => [i, i.replace(":iso/", ": ")])]} onValue={(x) => set({ [k]: `${x},media=cdrom` })} /></span>;
}

export function ConfigForm({ r, base, now, set, run, clean }: Props) {
  const vm = r.type === "qemu", formats = useFormats(r.cluster, r.node!), [act, setAct] = useState<{ what: "grow" | "move"; d: Disk }>();
  const mapped = (kind: string) => vm ? `/cluster/mapping/${kind}` : "/pools"; // containers have none; this keeps the hooks in order
  const usb = useApi<{ id: string }[]>(r.cluster, mapped("usb"), 300000).data, pci = useApi<{ id: string }[]>(r.cluster, mapped("pci"), 300000).data;
  const [add, setAdd] = useState({ store: "", gb: "32" }), [extra, setExtra] = useState({ k: "", v: "" });
  const val = (k: string) => now.get(k) ?? "", one = (k: string) => (v: string) => set({ [k]: v || undefined });
  const mark = (k: string) => (now.get(k) !== base.get(k) ? "changed" : "");
  const entries = [...now].sort(byName), disks = entries.filter(([k]) => DISK.test(k)), nets = entries.filter(([k, v]) => isNet(k, v, vm));
  const free = (p: string) => { for (let i = 0; ; i++) if (!now.has(p + i) && !base.has(p + i)) return p + i; };
  const stores = useStores(r.cluster, r.node, "images"), store = add.store || stores[0];
  const bridges = useBridges(r.cluster, r.node!);
  const ci = disks.some(([, v]) => /cloudinit/.test(v)), devices = entries.filter(([k]) => /^(usb|hostpci)\d+$/.test(k)), ci1 = new Set(["ciuser", "cipassword", "sshkeys", "ciupgrade", "nameserver", "searchdomain"]);
  const boot = val("boot"), ordered = vm && (/^order=/.test(boot) || !boot), order = boot.replace(/^order=/, "").split(";").filter(Boolean);
  const setOrder = (l: string[]) => set({ boot: l.length ? `order=${l.join(";")}` : undefined });
  const bootable = [...disks.filter(([k]) => /^(ide|sata|scsi|virtio)/.test(k)), ...nets].map(([k]) => k).filter((k) => !order.includes(k));

  const shown = new Set([...(vm ? ["name", "ostype", "sockets", "cores", "cpu", "memory", "balloon", "agent"] : ["hostname", "ostype", "arch", "unprivileged", "cores", "cpulimit", "memory", "swap", "nameserver", "searchdomain", "features"]), "tags", "onboot", "protection", "description", ...(ordered ? ["boot"] : []), ...disks.map(([k]) => k), ...nets.map(([k]) => k), ...(vm ? devices.map(([k]) => k) : [])]);
  if (vm && ci) for (const k of new Set([...now.keys(), ...base.keys()])) if (ci1.has(k) || /^ipconfig\d+$/.test(k)) shown.add(k);
  // Emptied options stay in the list until applied, so the field doesn't vanish while typing.
  const rest = [...new Set([...now.keys(), ...base.keys()])].filter((k) => !shown.has(k) && !DISK.test(k) && !/^net\d+$/.test(k) || (now.has(k) && !shown.has(k))).sort();

  const text = (k: string, label: string, p: { type?: string; min?: number; placeholder?: string } = {}) => <label className={mark(k)}>{label}<Input value={val(k)} onValue={one(k)} {...p} /></label>;
  const flag = (k: string, label: string) => <div className={mark(k)}><Check on={val(k) === "1"} onValue={(on) => set({ [k]: on ? "1" : base.get(k) === "0" ? "0" : undefined })}>{label}</Check></div>;
  const feature = (k: string, label: string) => <Check on={prop(val("features"), k) === "1"} onValue={(on) => set({ features: setProp(val("features"), k, on ? "1" : undefined) || undefined })}>{label}</Check>;

  return <div className="form">
    <section><h3>General</h3><div className="fields">
      {vm ? text("name", "Name") : text("hostname", "Hostname")}{text("tags", "Tags", { placeholder: "web;prod" })}
      {vm ? <label className={mark("ostype")}>Guest system<Pick value={val("ostype") || "other"} options={Object.entries(OS)} onValue={one("ostype")} /></label> : <div className="fact">System<b>{[val("ostype"), val("arch"), val("unprivileged") === "1" ? "unprivileged" : "privileged"].filter(Boolean).join(", ")}</b></div>}</div>
      <div className="flags">{flag("onboot", "Start when the node boots")}{flag("protection", "Protect from being deleted")}
        {vm && <div className={mark("agent")}><Check on={head(val("agent"), "enabled") === "1"} onValue={(on) => set({ agent: on || val("agent").includes(",") ? setHead(val("agent"), on ? "1" : "0") : undefined })}>QEMU guest agent is installed</Check></div>}
        {!vm && <div className={`flags ${mark("features")}`}>{feature("nesting", "Nesting")}{feature("keyctl", "keyctl")}{feature("fuse", "FUSE")}</div>}</div></section>
    <section><h3>Processor and memory</h3><div className="fields">
      {vm && text("sockets", "Sockets", { type: "number", min: 1, placeholder: "1" })}{text("cores", vm ? "Cores per socket" : "Cores", { type: "number", min: 1, placeholder: vm ? "1" : "all" })}
      {vm ? <label className={mark("cpu")}>Type<Pick value={head(val("cpu"), "cputype")} options={[["", "Default (kvm64)"], ["host", "host (same as the node)"], ["x86-64-v2-AES", "x86-64-v2-AES"], ["x86-64-v3", "x86-64-v3"], ["x86-64-v4", "x86-64-v4"], ["kvm64", "kvm64"], ["qemu64", "qemu64"]]} onValue={(v) => set({ cpu: v ? setHead(val("cpu"), v) : undefined })} /></label> : text("cpulimit", "CPU limit", { type: "number", min: 0, placeholder: "none" })}
      <label className={mark("memory")}>Memory (MiB)<Input type="number" min={16} placeholder="512" value={head(val("memory"), "current")} onValue={one("memory")} /></label>
      {vm ? <label className={mark("balloon")}>Minimum memory (MiB)<Input type="number" min={0} placeholder="same as memory" value={val("balloon")} onValue={one("balloon")} /><small>0 turns ballooning off</small></label> : text("swap", "Swap (MiB)", { type: "number", min: 0, placeholder: "512" })}</div></section>
    <section><h3>Disks</h3>{disks.map(([k, v]) => {
      const vol = head(v, "file", "volume"), fresh = /^([^:/]+):(\d+)$/.exec(vol), put = (p: string, x?: string) => set({ [k]: setProp(v, p, x) }), unused = k.startsWith("unused"), real = /^(ide|sata|scsi|virtio)/.test(k);
      return <div key={k} className={`row ${mark(k)}`}><b>{k}</b>{isCd(v) ? <Cd r={r} k={k} v={v} set={set} /> : <span className="grow">{fresh ? `New disk, ${fresh[2]} GiB on ${fresh[1]}` : <>{prop(v, "size") ?? (unused ? "Not attached" : "")}{prop(v, "mp") && ` at ${prop(v, "mp")}`}<small>{vol}</small></>}</span>}
        {real && !isCd(v) && <><Check on={prop(v, "discard") === "on"} onValue={(on) => put("discard", on ? "on" : undefined)}>Discard</Check>{!k.startsWith("virtio") && <Check on={prop(v, "ssd") === "1"} onValue={(on) => put("ssd", on ? "1" : undefined)}>SSD</Check>}<Check on={prop(v, "backup") !== "0"} onValue={(on) => put("backup", on ? undefined : "0")}>Back up</Check></>}
        {/^mp/.test(k) && !vol.startsWith("/") && <Check on={prop(v, "backup") === "1"} onValue={(on) => put("backup", on ? "1" : undefined)}>Back up</Check>}
        {!fresh && !unused && !isCd(v) && !vol.startsWith("/") && !/^(efidisk|tpmstate)/.test(k) && <button type="button" disabled={!clean} title={clean ? undefined : "Apply or discard your changes first"} onClick={() => setAct({ what: "grow", d: { key: k, volume: vol, size: prop(v, "size") } })}>Enlarge…</button>}
        {!fresh && !isCd(v) && !vol.startsWith("/") && <button type="button" disabled={!clean} title={clean ? undefined : "Apply or discard your changes first"} onClick={() => setAct({ what: "move", d: { key: k, volume: vol, size: prop(v, "size") } })}>Move…</button>}
        {unused && vm && <button type="button" onClick={() => set({ [k]: undefined, [free("scsi")]: v })}>Attach</button>}
        {(real || /^mp/.test(k) || unused) && <button type="button" className="danger" onClick={() => set({ [k]: undefined })}>{unused ? "Delete" : isCd(v) || fresh ? "Remove" : "Detach"}</button>}</div>; })}
      {vm && stores.length > 0 && <div className="row add"><span className="grow" /><Pick label="Storage for the new disk" value={store} options={stores.map((s) => [s, s])} onValue={(s) => setAdd({ ...add, store: s })} /><input type="number" min={1} aria-label="Size of the new disk in GiB" value={add.gb} onChange={(e) => setAdd({ ...add, gb: e.target.value })} /> GiB<button type="button" disabled={!/^[1-9]\d{0,5}$/.test(add.gb)} onClick={() => set({ [free("scsi")]: newDisk(store, add.gb, formats(store)) })}>Add disk</button></div>}</section>
    <section><h3>Network</h3>{nets.map(([k, v]) => { const n = nic(v, vm), put = (p: string, x?: string) => set({ [k]: setProp(v, p, x) });
      return <div key={k} className={`card2 ${mark(k)}`}><div className="row"><b>{k}</b><span className="grow muted">{n.mac ?? "New address when applied"}</span><Check on={prop(v, "firewall") === "1"} onValue={(on) => put("firewall", on ? "1" : undefined)}>Firewall</Check><Check on={prop(v, "link_down") !== "1"} onValue={(on) => put("link_down", on ? undefined : "1")}>Connected</Check><button type="button" className="danger" onClick={() => set({ [k]: undefined })}>Remove</button></div>
        <div className="fields">{vm ? <label>Model<Pick value={n.model} options={[["virtio", "VirtIO (fastest)"], ["e1000e", "Intel E1000E"], ["e1000", "Intel E1000"], ["vmxnet3", "VMware vmxnet3"], ["rtl8139", "Realtek RTL8139"]]} onValue={(m) => set({ [k]: setHead(v, n.mac ? `${m}=${n.mac}` : m) })} /></label> : <label>Name<Input value={prop(v, "name") ?? ""} onValue={(x) => x && put("name", x)} /></label>}
          <label>Bridge<Pick value={n.bridge ?? ""} options={bridges.map((b) => [b, b])} onValue={(b) => put("bridge", b)} /></label><label>VLAN<Input type="number" min={1} max={4094} placeholder="none" value={n.tag ?? ""} onValue={(x) => put("tag", x)} /></label>
          {!vm && <><label>IPv4<Input placeholder="dhcp or 10.0.0.5/24" value={prop(v, "ip") ?? ""} onValue={(x) => put("ip", x)} /></label><label>Gateway<Input value={prop(v, "gw") ?? ""} onValue={(x) => put("gw", x)} /></label><label>IPv6<Input placeholder="auto, dhcp or address/64" value={prop(v, "ip6") ?? ""} onValue={(x) => put("ip6", x)} /></label></>}</div></div>; })}
      <div className="row add"><span className="grow" /><button type="button" disabled={!bridges.length} onClick={() => { const k = free("net"); set({ [k]: vm ? `virtio,bridge=${bridges[0]},firewall=1` : `name=eth${k.slice(3)},bridge=${bridges[0]},firewall=1,ip=dhcp` }); }}>Add network card</button></div>
      {!vm && <div className="fields">{text("nameserver", "DNS servers", { placeholder: "same as the node" })}{text("searchdomain", "DNS domain", { placeholder: "same as the node" })}</div>}</section>
    {vm && <section><h3>Cloud-init</h3>{ci ? <><div className="fields">{text("ciuser", "User", { placeholder: "the image's own" })}
      <label className={mark("cipassword")}>Password<Input type="password" aria-label="Password" placeholder={base.has("cipassword") ? "unchanged" : "none"} value={now.get("cipassword") === base.get("cipassword") ? "" : val("cipassword")} onValue={(v) => set({ cipassword: v || base.get("cipassword") })} /></label>{text("nameserver", "DNS servers", { placeholder: "same as the node" })}{text("searchdomain", "DNS domain", { placeholder: "same as the node" })}</div>
      {nets.map(([k]) => { const i = `ipconfig${k.slice(3)}`, put = (p: string) => (x: string) => set({ [i]: setProp(val(i), p, x) || undefined }); return <div key={k} className={`fields ipcfg ${mark(i)}`}><label>{k} IPv4<Input aria-label={`${k} IPv4`} placeholder="dhcp or 10.0.0.5/24" value={prop(val(i), "ip") ?? ""} onValue={put("ip")} /></label><label>{k} gateway<Input value={prop(val(i), "gw") ?? ""} onValue={put("gw")} /></label><label>{k} IPv6<Input placeholder="auto, dhcp or address/64" value={prop(val(i), "ip6") ?? ""} onValue={put("ip6")} /></label></div>; })}
      <label className={`keys ${mark("sshkeys")}`}>SSH public keys<Input area aria-label="SSH public keys" value={plain(val("sshkeys"))} onValue={(v) => set({ sshkeys: v ? encodeURIComponent(v) : undefined })} /></label>
      <div className="flags"><Check on={val("ciupgrade") !== "0"} onValue={(on) => set({ ciupgrade: on ? undefined : "0" })}>Upgrade packages on first boot</Check></div><p className="muted">Used the next time the VM starts. The image must have cloud-init installed.</p></>
      : <div className="row add"><span className="grow muted">Sets the user, keys and network of images made for it.</span><button type="button" disabled={!store} onClick={() => set({ [["ide2", "ide0", "ide1", "ide3"].find((k) => !now.has(k)) ?? free("scsi")]: `${store}:cloudinit` })}>Add cloud-init drive</button></div>}</section>}
    {vm && <section><h3>USB and PCI devices</h3>{devices.map(([k, v]) => <div key={k} className={`row ${mark(k)}`}><b>{k}</b><span className="grow">{v}</span><button type="button" className="danger" onClick={() => set({ [k]: undefined })}>Remove</button></div>)}
      <div className="row add"><span className="grow muted">{list(usb).length + list(pci).length ? "" : "API tokens can only attach devices that have a resource mapping. Create one in Proxmox under Datacenter → Resource Mappings."}</span>
        <Pick label="Add device" value="" options={[["", "Add device…"], ...list(usb).map((x): [string, string] => [`usb/mapping=${x.id}`, `USB: ${x.id}`]), ...list(pci).map((x): [string, string] => [`hostpci/mapping=${x.id}${/q35/.test(val("machine")) ? ",pcie=1" : ""}`, `PCI: ${x.id}`]), ["usb/host=spice", "USB over SPICE"]]} onValue={(x) => { const [k, v] = x.split("/"); if (v) set({ [free(k)]: v }); }} /></div>
      {devices.some(([, v]) => /mapping=/.test(v)) && <Needs cluster={r.cluster} path="/mapping" priv="Mapping.Use" why="Proxmox will refuse mapped devices." />}</section>}
    {ordered && <section className={mark("boot")}><h3>Boot order</h3>{order.map((k, i) => <div className="row" key={k}><b>{i + 1}. {k}</b><span className="grow" /><button type="button" disabled={!i} aria-label={`Move ${k} up`} onClick={() => setOrder([...order.slice(0, i - 1), k, order[i - 1], ...order.slice(i + 1)])}>↑</button><button type="button" aria-label={`Don't boot from ${k}`} onClick={() => setOrder(order.filter((x) => x !== k))}>✕</button></div>)}
      {!order.length && <p className="muted">Not set: Proxmox picks the order.</p>}{bootable.length > 0 && <div className="row add"><span className="grow" /><Pick label="Add boot device" value="" options={[["", "Add…"], ...bootable.map((k): [string, string] => [k, k])]} onValue={(k) => k && setOrder([...order, k])} /></div>}</section>}
    <section><h3>Notes</h3><div className={mark("description")}><Input area aria-label="Notes" value={val("description")} onValue={one("description")} /></div></section>
    <section><h3>Other options</h3>{rest.map((k) => <label className={`row ${mark(k)}`} key={k}><b>{k}</b><Input aria-label={k} placeholder="Will be removed" value={val(k)} onValue={one(k)} /></label>)}
      <div className="row add"><input aria-label="New option" placeholder="option" value={extra.k} onChange={(e) => setExtra({ ...extra, k: e.target.value })} /><input className="grow" aria-label="New option value" placeholder="value" value={extra.v} onChange={(e) => setExtra({ ...extra, v: e.target.value })} /><button type="button" disabled={!/^[a-z][a-z0-9_-]*$/.test(extra.k) || !extra.v.trim() || now.has(extra.k)} onClick={() => { set({ [extra.k]: extra.v.trim() }); setExtra({ k: "", v: "" }); }}>Add option</button></div></section>
    {act?.what === "grow" && <GrowDisk r={r} d={act.d} run={run} onClose={() => setAct(undefined)} />}{act?.what === "move" && <MoveDisk r={r} d={act.d} run={run} onClose={() => setAct(undefined)} />}
  </div>;
}
