import type { Cluster, Resource, Session } from "./api";
const G = 1024 ** 3, now = () => Math.floor(Date.now() / 1000);
const clusters: Cluster[] = [
  { id: "a", name: "lab", url: "https://lab.example:8006", token_id: "demo@pve!quorate", trust: { mode: "system" } },
  { id: "b", name: "edge", url: "https://edge.example:8006", token_id: "demo@pve!quorate", trust: { mode: "system" } },
  { id: "c", name: "offline", url: "https://down.example:8006", token_id: "demo@pve!quorate", trust: { mode: "system" } },
];
const vm = (vmid: number, name: string, node: string, type: string, status: string, tags = "") => ({
  id: `${type}/${vmid}`, type, vmid, name, node, status, tags, maxcpu: 4, maxmem: 8 * G, maxdisk: 64 * G,
  ...(status === "running" ? { cpu: (vmid % 9) / 10, mem: (1 + (vmid % 7)) * G, uptime: vmid * 7919 } : {}),
});
const res: Record<string, any[]> = {
  a: [vm(100, "gateway", "n1", "qemu", "running", "infra;prod"), vm(101, "database", "n1", "qemu", "running", "prod"), vm(102, "build-runner", "n2", "qemu", "stopped"), vm(110, "dns", "n2", "lxc", "running", "infra"), { ...vm(900, "debian-template", "n1", "qemu", "stopped"), template: 1 }],
  b: [vm(100, "camera-nvr", "edge1", "qemu", "running"), vm(103, "mqtt", "edge1", "lxc", "stopped")],
};
for (const [c, ns] of [["a", ["n1", "n2"]], ["b", ["edge1"]]] as const) for (const n of ns) res[c].push(
  { id: `node/${n}`, type: "node", node: n, status: "online", cpu: 0.23, maxcpu: 32, mem: 70 * G, maxmem: 128 * G, disk: 20 * G, maxdisk: 100 * G, uptime: 4e6 },
  { id: `storage/${n}/local`, type: "storage", node: n, storage: "local", status: "available", plugintype: "dir", content: "iso,vztmpl,backup,images,rootdir", disk: 91 * G, maxdisk: 100 * G });
for (const n of ["n1", "n2"]) res.a.push({ id: `storage/${n}/nas`, type: "storage", node: n, storage: "nas", status: "available", plugintype: "nfs", shared: 1, content: "images,rootdir", disk: 10 * G, maxdisk: 900 * G });
const tasks: any[] = [{ upid: "UPID:n1:0:0:0:vzdump:101:demo@pve:", node: "n1", type: "vzdump", id: "101", user: "root@pam", starttime: now() - 4000, endtime: now() - 3700, status: "job errors" }];
const start = (a: any, type: string) => { const upid = `UPID:${a.node}:0:0:${Date.now()}:${type}:${a.vmid}:demo@pve:`; tasks.unshift({ upid, node: a.node, type, id: String(a.vmid), user: "demo@pve", starttime: now(), endtime: now() + 2, status: "OK" }); return upid; };
const snaps: any[] = [{ name: "pre-upgrade", description: "before 13.8", snaptime: now() - 90000 }, { name: "current" }];

const config: Record<string, unknown> = { digest: "d1", cores: 4, memory: "8192", name: "demo", description: "# Demo guest\n**Owner:** infra, see [wiki](https://wiki.example/demo)\n- first item\n<div align='center'><img src='https://tracker.example/x.png'><b>Helper</b> script</div>", net0: "virtio=BC:24:11:00:00:01,bridge=vmbr0", scsi0: "local-lvm:vm-disk-0,size=64G", unused0: "local-lvm:vm-disk-1", ostype: "l26", cpu: "x86-64-v2-AES,flags=+aes", ide2: "none,media=cdrom", boot: "order=scsi0;ide2;net0", agent: "1", tags: "", smbios1: "uuid=0000", scsihw: "virtio-scsi-single" };

