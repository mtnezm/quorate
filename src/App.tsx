import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { invoke, uploadFile, isGuest, key, running, title, type Cluster, type Resource, type Task } from "./api";
import { Console } from "./Console";
import { AddCluster, Confirm, Palette, type Command } from "./Dialogs";
import { HaGuest, Ha, Jobs, Replication } from "./Cluster";
import { CreateGuest } from "./Create";
import { Dock } from "./Dock";
import { Firewall } from "./Firewall";
import { UploadBar, type Uploading } from "./Files";
import { BackupNow, cantDelete, DeleteGuest } from "./GuestDialogs";
import { Menu, menuAt, type At, type Item } from "./Menu";
import { actions, Clone, Config, Migrate, moreActions, power, RestorePoints, Summary } from "./Guest";
import { useCluster, type State } from "./hooks";
import { Table } from "./Table";
import { Tree } from "./Tree";
import { Guard, TokenIds, Status, taskCols, Tasks, useSaved, type LogRef, type Run } from "./ui";
import { Everything } from "./Volumes";
import { Disks, Guests, Journal, Network, NodeSummary, Overview, Services, Storage, Updates } from "./Views";

function Poller(p: { c: Cluster; onState: (id: string, s: State) => void; refresh: number }) { useCluster(p.c, p.onState, p.refresh); return null; }

const TABS: Record<string, string[]> = { fleet: ["Overview", "Guests", "Tasks"], cluster: ["Overview", "Guests", "Tasks", "Backup jobs", "Replication", "HA", "Firewall"], node: ["Summary", "Shell", "Guests", "Services", "Updates", "Disks", "Network", "Firewall", "System log", "Tasks"], storage: ["Contents"], guest: ["Summary", "Console", "Config", "Restore points", "Clone", "Migrate", "Replication", "Firewall", "Tasks"], template: ["Summary", "Config", "Restore points", "Clone", "Tasks"] };
const isConsole = (t: string) => t === "Console" || t === "Shell";

