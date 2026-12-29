import { useContext, useEffect, useState } from "react";
import { get, invoke, running, type Resource } from "./api";
import { OS } from "./ConfigForm";
import { Check, Choose, fileText, follow, FormDialog, newDisk, same, Text, useBridges, useFiles, useFormats, useStores } from "./fields";
import { useApi } from "./hooks";
import { Needs, type Run } from "./ui";
import { Everything } from "./Volumes";

const NAME = "[A-Za-z0-9]([A-Za-z0-9.\\-]*[A-Za-z0-9])?";
const VM = { ostype: "l26", iso: "", drivers: "", uefi: false, tpm: false, q35: false, agent: true, bus: "scsi", gb: "32", cores: "2", sockets: "1", cpu: "x86-64-v2-AES", memory: "2048", model: "virtio", firewall: true };
const CT = { template: "", password: "", keys: "", unprivileged: true, nesting: true, gb: "8", cores: "1", memory: "512", swap: "512", ip: "dhcp", gw: "", ip6: "", firewall: true };
type Net = { bridge: string; tag: string };

export function vmOptions(f: typeof VM, name: string, net: Net, store: string, formats: string[]) {
  const disk = `${f.bus}0`, o: Record<string, string> = { ostype: f.ostype, cores: f.cores, sockets: f.sockets, cpu: f.cpu, memory: f.memory, scsihw: "virtio-scsi-single", agent: f.agent ? "1" : "0", boot: `order=${[disk, ...(f.iso ? ["ide2"] : []), ...(net.bridge ? ["net0"] : [])].join(";")}` };
  if (name) o.name = name;
  o[disk] = `${newDisk(store, f.gb, formats)}${f.bus === "scsi" || f.bus === "virtio" ? ",iothread=1" : ""}`;
  o.ide2 = f.iso ? `${f.iso},media=cdrom` : "none,media=cdrom";
  if (f.drivers) o.ide0 = `${f.drivers},media=cdrom`;
  if (f.q35) o.machine = "q35";
  if (f.uefi) { o.bios = "ovmf"; o.efidisk0 = `${newDisk(store, 1, formats)},efitype=4m,pre-enrolled-keys=1`; }
  if (f.tpm) o.tpmstate0 = `${store}:1,version=v2.0`;
  if (net.bridge) o.net0 = `${f.model},bridge=${net.bridge}${net.tag ? `,tag=${net.tag}` : ""}${f.firewall ? ",firewall=1" : ""}`;
  return o;
}
export function ctOptions(f: typeof CT, name: string, net: Net, store: string) {
  const o: Record<string, string> = { cores: f.cores, memory: f.memory, swap: f.swap, unprivileged: f.unprivileged ? "1" : "0", rootfs: `${store}:${f.gb}` };
  if (name) o.hostname = name;
  if (f.nesting) o.features = "nesting=1";
  if (f.password) o.password = f.password;
  if (f.keys.trim()) o["ssh-public-keys"] = f.keys.trim();
  if (net.bridge) o.net0 = `name=eth0,bridge=${net.bridge}${net.tag ? `,tag=${net.tag}` : ""}${f.firewall ? ",firewall=1" : ""}${f.ip ? `,ip=${f.ip}` : ""}${f.gw ? `,gw=${f.gw}` : ""}${f.ip6 ? `,ip6=${f.ip6}` : ""}`;
  return o;
}