const sent = (a: unknown) => { (globalThis as any).sent = a; }; // for tests/ui.mjs
const volumes: any[] = [{ volid: "local:backup/vzdump-qemu-100.vma.zst", content: "backup", subtype: "qemu", vmid: 100, size: 9e9, ctime: now() - 86400, notes: "gateway" }, { volid: "local:backup/vzdump-lxc-110.tar.zst", content: "backup", subtype: "lxc", vmid: 110, size: 4e8, ctime: now() - 90000, protected: 1 }, { volid: "local:iso/debian.iso", content: "iso", size: 7e8, ctime: now() - 9e6 }, { volid: "local:vztmpl/debian-13.tar.zst", content: "vztmpl", size: 1e8, ctime: now() - 8e6 }, { volid: "local:100/vm-100-disk-0.qcow2", content: "images", vmid: 100, size: 6e10 }];

const jobs: any[] = [{ id: "j1", schedule: "02:30", all: 1, exclude: "101", storage: "local", mode: "snapshot", "next-run": now() + 30000, comment: "nightly", "prune-backups": { "keep-last": "3" }, fleecing: "enabled=1" }];
const ha: any[] = [{ sid: "vm:100", state: "started", max_restart: 1, max_relocate: 1 }, { sid: "ct:110", state: "started", max_restart: 1, max_relocate: 1 }], rules: any[] = [{ rule: "ha-rule-a", type: "node-affinity", resources: "vm:100", nodes: "n1:2,n2", affinity: "positive", strict: 1 }];
const replicas: any[] = [{ id: "100-0", guest: 100, target: "n2", schedule: "*/15", type: "local" }];
export async function demoUpload(at: Resource, content: string, onProgress: (p: { name: string; done: number }) => void) {
  for (let i = 0; i <= 10; i++) { onProgress({ name: `sample.${content}`, done: i / 10 }); await new Promise((r) => setTimeout(r, 60)); }
  volumes.push({ volid: `${at.storage}:iso/sample.iso`, content, size: 1e9, ctime: now() }); return start({ node: at.node, vmid: "" }, "imgcopy");
}

const fw: Record<string, any> = {
  "/cluster/firewall": { options: { enable: 0, digest: "aa" }, rules: [{ type: "in", action: "ACCEPT", macro: "SSH", source: "dc/office", enable: 1, comment: "admins" }, { type: "in", action: "DROP", proto: "tcp", dport: "8006", enable: 0 }], aliases: [{ name: "office", cidr: "192.0.2.0/24", comment: "HQ" }], ipset: { blocked: [{ cidr: "198.51.100.0/24" }] }, groups: { web: [{ type: "in", action: "ACCEPT", macro: "HTTPS", enable: 1 }] } },
  "/nodes/n1/firewall": { options: { digest: "aa" }, rules: [] },
  "/nodes/n1/qemu/100/firewall": { options: { enable: 1, digest: "aa" }, rules: [{ type: "group", action: "web", enable: 1 }, { type: "in", action: "ACCEPT", proto: "udp", dport: "51820", enable: 1, comment: "VPN" }, { type: "in", action: "REJECT", source: "+dc/blocked", enable: 1, log: "info" }], aliases: [], ipset: {} },
};
const listed = (l: any[]) => l.map((x, pos) => ({ ...x, pos, digest: "ab" })), fwAt = (s: any) => (s.at === "node" ? `/nodes/${s.node}/firewall` : s.at === "guest" ? `/nodes/${s.node}/${s.kind}/${s.vmid}/firewall` : "/cluster/firewall");
const fwOf = (base: string) => (fw[base] ??= { options: { digest: "aa" }, rules: [], aliases: [], ipset: {} });
function fwGet(p: string) {
  const [, base, what, name] = p.split("?")[0].match(/^(.*\/firewall)\/(\w+)(?:\/(.+))?$/)!, f = fwOf(base);
  if (what === "macros") return [{ macro: "HTTPS", descr: "Hypertext Transfer Protocol (WWW) over SSL" }, { macro: "SSH", descr: "Secure shell traffic" }];
  if (what === "refs") return [{ type: "alias", name: "office", scope: "dc" }, { type: "ipset", name: "blocked", scope: "dc" }];
  if (what === "log") return [{ n: 1, t: "100 6 tap100i0-IN 29/Dec/2026:10:00:00 +0100 policy DROP: SRC=203.0.113.9 DST=10.0.0.5 PROTO=TCP DPT=23" }];
  if (what === "rules") return listed(f.rules);
  if (name) return what === "groups" ? listed(f.groups[name]) : f.ipset[name];
  return structuredClone(what === "ipset" || what === "groups" ? Object.keys(f[what] ?? {}).map((n) => ({ [what === "groups" ? "group" : "name"]: n, digest: "ab" })) : f[what]);
}
async function fwSet(cmd: string, a: any) {
  sent({ cmd, ...a });
  if (cmd === "fw_enable") { await new Promise((r) => setTimeout(r, 300)); fwOf("/cluster/firewall").options.enable = 1; return null; }
  const f = fwOf(fwAt(a.scope)), l = a.scope.at === "group" ? f.groups[a.scope.group] : f.rules, edit = (x: any) => { Object.assign(x, a.set); if ("enable" in a.set) x.enable = +a.set.enable; for (const d of a.delete) delete x[d]; };
  if (cmd === "fw_options") edit(f.options);
  if (cmd === "fw_rule_save") { if (a.pos === null) { const x = {}; edit(x); l.unshift(x); } else edit(l[a.pos]); }
  if (cmd === "fw_rule_move") l.splice(a.to, 0, l.splice(a.pos, 1)[0]);
  if (cmd === "fw_rule_delete") l.splice(a.pos, 1);
  if (cmd === "fw_item_save") { if (a.what === "entry") f.ipset[a.name].push({ ...a.set }); else if (a.what === "alias") { f.aliases = f.aliases.filter((x: any) => x.name !== a.name); f.aliases.push({ name: a.name, ...a.set }); } else f[a.what === "group" ? "groups" : "ipset"][a.name] = []; }
  if (cmd === "fw_item_delete") { if (a.what === "entry") f.ipset[a.name] = f.ipset[a.name].filter((x: any) => x.cidr !== a.entry); else if (a.what === "alias") f.aliases = f.aliases.filter((x: any) => x.name !== a.name); else { const s = f[a.what === "group" ? "groups" : "ipset"]; if (s[a.name].length) throw `500: '${a.name}' is not empty`; delete s[a.name]; } }
  return null;
}