export default function App() {
  const [clusters, setClusters] = useState<Cluster[]>(), [states, setStates] = useState<Record<string, State>>({});
  const [sel, setSel] = useState(""), [tabs, setTabs] = useState<Record<string, string | undefined>>({}), [sessions, setSessions] = useState<string[]>([]);
  const [filter, setFilter] = useState(""), [log, setLog] = useState<LogRef>(), [rev, setRev] = useState(0), [error, setError] = useState("");
  const [modal, setModal] = useState<"add" | "palette">(), [confirm, setConfirm] = useState<{ title: string; text: string; ok: string; onOk: () => void }>();
  const [logOpen, setLogOpen] = useSaved("log-open", true), [menu, setMenu] = useState<{ at: At; k: string }>(), [ask, setAsk] = useState<{ what: "backup" | "delete" | "qemu" | "lxc" | "ha"; r: Resource }>(), [up, setUp] = useState<Uploading>();
  const openLog = useCallback((l: LogRef) => { setLog(l); setLogOpen(true); }, [setLogOpen]);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => { invoke<Cluster[]>("list_clusters").then(setClusters, (e) => { setClusters([]); setError(String(e)); }); }, []);
  const onState = useCallback((id: string, s: State) => setStates((p) => ({ ...p, [id]: s })), []);
  const bump = useCallback(() => setRev((n) => n + 1), []);
  const overlay = !!modal || !!confirm || !!ask || !!menu;
  // The web view's own menu (Reload, Back…) makes no sense here, except to copy and paste.
  useEffect(() => {
    const f = (e: globalThis.MouseEvent) => { if (!(e.target as HTMLElement).closest?.("input, textarea, .console") && !getSelection()?.toString()) e.preventDefault(); };
    addEventListener("contextmenu", f); return () => removeEventListener("contextmenu", f);
  }, []);
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (overlay || el.closest?.(".console")) return; // the console gets every key
      if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); if (!document.querySelector("dialog[open]")) history.go(e.key === "ArrowLeft" ? -1 : 1); }
      else if (e.ctrlKey && e.key.toLowerCase() === "k") { e.preventDefault(); setModal("palette"); }
      else if ((e.ctrlKey && e.key.toLowerCase() === "f") || (e.key === "/" && !el.matches?.("input, textarea, select"))) { e.preventDefault(); search.current?.focus(); }
    };
    addEventListener("keydown", f); return () => removeEventListener("keydown", f);
  }, [overlay]);

  const name = useCallback((id: string) => clusters?.find((c) => c.id === id)?.name ?? "", [clusters]);
  const all = useMemo(() => (clusters ?? []).flatMap((c) => states[c.id]?.resources ?? []), [clusters, states]);
  const byKey = useMemo(() => new Map(all.map((r) => [key(r), r])), [all]);
  const cluster = clusters?.find((c) => c.id === sel), r = byKey.get(sel);
  const type = cluster ? "cluster" : r ? (r.template ? "template" : isGuest(r) ? "guest" : r.type) : "fleet";
  const peers = r ? all.filter((n) => n.type === "node" && n.cluster === r.cluster && n.status === "online" && n.node !== r.node).map((n) => n.node!) : [];
  const list = (TABS[type] ?? TABS.fleet).filter((t) => !(type === "guest" && t === "Replication" && !peers.length)), tab = list.find((t) => t === tabs[sel]) ?? list[0];
  const scope = useMemo(() => (clusters ?? []).filter((c) => !cluster || c === cluster), [clusters, cluster]);

  const go = useCallback((k: string, t?: string) => { setSel(k); if (t) setTabs((p) => ({ ...p, [k]: t })); if (t && isConsole(t)) setSessions((s) => (s.includes(k) ? s : [...s, k])); }, []);
  const open = useCallback((k: string) => go(k), [go]);
  // Every place visited is a history entry. The web view maps the mouse's side buttons to back and forward.
  const chosen = tabs[sel];
  useEffect(() => {
    const at = history.state as { k: string; t?: string } | null;
    if (at?.k !== sel || at.t !== chosen) history[at ? "pushState" : "replaceState"]({ k: sel, t: chosen }, "");
  }, [sel, chosen]);
  useEffect(() => {
    const pop = (e: PopStateEvent) => { if (!e.state) return; const { k, t } = e.state; setMenu(undefined); setSel(k); setTabs((p) => ({ ...p, [k]: t })); };
    // Not from under an open dialog.
    const side = (e: globalThis.MouseEvent) => { if (e.button > 2 && document.querySelector("dialog[open]")) e.preventDefault(); };
    addEventListener("popstate", pop); addEventListener("mouseup", side);
    return () => { removeEventListener("popstate", pop); removeEventListener("mouseup", side); };
  }, []);
  const openConsole = useCallback((x: Resource) => go(key(x), x.type === "node" ? "Shell" : "Console"), [go]);
  const disconnect = (k: string) => { setSessions((s) => s.filter((x) => x !== k)); setTabs((p) => ({ ...p, [k]: "Summary" })); };

  // Closed for being idle. The tab stays where it was and offers to reconnect.
  const idle = (k: string) => setSessions((s) => s.filter((x) => x !== k));

  const run: Run = useCallback((label, x, job, danger) => {
    const what = `${label}: ${title(x)} (${[name(x.cluster), x.node !== title(x) && x.node, x.vmid].filter(Boolean).join(" / ")})`;
    const start = async () => {
      setError("");
      try { const upid = await job(); if (typeof upid === "string" && upid.startsWith("UPID:")) setLog({ cluster: x.cluster, node: upid.split(":")[1], upid, title: what }); }
      catch (e) { setError(`${what} failed. ${e}`); }
      bump();
    };
    if (danger) setConfirm({ title: `${what}?`, text: danger, ok: label, onOk: start }); else start();
  }, [name, bump]);

  const upload = (at: Resource, content: string) => { const to = at.storage!; setUp({ name: "", done: 0, to }); run("upload to", at, () => uploadFile(at, content, (p) => setUp({ ...p, to })).finally(() => setUp(undefined))); };

  const commands = useMemo<Command[]>(() => modal !== "palette" ? [] : [
    ...all.map((x) => ({ label: title(x), hint: `open · ${name(x.cluster)} / ${x.node}${x.vmid ? ` / ${x.vmid}` : ""}`, run: () => go(key(x)) })),
    ...all.filter((x) => !x.template && running(x) && (isGuest(x) || x.type === "node")).map((x) => ({ label: `${x.type === "node" ? "shell" : "console"} ${title(x)}`, hint: name(x.cluster), run: () => openConsole(x) })),
    ...all.filter((x) => x.type === "node" && running(x)).flatMap((x) => (["qemu", "lxc"] as const).map((what) => ({ label: `create ${what === "qemu" ? "VM" : "container"} on ${x.node}`, hint: name(x.cluster), run: () => setAsk({ what, r: x }) }))),
    ...all.flatMap((x) => [...actions(x), ...moreActions(x)].map((a) => ({ label: `${a} ${title(x)}`, hint: `${name(x.cluster)} / ${x.node} / ${x.vmid}`, run: () => power(run, x, a) }))),
    ...all.filter(isGuest).flatMap((x) => [{ label: `back up ${title(x)}`, hint: `${name(x.cluster)} / ${x.node} / ${x.vmid}`, run: () => setAsk({ what: "backup", r: x }) }, ...(cantDelete(x) ? [] : [{ label: `delete ${title(x)}`, hint: `${name(x.cluster)} / ${x.node} / ${x.vmid}`, run: () => setAsk({ what: "delete", r: x }) }])]),
    ...(clusters ?? []).map((c) => ({ label: c.name, hint: "cluster", run: () => go(c.id) })), { label: "Add cluster", hint: "settings", run: () => setModal("add") },
  ], [modal, all, clusters, name, run, go, openConsole]);

  if (!clusters) return null;
  const remove = (c: Cluster) => setConfirm({ title: `Remove ${c.name}?`, text: "Quorate forgets this cluster and deletes its token from your keyring. Nothing changes on the server.", ok: "Remove", onOk: () => invoke("remove_cluster", { id: c.id }).then(() => { setSel(""); setSessions((s) => s.filter((k) => !k.startsWith(`${c.id}/`))); setClusters((l) => l!.filter((x) => x.id !== c.id)); setStates(({ [c.id]: _, ...rest }) => rest); }, (e) => setError(String(e))) });
  const guests = all.filter((x) => isGuest(x) && scope.some((c) => c.id === x.cluster) && (!r || x.node === r.node && x.cluster === r.cluster));
  const tasks = scope.flatMap((c) => states[c.id]?.tasks ?? []);
  const everyTask = clusters.flatMap((c) => states[c.id]?.tasks ?? []);
  const storesOf = (g: Resource) => all.filter((x) => x.type === "storage" && x.cluster === g.cluster && x.node === g.node && x.content?.split(",").includes("backup"));
  const firstNode = (c: string) => all.filter((x) => x.type === "node" && x.cluster === c && running(x)).sort((a, b) => a.node!.localeCompare(b.node!))[0];
  const home = r?.type === "node" && running(r) ? r : cluster && firstNode(cluster.id);
  const onMenu = (k: string, e: MouseEvent) => setMenu({ at: menuAt(e), k });
  const items = (k: string): Item[] => {
    const x = byKey.get(k), c = clusters.find((c) => c.id === k), tabsFor = (l: string[]) => l.map((t) => ({ label: t, run: () => go(k, t) }));
    const create = (n?: Resource): Item[] => (n ? [{ label: "Create VM…", run: () => setAsk({ what: "qemu", r: n }) }, { label: "Create container…", run: () => setAsk({ what: "lxc", r: n }) }, null] : []);
    if (c) return [...create(firstNode(k)), ...tabsFor(TABS.cluster), null, { label: "Remove from Quorate…", danger: true, run: () => remove(c) }];
    if (!x) return [];
    if (x.type === "node") return [...(running(x) ? create(x) : []), ...tabsFor(TABS.node.filter((t) => t !== "Shell" || running(x)))];
    if (!isGuest(x)) return [{ label: "Open", run: () => go(k) }];
    const no = cantDelete(x);
    return [{ label: "Open", run: () => go(k) }, ...(running(x) ? [{ label: "Console", run: () => openConsole(x) }] : []), null,
      ...(x.template ? [] : [...[...actions(x), ...moreActions(x)].map((a) => ({ label: `${a[0].toUpperCase()}${a.slice(1)}${["start", "resume", "pause"].includes(a) ? "" : "…"}`, danger: a === "stop" || a === "reset", run: () => power(run, x, a) })), null]),
      { label: "Back up now…", disabled: storesOf(x).length ? undefined : `No storage on ${x.node} accepts backups`, run: () => setAsk({ what: "backup", r: x }) },
      ...tabsFor(TABS[x.template ? "template" : "guest"].filter((t) => ["Config", "Restore points", "Clone", "Migrate", "Firewall"].includes(t))),
      ...(x.template ? [] : [...(all.filter((n) => n.type === "node" && n.cluster === x.cluster).length > 1 ? [{ label: "High availability…", run: () => setAsk({ what: "ha", r: x }) }] : []),
        { label: "Convert to template…", disabled: no || undefined, run: () => run("convert to template", x, () => invoke("guest_template", { cluster: x.cluster, node: x.node, kind: x.type, vmid: x.vmid }), "A template can't be started, only cloned, and it can't be turned back into a normal guest. Any snapshots must be deleted first.") }]), null,
      { label: no ? `Delete (${no.toLowerCase()})` : "Delete…", danger: true, disabled: no || undefined, run: () => setAsk({ what: "delete", r: x }) }];
  };

  const panel = () => {
    if (tab === "Guests") return <Guests rows={guests} name={name} open={open} console={openConsole} run={run} onMenu={(x, e) => onMenu(key(x), e)} />;
    if (!r) switch (tab) {
      case "Overview": return <Overview clusters={scope} states={states} open={open} openLog={openLog} />;
      case "Tasks": return <Table<Task> rows={tasks} cols={taskCols(name)} id={(t) => t.cluster + t.upid} empty="No recent tasks." onOpen={(t) => openLog({ ...t, title: `${t.type} ${t.id ?? ""} (${name(t.cluster)})` })} />;
      case "Firewall": return <Firewall key={sel} c={sel} name={name(sel)} run={run} rev={rev} />;
      case "Backup jobs": return <Jobs c={sel} run={run} rev={rev} />;
      case "Replication": return <Replication c={sel} run={run} rev={rev} />;
      default: return <Ha c={sel} run={run} rev={rev} />;
    }
    switch (tab) {
      case "Summary": return r.type === "node" ? <NodeSummary r={r} /> : <Summary r={r} run={run} rev={rev} edit={() => go(sel, "Config")} />;
      case "Contents": return <Storage r={r} run={run} rev={rev} upload={upload} busy={!!up} />;
      case "Replication": return <Replication c={r.cluster} vmid={r.vmid} run={run} rev={rev} />;
      case "Firewall": return <Firewall key={sel} c={r.cluster} name="" r={r} run={run} rev={rev} />;
      case "Services": return <Services r={r} run={run} rev={rev} />;
      case "Updates": return <Updates r={r} />;
      case "Disks": return <Disks r={r} />;
      case "Network": return <Network r={r} />;
      case "System log": return <Journal r={r} />;
      case "Tasks": return <Tasks r={r} rev={rev} openLog={openLog} />;
      case "Config": return <Config r={r} run={run} rev={rev} />;
      case "Restore points": return <RestorePoints r={r} run={run} rev={rev} storages={storesOf(r).map((x) => x.storage!)} onBackup={() => setAsk({ what: "backup", r })} />;
      case "Clone": return <Clone r={r} run={run} />;
      case "Migrate": return <Migrate r={r} run={run} nodes={peers} />;
    }
    if (sessions.includes(sel)) return null;
    return running(r) ? <div className="empty"><p>This console was closed while you were elsewhere.</p><button className="primary" onClick={() => go(sel, tab)}>Reconnect</button></div> : <div className="empty"><p>{title(r)} is {r.status}.</p>{actions(r).includes("start") && <button className="primary" onClick={() => power(run, r, "start")}>Start it</button>}</div>;
  };
  // Consoles stay connected while hidden. Ones whose guest vanished from the list keep their last known resource.
  const live = sessions.flatMap((k) => { const x = byKey.get(k); return x ? [{ k, x }] : []; });
  return <TokenIds.Provider value={Object.fromEntries(clusters.map((c) => [c.id, c.token_id]))}><Everything.Provider value={all}><div className="app">
    {clusters.map((c) => <Poller key={c.id} c={c} onState={onState} refresh={rev} />)}
    <nav className="side"><Guard><Tree clusters={clusters} states={states} sel={r || cluster ? sel : ""} sessions={sessions} onOpen={open} onMenu={onMenu} filter={filter} setFilter={setFilter} search={search} /></Guard>
      <footer><button onClick={() => setModal("add")}>Add cluster</button><button onClick={() => setModal("palette")}>Commands <kbd>Ctrl K</kbd></button></footer></nav>
    <main>
      <header className="top"><div><h1>{r ? title(r) : cluster?.name ?? "All clusters"}</h1><small>{r ? <>{name(r.cluster)} / {r.node}{r.vmid ? ` / ${r.type === "qemu" ? "VM" : "CT"} ${r.vmid}` : ""}</> : cluster?.url ?? `${clusters.length} connected`}</small></div>
        {r && <Status s={r.template ? "template" : r.status ?? "unknown"} />}<span className="grow" />
        {r && actions(r).map((a) => <button key={a} className={`cap ${a === "stop" || a === "reset" ? "danger" : a === "start" || a === "resume" ? "primary" : ""}`} onClick={() => power(run, r, a)}>{a}</button>)}
        {r && isGuest(r) && !cantDelete(r) && <button className="danger" onClick={() => setAsk({ what: "delete", r })}>Delete…</button>}
        {home && <><button onClick={() => setAsk({ what: "qemu", r: home })}>Create VM…</button><button onClick={() => setAsk({ what: "lxc", r: home })}>Create container…</button></>}
        {cluster && <button className="danger" onClick={() => remove(cluster)}>Remove cluster</button>}</header>
      {clusters.length > 0 && <nav className="tabs" aria-label="Sections">{list.map((t) => <button key={t} aria-current={t === tab} onClick={() => go(r || cluster ? sel : "", isConsole(t) && !(r && running(r)) ? undefined : t)} disabled={isConsole(t) && !(r && running(r)) && !sessions.includes(sel)}>{t}</button>)}</nav>}
      {error && <div className="banner" role="alert">{error}<button aria-label="Dismiss" onClick={() => setError("")}>✕</button></div>}
      {(r || cluster) && scope.filter((c) => c.id === (r?.cluster ?? sel) && states[c.id]?.error).map((c) => <div className="banner" key={c.id}>{c.name}: {states[c.id].error}{states[c.id].resources.length > 0 && " (showing the last known data)"}</div>)}
      {up && <UploadBar u={up} />}
      <div className="work"><div className="panel" key={`${sel}|${tab}`}>{clusters.length ? <Guard>{panel()}</Guard> : <div className="empty"><p>Connect to a Proxmox VE cluster to get started.</p><button className="primary" onClick={() => setModal("add")}>Add cluster</button></div>}</div>
        {live.map(({ k, x }) => <Console key={k} r={x} visible={k === sel && isConsole(tab)} onDisconnect={() => disconnect(k)} onIdle={() => idle(k)} />)}</div>
      {clusters.length > 0 && <Dock log={log} tasks={everyTask} names={name} open={logOpen} setOpen={setLogOpen} openLog={openLog} closeLog={() => setLog(undefined)} run={run} onDone={bump} />}
    </main>
    {modal === "add" && <AddCluster onClose={() => setModal(undefined)} onAdded={(c) => { setClusters((l) => [...l!, c]); setModal(undefined); setSel(c.id); }} />}
    {modal === "palette" && <Palette commands={commands} onClose={() => setModal(undefined)} />}
    {menu && <Menu at={menu.at} title={title(byKey.get(menu.k) ?? { id: menu.k, type: "cluster", cluster: menu.k, name: name(menu.k) })} items={items(menu.k)} onClose={() => setMenu(undefined)} />}
    {ask?.what === "backup" && <BackupNow r={ask.r} stores={storesOf(ask.r)} run={run} onClose={() => setAsk(undefined)} />}
    {(ask?.what === "qemu" || ask?.what === "lxc") && <CreateGuest at={ask.r} kind={ask.what} run={run} onClose={() => setAsk(undefined)} />}
    {ask?.what === "ha" && <HaGuest c={ask.r.cluster} sid={`${ask.r.type === "qemu" ? "vm" : "ct"}:${ask.r.vmid}`} run={run} onClose={() => setAsk(undefined)} />}
    {ask?.what === "delete" && <DeleteGuest r={byKey.get(key(ask.r)) ?? ask.r} where={`${name(ask.r.cluster)} / ${ask.r.node}`} run={run} onClose={() => setAsk(undefined)} />}
    {confirm && <Confirm {...confirm} onClose={() => setConfirm(undefined)} />}
  </div></Everything.Provider></TokenIds.Provider>;
}