export function CreateGuest({ at, kind, run, onClose }: { at: Resource; kind: "qemu" | "lxc"; run: Run; onClose: () => void }) {
  const isVm = kind === "qemu", cluster = at.cluster, all = useContext(Everything);
  const nodes = all.filter((x) => x.type === "node" && x.cluster === cluster && running(x)).map((x) => x.node!).sort();
  const [node, setNode] = useState(at.node!), [id, setId] = useState(""), [name, setName] = useState(""), [pool, setPool] = useState(""), [start, setStart] = useState(false), [error, setError] = useState("");
  const [vm, setVm] = useState(VM), [ct, setCt] = useState(CT), [picked, setPicked] = useState({ store: "", bridge: "", tag: "" });
  const v = (x: Partial<typeof VM>) => setVm((p) => ({ ...p, ...x })), c = (x: Partial<typeof CT>) => setCt((p) => ({ ...p, ...x })), pick = (x: Partial<typeof picked>) => setPicked((p) => ({ ...p, ...x }));
  useEffect(() => { get<string | number>(cluster, "/cluster/nextid").then((n) => setId(String(n)), (e) => setError(String(e))); }, [cluster]);
  const { data: pools } = useApi<{ poolid: string }[]>(cluster, "/pools", 300000);
  const stores = useStores(cluster, node, isVm ? "images" : "rootdir"), bridges = useBridges(cluster, node), files = useFiles(cluster, node, isVm ? "iso" : "vztmpl"), formats = useFormats(cluster, node);
  const store = stores.includes(picked.store) ? picked.store : stores[0] ?? "", bridge = picked.bridge === "none" ? "" : bridges.includes(picked.bridge) ? picked.bridge : bridges[0] ?? "";
  // What Windows can install on without extra drivers, and what Windows 11 insists on.
  const system = (ostype: string) => { const win = ostype.startsWith("win"), w11 = ostype === "win11"; v({ ostype, bus: win ? "sata" : "scsi", model: win ? "e1000e" : "virtio", uefi: w11, tpm: w11, q35: w11, agent: !win, drivers: "", ...(win && Number(vm.memory) < 4096 ? { memory: "4096" } : {}) }); };
  const template = files.includes(ct.template) ? ct.template : "", net = { bridge, tag: picked.tag }, f = isVm ? vm : ct;
  const job = () => invoke("guest_create", { cluster, node, kind, vmid: Number(id), pool, start, template, options: isVm ? vmOptions(vm, name, net, store, formats(store)) : ctOptions(ct, name, net, store) });
  const size = (x: { cores?: string; memory?: string; gb?: string }) => (isVm ? v(x) : c(x));
  return <FormDialog wide title={isVm ? "Create VM" : "Create container"} ok="Create" onClose={onClose} job={job} disabled={!store || (!isVm && !template)} done={follow(run, "create", { id: `${kind}/${id}`, type: kind, cluster, node, vmid: Number(id), name: name || undefined })}>
    {error && <p className="error">{error}</p>}
    <div className="fields"><Choose label="Node" value={node} options={same(nodes)} onValue={setNode} /><Text label="ID" type="number" min={100} max={999999999} required value={id} onValue={setId} /><Text label={isVm ? "Name" : "Hostname"} pattern={NAME} title="Letters, digits, dots and dashes" value={name} onValue={setName} autoFocus />
      <Choose label="Resource pool" value={pool} options={[["", "None"], ...same((Array.isArray(pools) ? pools : []).map((p) => p.poolid))]} onValue={setPool} /></div>
    {isVm ? <><h3>System</h3><div className="fields"><Choose label="Guest system" value={vm.ostype} options={Object.entries(OS)} onValue={system} /><Choose label="Install from" value={vm.iso} options={[["", "Nothing (empty drive)"], ...files.map((x): [string, string] => [x, fileText(x)])]} onValue={(iso) => v({ iso })} />
      {vm.ostype.startsWith("win") && <Choose label="Second disc, for drivers" value={vm.drivers} options={[["", "None"], ...files.map((x): [string, string] => [x, fileText(x)])]} onValue={(drivers) => v({ drivers })} />}</div>
      {vm.ostype.startsWith("win") && <p className="muted">The disk and network types chosen work without extra drivers. VirtIO is faster, but Windows needs the virtio-win disc during setup.</p>}
      <div className="flags"><Check on={vm.uefi} onValue={(uefi) => v({ uefi })}>UEFI</Check><Check on={vm.tpm} onValue={(tpm) => v({ tpm })}>TPM 2.0</Check><Check on={vm.q35} onValue={(q35) => v({ q35 })}>q35 machine</Check><Check on={vm.agent} onValue={(agent) => v({ agent })}>Will run the QEMU guest agent</Check></div></>
      : <><h3>System</h3><div className="fields"><Choose label="Template" required value={template} options={files.map((x): [string, string] => [x, fileText(x)])} onValue={(t) => c({ template: t })} /><Text label="Root password" type="password" value={ct.password} onValue={(password) => c({ password })} /></div>
        {!files.length && <p className="muted">No container templates on {node}. Download one first, from a storage that holds them.</p>}
        <label>SSH public keys for root<textarea aria-label="SSH public keys for root" rows={2} spellCheck={false} placeholder="ssh-ed25519 …" value={ct.keys} onChange={(e) => c({ keys: e.target.value })} /></label>
        {!ct.password && !ct.keys.trim() && <p className="muted">Without a password or a key, nobody can log in from the console.</p>}
        <div className="flags"><Check on={ct.unprivileged} onValue={(unprivileged) => c({ unprivileged })}>Unprivileged (safer)</Check><Check on={ct.nesting} onValue={(nesting) => c({ nesting })}>Nesting, needed by recent systemd</Check></div></>}
    <h3>Disk, processor and memory</h3><div className="fields"><Choose label="Storage" value={store} options={same(stores)} onValue={(s) => pick({ store: s })} /><Text label="Disk size (GiB)" type="number" min={1} required value={f.gb} onValue={(gb) => size({ gb })} />
      {isVm && <Choose label="Disk type" value={vm.bus} options={[["scsi", "VirtIO SCSI"], ["virtio", "VirtIO Block"], ["sata", "SATA"], ["ide", "IDE"]]} onValue={(bus) => v({ bus })} />}
      {isVm && <Text label="Sockets" type="number" min={1} required value={vm.sockets} onValue={(sockets) => v({ sockets })} />}<Text label={isVm ? "Cores per socket" : "Cores"} type="number" min={1} required value={f.cores} onValue={(cores) => size({ cores })} />
      {isVm && <Choose label="Processor type" value={vm.cpu} options={same(["x86-64-v2-AES", "x86-64-v3", "x86-64-v4", "host", "kvm64"])} onValue={(cpu) => v({ cpu })} />}<Text label="Memory (MiB)" type="number" min={16} required value={f.memory} onValue={(memory) => size({ memory })} />
      {!isVm && <Text label="Swap (MiB)" type="number" min={0} required value={ct.swap} onValue={(swap) => c({ swap })} />}</div>
    <h3>Network</h3><div className="fields"><Choose label="Bridge" value={bridge || "none"} options={[...same(bridges), ["none", "No network"]]} onValue={(b) => pick({ bridge: b })} /><Text label="VLAN" type="number" min={1} max={4094} placeholder="none" value={picked.tag} onValue={(tag) => pick({ tag })} />
      {isVm ? <Choose label="Card" value={vm.model} options={[["virtio", "VirtIO"], ["e1000e", "Intel E1000E"], ["e1000", "Intel E1000"], ["rtl8139", "Realtek RTL8139"]]} onValue={(model) => v({ model })} /> : <><Text label="IPv4" placeholder="dhcp or 10.0.0.5/24" value={ct.ip} onValue={(ip) => c({ ip: ip.trim() })} /><Text label="IPv4 gateway" value={ct.gw} onValue={(gw) => c({ gw: gw.trim() })} /><Text label="IPv6" placeholder="auto, dhcp or address/64" value={ct.ip6} onValue={(ip6) => c({ ip6: ip6.trim() })} /></>}</div>
    <div className="flags"><Check on={f.firewall} onValue={(firewall) => (isVm ? v({ firewall }) : c({ firewall }))}>Firewall</Check><Check on={start} onValue={setStart}>Start it when created</Check></div>
    <Needs cluster={cluster} path={pool ? `/pool/${pool}` : `/vms/${id || 100}`} priv="VM.Allocate" why="Proxmox will refuse to create guests." />
    {store && <Needs cluster={cluster} path={`/storage/${store}`} priv="Datastore.AllocateSpace" why="Proxmox will refuse to create the disk." />}
    {bridge && <Needs cluster={cluster} path="/sdn/zones/localnetwork" priv="SDN.Use" why="Proxmox will probably refuse the network card." />}
  </FormDialog>;
}
