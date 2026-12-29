import { Channel, invoke as tauriInvoke, isTauri } from "@tauri-apps/api/core";

export type Trust = { mode: "system" } | { mode: "name" | "pin"; value: string };
export interface Cluster { id: string; name: string; url: string; token_id: string; trust: Trust }
export interface Probe { url: string; trust: Trust }
export interface Resource {
  id: string; type: "qemu" | "lxc" | "node" | "storage" | string; cluster: string;
  node?: string; vmid?: number; name?: string; status?: string; template?: number; tags?: string; pool?: string;
  cpu?: number; maxcpu?: number; mem?: number; maxmem?: number; disk?: number; maxdisk?: number; uptime?: number;
  storage?: string; plugintype?: string; content?: string; shared?: number; hastate?: string; lock?: string;
}
export interface Task { upid: string; cluster: string; node: string; type: string; id?: string; user: string; starttime: number; endtime?: number; status?: string }
export interface Snapshot { name: string; description?: string; snaptime?: number; parent?: string; vmstate?: number }

// `npm run dev` in a plain browser shows sample data; it is not in release builds.
export async function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (import.meta.env.DEV && !isTauri()) return (await import("./demo")).demo(cmd, args) as Promise<T>;
  return tauriInvoke<T>(cmd, args);
}
export interface Session { password?: string; send: (d: Uint8Array) => void; close: () => void }
/** Open a console on a guest or node. Data arrives in order; sends are queued so they stay in order too. */
export async function openConsole(r: Resource, onData: (d: ArrayBuffer) => void, onClosed: (why: string) => void): Promise<Session> {
  if (import.meta.env.DEV && !isTauri()) return (await import("./demo")).demoConsole(r, onData);
  const channel = new Channel<ArrayBuffer | { closed: string }>();
  channel.onmessage = (m) => (m instanceof ArrayBuffer ? onData(m) : onClosed(m.closed));
  const { id, password } = await tauriInvoke<{ id: number; password?: string }>("console_open", { cluster: r.cluster, node: r.node, kind: r.type, vmid: r.vmid, channel });
  let queue: Uint8Array[] = [], busy = false;
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const parts = queue;
      queue = [];
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) { all.set(p, at); at += p.length; }
      try { await tauriInvoke("console_send", all, { headers: { "console-id": String(id) } }); } catch { queue = []; }
    }
    busy = false;
  };
  return { password, send: (d) => { queue.push(d.slice()); pump(); }, close: () => { tauriInvoke("console_close", { id }).catch(() => {}); } };
}
/** The file is picked and read outside the web view; this only hears how far along it is. */
export async function uploadFile(at: Resource, content: string, onProgress: (p: { name: string; done: number }) => void): Promise<unknown> {
  if (import.meta.env.DEV && !isTauri()) return (await import("./demo")).demoUpload(at, content, onProgress);
  const progress = new Channel<{ name: string; done: number }>();
  progress.onmessage = onProgress;
  return tauriInvoke("upload", { cluster: at.cluster, node: at.node, storage: at.storage, content, progress });
}
export const get = <T,>(cluster: string, path: string) => invoke<T>("pve_get", { cluster, path });
export const guest = (r: Resource) => ({ cluster: r.cluster, node: r.node!, kind: r.type, vmid: r.vmid! });
export const guestPath = (r: Resource) => `/nodes/${r.node}/${r.type}/${r.vmid}`;
export const key = (r: Resource) => `${r.cluster}/${r.id}`;
export const isGuest = (r: Resource) => r.type === "qemu" || r.type === "lxc";

export const title = (r: Resource) => r.name ?? (r.type === "storage" ? r.storage! : r.type === "node" ? r.node! : String(r.vmid));
export const running = (r: Resource) => r.status === "running" || r.status === "online";
export const frac = (a?: number, b?: number) => (a && b ? a / b : 0);

export const bytes = (n?: number) => {
  if (!n) return "0";
  const i = Math.min(5, Math.floor(Math.log2(n) / 10));
  return `${(n / 1024 ** i).toFixed(i > 1 ? 1 : 0)} ${["B", "KiB", "MiB", "GiB", "TiB", "PiB"][i]}`;
};
export const duration = (s?: number) => {
  if (!s) return "–";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${Math.floor(s % 60)}s` : `${Math.floor(s)}s`;
};
export const when = (t?: number) => (t ? new Date(t * 1000).toLocaleString() : "–");