/** A pretend shell: echoes what you type. */
export async function demoConsole(r: Resource, onData: (d: ArrayBuffer) => void): Promise<Session> {
  if (r.cluster === "b") throw "403: Permission check failed (/nodes/edge1, Sys.Console)";
  if (r.type === "qemu") throw "The demo has no graphical console";
  const out = (s: string) => onData(new TextEncoder().encode(s).buffer as ArrayBuffer);
  setTimeout(() => out(`Welcome to ${r.name ?? r.node}\r\n$ `), 30);
  return { send: (d) => { const s = new TextDecoder().decode(d), m = /^0:\d+:([^]*)$/.exec(s); if (m) out(m[1] === "\r" ? "\r\n$ " : m[1]); }, close: () => {} };
}

export async function demo(cmd: string, a: any): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 60));
  if (cmd === "list_clusters") return clusters;
  if (cmd === "probe") return { url: "https://" + a.url, trust: { mode: "name", value: "pve.example.org" } };
  if (cmd === "guest_power") { const g = res[a.cluster].find((r) => r.vmid === a.vmid); g.status = a.action === "stop" || a.action === "shutdown" ? "stopped" : "running"; return start(a, "qm" + a.action); }
  if (cmd === "guest_config") { sent(a); if (a.digest !== config.digest) throw "500: detected modified configuration"; Object.assign(config, a.set, { digest: String(Date.now()) }); for (const k of a.delete) delete config[k]; return null; }
  if (cmd === "guest_restore") { sent(a); if (!a.overwrite && res[a.cluster].some((r) => r.vmid === a.vmid)) throw `500: VM ${a.vmid} already exists`; if (!a.overwrite) res[a.cluster].push(vm(a.vmid, "restored", a.node, a.kind, "stopped")); return start(a, "qmrestore"); }
  if (["guest_create", "guest_template", "disk_grow", "disk_move", "object_save", "object_delete", "job_run", "replication_run", "template_download", "url_download"].includes(cmd)) {
    sent({ cmd, ...a });
    const list = ({ backup: jobs, resource: ha, rule: rules, replication: replicas } as Record<string, any[]>)[a.what], k = ({ resource: "sid", rule: "rule" } as Record<string, string>)[a.what] ?? "id";
    if (cmd === "object_delete") { list.splice(list.findIndex((x) => x[k] === a.id), 1); return null; }
    if (cmd === "object_save") { if (a.create) list.push({ [k]: a.id || "j2", ...(a.what === "replication" ? { guest: +a.id.split("-")[0] } : {}), ...a.set }); else { const x = list.find((x) => x[k] === a.id); Object.assign(x, a.set); for (const d of a.delete) delete x[d]; } return null; }
    if (cmd === "guest_create") { if (a.options.name === "refused") throw "403: Permission check failed"; res[a.cluster].push(vm(a.vmid, a.options.name ?? a.options.hostname, a.node, a.kind, "stopped")); return start(a, "qmcreate"); }
    return start(a, ({ guest_template: "qmtemplate", disk_grow: "resize", disk_move: "qmmove", job_run: "vzdump" } as Record<string, string>)[cmd] ?? "download");
  }
  if (cmd.startsWith("fw_")) return fwSet(cmd, a);
  if (cmd === "volume_protect") { volumes.find((v) => v.volid === a.volid)!.protected = a.on ? 1 : 0; return null; }
  if (cmd === "volume_delete") { volumes.splice(volumes.findIndex((v) => v.volid === a.volid), 1); return start({ ...a, vmid: "" }, "imgdel"); }
  if (cmd === "guest_backup") { sent(a); return start(a, "vzdump"); }
  if (cmd === "guest_delete") { sent(a); const l = res[a.cluster]; l.splice(l.findIndex((r) => r.vmid === a.vmid), 1); return start(a, "qmdestroy"); }
  if (cmd === "guest_clone") { sent(a); return start(a, "qmclone"); }
  if (cmd === "service_restart") return start({ ...a, vmid: a.service }, "srvrestart");
  if (cmd === "guest_migrate") return start(a, "qmigrate");
  if (cmd === "snapshot") { if (a.op === "create") snaps.unshift({ name: a.name, description: a.description, snaptime: now() }); if (a.op === "delete") snaps.splice(snaps.findIndex((s) => s.name === a.name), 1); return start(a, "qmsnapshot"); }
  if (cmd !== "pve_get") throw "Not available in the demo";
  if (a.cluster === "c") throw "Connection refused (os error 111)";
  const p: string = a.path;
  if (p === "/cluster/resources") return structuredClone(res[a.cluster]);
  if (p === "/cluster/tasks") return a.cluster === "a" ? tasks.map((t) => (t.endtime > now() ? { ...t, endtime: undefined, status: undefined } : t)) : [];
  if (p.includes("/rrddata")) return Array.from({ length: 60 }, (_, i) => ({ time: now() - (60 - i) * 60, cpu: 0.3 + 0.2 * Math.sin(i / 6), mem: (4 + Math.sin(i / 11)) * G, netin: 2e5 + 1e5 * Math.sin(i / 5), netout: 9e4 + 5e4 * Math.cos(i / 4), diskread: 5e4, diskwrite: 3e5 + 2e5 * Math.sin(i / 3), iowait: 0.02 + 0.015 * Math.sin(i / 4), maxmem: 8 * G, ...(p.includes("/qemu/") || p.includes("/lxc/") ? {} : { loadavg: 6 + 3 * Math.sin(i / 7), rootused: 20 * G, roottotal: 100 * G, swapused: 0.5 * G, swaptotal: 8 * G, pressurecpusome: 4 + 3 * Math.sin(i / 5), pressureiosome: 7 + 5 * Math.cos(i / 6), pressureiofull: 2 + Math.cos(i / 6), pressurememorysome: 0.2, pressurememoryfull: 0.1 }) }));
  if (p.includes("/vzdump/defaults")) return { "prune-backups": "keep-last=3,keep-weekly=2", "notes-template": "{{guestname}}\\n{{node}}" };
  if (p.endsWith("/snapshot")) return snaps;
  if (p.endsWith("/config")) return config;
  if (p.startsWith("/access/permissions")) return { [p.split("=")[1]]: a.cluster === "b" ? { "Datastore.Audit": 1 } : { "Datastore.AllocateSpace": 1, "VM.Backup": 1, "VM.Console": 1, "VM.Allocate": 1, "Sys.Console": 1, "Sys.Syslog": 1 } };
  if (p === "/cluster/status") return a.cluster === "a" ? [{ type: "cluster", quorate: 1, nodes: 2 }] : [];
  if (p === "/cluster/ha/status/current") return a.cluster === "b" ? { unexpected: true } : [];
  if (p === "/pools") return [{ poolid: "infra" }, { poolid: "work" }];
  if (p.includes("/feature")) return { hasFeature: 1, nodes: p.includes("/qemu/900/") ? ["n1"] : ["n1", "n2"] };
  if (/\/storage\?format/.test(p)) return ["local", "nas"].map((storage) => ({ storage, formats: { supported: ["qcow2", "raw", "vmdk"], default: "qcow2" } }));
  if (p === "/cluster/nextid") return "120";
  if (p.includes("/firewall/")) return fwGet(p);
  if (p === "/cluster/backup") return structuredClone(jobs);
  if (p === "/cluster/ha/resources") return structuredClone(ha);
  if (p === "/cluster/ha/rules") return structuredClone(rules);
  if (p === "/cluster/replication") return structuredClone(replicas);
  if (p.endsWith("/replication")) return p.includes("/n1/") ? [{ id: "100-0", last_sync: now() - 600, next_sync: now() + 300, duration: 12.5 }] : [];
  if (p.startsWith("/cluster/mapping/")) return p.endsWith("usb") ? [{ id: "zigbee" }] : [{ id: "gpu" }];
  if (p.endsWith("/aplinfo")) return [{ template: "debian-13-standard_13.1-2_amd64.tar.zst", package: "debian-13-standard", version: "13.1-2", headline: "Debian 13 Trixie", section: "system" }, { template: "alpine-3.22-default_amd64.tar.xz", package: "alpine-3.22-default", version: "20250617", headline: "Alpine 3.22", section: "system" }];
  if (p.endsWith("/services")) return [{ service: "pveproxy", name: "pveproxy", state: "running", desc: "PVE API Proxy Server", "unit-state": "enabled" }, { service: "chrony", name: "chrony", state: "dead", desc: "NTP client", "unit-state": "disabled" }];
  if (p.endsWith("/apt/update")) return [{ Package: "pve-manager", OldVersion: "9.3.1", Version: "9.3.2", Origin: "Proxmox", Title: "Proxmox Virtual Environment Management Tools" }];
  if (/\/network(\?|$)/.test(p)) return [{ iface: "vmbr0", type: "bridge", active: 1, cidr: "198.51.100.2/24", gateway: "198.51.100.1", bridge_ports: "eno1" }];
  if (p.endsWith("/disks/list")) return [{ devpath: "/dev/nvme0n1", model: "Example SSD", type: "nvme", size: 1e12, used: "LVM", health: "PASSED", wearout: 97 }];
  if (p.includes("/journal")) return ["s=ab12;i=1", "Dec 29 10:00:00 n1 systemd[1]: older line", "Dec 29 10:00:01 n1 systemd[1]: newer line", "s=ab12;i=2"];
  if (p.includes("network-get-interfaces")) return { result: [{ name: "lo", "ip-addresses": [{ "ip-address": "127.0.0.1" }] }, { name: "eth0", "ip-addresses": [{ "ip-address": "198.51.100.20" }] }] };
  if (p.includes("/storage/")) { const id = /vmid=(\d+)/.exec(p)?.[1]; const c = /content=(\w+)/.exec(p)?.[1]; return volumes.filter((v) => (!c || v.content === c) && (!id || String(v.vmid) === id)); }
  if (/^\/nodes\/[^/]+\/status$/.test(p)) return { pveversion: "pve-manager/9.3.1", "current-kernel": { release: "7.0.2-pve" }, cpuinfo: { model: "Example CPU", sockets: 1, cores: 16 }, loadavg: ["0.42", "0.40", "0.38"], swap: { used: 0, total: 8 * G } };
  if (/\/tasks\?/.test(p)) return tasks;
  if (p.includes("/status")) return { status: "stopped", exitstatus: "OK" };
  if (p.includes("/log")) return [{ n: 1, t: "starting task" }, { n: 2, t: "TASK OK" }];
  return [];
}
