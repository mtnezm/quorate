import { useState } from "react";
import { guestPath, invoke, isGuest, title, type Resource } from "./api";
import { Check, Choose, FormDialog, Pick, same, Text } from "./fields";
import { useApi } from "./hooks";
import { Table, type Col } from "./Table";
import { Needs, Status, type Run } from "./ui";

type Any = Record<string, string | number | undefined>;
type Scope = { at: "cluster" } | { at: "group"; group: string } | { at: "node"; node: string } | { at: "guest"; node: string; kind: string; vmid: number };
/** Where a list lives: what to call it, how to read it, and how to tell the backend. */
interface At { c: string; scope: Scope; base: string; r: Resource; run: Run; rev: number }
const arr = (x: unknown) => (Array.isArray(x) ? (x as Any[]) : []), str = (x: unknown) => String(x ?? ""), yes = (v: unknown, or = false) => (v == null ? or : Number(v) > 0);
const s = (name: string, k: string): Col<Any> => ({ name, value: (r) => r[k] ?? "" });
const stop = { onClick: (e: { stopPropagation: () => void }) => e.stopPropagation() };
const refresh = ({ run, r }: At, label: string) => () => run(label, r, () => Promise.resolve(null));
const LEVELS = ["nolog", "emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"];

// ---- Rules
const PORTS = ["tcp", "udp", "sctp", "dccp", "udplite"], DIRECTIONS: Record<string, string> = { in: "In", out: "Out", forward: "Forward", group: "Security group" };
const what = (r: Any) => (r.type === "group" ? "" : r.macro ? str(r.macro) : r.proto ? `${str(r.proto).toUpperCase()}${r.dport ? ` ${r.dport}` : ""}${r["icmp-type"] ? ` ${r["icmp-type"]}` : ""}${r.sport ? ` from port ${r.sport}` : ""}` : "anything");

function RuleForm({ at, rule: r, group, onClose }: { at: At; rule?: Any; group?: boolean; onClose: () => void }) {
  const { c, scope } = at, guest = scope.at === "guest", inGroup = scope.at === "group";
  const macros = arr(useApi(c, "/cluster/firewall/macros", 3600000).data), groups = arr(useApi(c, "/cluster/firewall/groups", 60000).data), refs = arr(useApi(c, `${guest ? at.base : "/cluster/firewall"}/refs`, 60000).data);
  const [f, setF] = useState(() => Object.fromEntries(Object.entries({ type: group ? "group" : "in", action: group ? "" : "ACCEPT", macro: "", proto: "", source: "", sport: "", dest: "", dport: "", "icmp-type": "", iface: "", log: "", comment: "" }).map(([k, v]) => [k, r ? str(r[k]) : v])) as Record<string, string>);
  const [enabled, setEnabled] = useState(r ? yes(r.enable) : true), set = (k: string) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const isGroup = f.type === "group", icmp = /icmp/.test(f.proto), ports = !f.macro && PORTS.includes(f.proto);
  const job = () => {
    const now: Record<string, string> = isGroup ? { type: "group", action: f.action, iface: f.iface, comment: f.comment } : { ...f, proto: f.macro ? "" : f.proto, dport: ports ? f.dport : "", sport: ports ? f.sport : "", "icmp-type": icmp && !f.macro ? f["icmp-type"] : "", iface: f.type === "forward" ? "" : f.iface };
    for (const k in now) now[k] = now[k].trim();
    return invoke("fw_rule_save", { cluster: c, scope, pos: r?.pos ?? null, digest: str(r?.digest), set: { ...Object.fromEntries(Object.entries(now).filter(([, v]) => v)), enable: enabled ? "1" : "0" }, delete: r ? Object.keys(f).filter((k) => !now[k] && r[k] != null) : [] });
  };
  const address = (k: "source" | "dest", label: string) => <div><Text label={label} placeholder="anywhere" value={f[k]} onValue={set(k)} />{refs.length > 0 && <Pick label={`${label}: use a set or alias`} value="" options={[["", "Use a set or alias…"], ...refs.map((x): [string, string] => { const n = str(x.name), v = `${x.type === "ipset" ? "+" : ""}${x.scope ? `${x.scope}/` : ""}${n}`; return [v, `${x.type === "ipset" ? "IP set" : "Alias"} ${n}${x.scope === "dc" ? " (cluster)" : ""}`]; })]} onValue={(v) => v && set(k)(v)} />}</div>;
  return <FormDialog wide title={r ? `Edit rule ${r.pos}` : isGroup ? "Use a security group" : "New rule"} ok={r ? "Save" : "Add"} onClose={onClose} job={job} done={refresh(at, "save rule")} disabled={isGroup && !f.action}>
    {isGroup ? <div className="fields"><Choose label="Security group" value={f.action} options={groups.map((g): [string, string] => [str(g.group), `${g.group}${g.comment ? ` – ${g.comment}` : ""}`])} onValue={set("action")} /><Text label="Interface" placeholder={guest ? "all, or net0" : "all, or vmbr0"} value={f.iface} onValue={set("iface")} /></div> : <>
      <div className="fields"><Choose label="Direction" value={f.type} options={(guest ? ["in", "out"] : ["in", "out", "forward"]).map((x): [string, string] => [x, DIRECTIONS[x]])} onValue={(type) => setF((p) => ({ ...p, type, action: type === "forward" && p.action === "REJECT" ? "DROP" : p.action }))} />
        <Choose label="Action" value={f.action} options={[["ACCEPT", "Accept"], ["DROP", "Drop silently"], ...(f.type === "forward" ? [] : [["REJECT", "Reject with an answer"] as [string, string]])]} onValue={set("action")} />
        <Choose label="Service" value={f.macro} options={[["", "Choose by protocol"], ...macros.map((m): [string, string] => [str(m.macro), str(m.macro)])]} onValue={set("macro")} />
        {!inGroup && f.type !== "forward" && <Text label="Interface" placeholder={guest ? "all, or net0" : "all, or vmbr0"} value={f.iface} onValue={set("iface")} />}</div>
      {f.macro ? <p className="muted">{str(macros.find((m) => m.macro === f.macro)?.descr)}</p> : <div className="fields"><Choose label="Protocol" value={f.proto} options={[["", "Any"], ["tcp", "TCP"], ["udp", "UDP"], ["icmp", "ICMP"], ["ipv6-icmp", "ICMPv6"], ...same(["sctp", "gre", "esp", "ah", "ipv6", "vrrp", "ospf", "igmp"])]} onValue={set("proto")} />
        {ports && <><Text label="To port" placeholder="any; 22, 80,443 or 8000:8010" value={f.dport} onValue={set("dport")} /><Text label="From port" placeholder="usually left empty" value={f.sport} onValue={set("sport")} /></>}{icmp && <Text label="ICMP type" placeholder="any; echo-request" value={f["icmp-type"]} onValue={set("icmp-type")} />}</div>}
      <div className="pair">{address("source", "From")}{address("dest", "To")}</div><p className="muted">Addresses can be one IP, a network such as 10.0.0.0/24, a range such as 10.0.0.5-10.0.0.9, or several with commas.</p>
      <Choose label="Log matches" value={f.log || "nolog"} options={LEVELS.map((x): [string, string] => [x, x === "nolog" ? "No" : `Yes, as ${x}`])} onValue={set("log")} /></>}
    <Text label="Comment" value={f.comment} onValue={set("comment")} /><Check on={enabled} onValue={setEnabled}>Enabled</Check>{!r && <p className="muted">New rules go first in the list. The first rule that matches decides.</p>}</FormDialog>;
}

function Rules({ at, empty }: { at: At; empty: string }) {
  const { c, scope, run, r, rev } = at, inGroup = scope.at === "group", { data, error } = useApi<Any[]>(c, inGroup ? at.base : `${at.base}/rules`, 10000, rev), [edit, setEdit] = useState<Any | "new" | "group">();
  const groups = arr(useApi(c, "/cluster/firewall/groups", 60000).data), rows = arr(data), args = (x: Any) => ({ cluster: c, scope, pos: Number(x.pos), digest: str(x.digest) });
  const move = (x: Any, by: number) => run("move rule", r, () => invoke("fw_rule_move", { ...args(x), to: Number(x.pos) + by }));
  const says = (x: Any) => (x.type === "group" ? `security group ${x.action}` : `${x.action} ${x.type}, ${what(x)}`);
  const cols: Col<Any>[] = [{ name: "#", value: (x) => Number(x.pos) }, { name: "On", value: (x) => (yes(x.enable) ? 0 : 1), cell: (x) => <span {...stop}><input type="checkbox" aria-label={`Rule ${x.pos} enabled`} checked={yes(x.enable)} onChange={() => run(yes(x.enable) ? "disable rule" : "enable rule", r, () => invoke("fw_rule_save", { ...args(x), set: { enable: yes(x.enable) ? "0" : "1" }, delete: [] }))} /></span> },
    { name: "Direction", value: (x) => DIRECTIONS[str(x.type)] ?? str(x.type) }, { name: "Action", value: (x) => str(x.action), cell: (x) => (x.type === "group" ? <b>{x.action}</b> : <span className={`verdict ${x.action === "ACCEPT" ? "good" : "bad"}`}>{x.action}</span>) }, { name: "Service", value: what, cell: (x) => <>{what(x)}{x.errors && <small className="error">Ignored: {Object.values(x.errors as unknown as Record<string, string>).join(", ")}</small>}</> },
    { name: "From", value: (x) => x.source ?? (x.type === "group" ? "" : "anywhere") }, { name: "To", value: (x) => x.dest ?? (x.type === "group" ? "" : "anywhere") }, ...(inGroup ? [] : [s("Interface", "iface")]), s("Comment", "comment"),
    { name: "", value: () => 0, right: true, cell: (x) => <span className="rowact" {...stop}><button aria-label={`Move rule ${x.pos} up`} disabled={!Number(x.pos)} onClick={() => move(x, -1)}>↑</button><button aria-label={`Move rule ${x.pos} down`} disabled={Number(x.pos) >= rows.length - 1} onClick={() => move(x, 1)}>↓</button><button onClick={() => setEdit(x)}>Edit…</button><button className="danger" onClick={() => run("delete rule", r, () => invoke("fw_rule_delete", args(x)), `Rule ${x.pos}: ${says(x)}${x.source ? `, from ${x.source}` : ""}${x.dest ? `, to ${x.dest}` : ""}.`)}>Delete</button></span> }];
  return <><div className="inline"><button className="primary" onClick={() => setEdit("new")}>New rule…</button>{!inGroup && groups.length > 0 && <button onClick={() => setEdit("group")}>Use a security group…</button>}</div>{error && <p className="error pad">{error}</p>}
    {data ? <Table rows={rows} cols={cols} id={(x) => String(x.pos)} empty={empty} onOpen={setEdit} /> : !error && <div className="empty">Loading…</div>}
    {edit && <RuleForm at={at} rule={typeof edit === "string" ? undefined : edit} group={edit === "group"} onClose={() => setEdit(undefined)} />}</>;
}

// ---- Options
type Opt = [key: string, label: string, kind: "bool" | "policy" | "forward" | "log", standard: string];
const LOGS: Opt[] = [["log_level_in", "Log blocked incoming", "log", "nolog"], ["log_level_out", "Log blocked outgoing", "log", "nolog"]], POLICY: Opt[] = [["policy_in", "Other incoming traffic", "policy", "DROP"], ["policy_out", "Other outgoing traffic", "policy", "ACCEPT"]];
const OPTIONS: Record<string, Opt[]> = {
  cluster: [...POLICY, ["policy_forward", "Other forwarded traffic", "forward", "ACCEPT"], ["ebtables", "Filter below IP level (ebtables)", "bool", "1"]],
  node: [["enable", "Filter this node", "bool", "1"], ...LOGS, ["log_level_forward", "Log blocked forwarded", "log", "nolog"], ["nosmurfs", "Block smurf attacks", "bool", "1"], ["tcpflags", "Block impossible TCP flags", "bool", "0"], ["ndp", "Allow IPv6 neighbour discovery", "bool", "1"], ["nftables", "Use the newer nftables firewall", "bool", "0"]],
  guest: [["enable", "Filter this guest", "bool", "0"], ...POLICY, ...LOGS, ["dhcp", "Allow DHCP", "bool", "0"], ["ndp", "Allow IPv6 neighbour discovery", "bool", "1"], ["radv", "Allow sending router advertisements", "bool", "0"], ["macfilter", "Block other MAC addresses", "bool", "1"], ["ipfilter", "Block other IP addresses", "bool", "0"]],
};
const reads = (o: Opt, v: string) => (o[2] === "bool" ? (Number(v) ? "Yes" : "No") : o[2] === "log" ? (v === "nolog" ? "No" : `As ${v}`) : ({ ACCEPT: "Accept", DROP: "Drop", REJECT: "Reject" })[v] ?? v);
function Options({ at }: { at: At }) {
  const { data, error } = useApi<Any>(at.c, `${at.base}/options`, 15000, at.rev), [edits, setEdits] = useState<Record<string, string>>({}), list = OPTIONS[at.scope.at] ?? [], dirty = Object.keys(edits).filter((k) => edits[k] !== str(data?.[k]));
  const blocks = (at.scope.at === "guest" && edits.enable === "1" && (edits.policy_in ?? str(data?.policy_in) ?? "") !== "ACCEPT") || edits.policy_in === "DROP" || edits.policy_in === "REJECT";
  const save = () => at.run("save firewall options", at.r, async () => { const r = await invoke("fw_options", { cluster: at.c, scope: at.scope, digest: str(data?.digest), set: Object.fromEntries(dirty.filter((k) => edits[k]).map((k) => [k, edits[k]])), delete: dirty.filter((k) => !edits[k]) }); setEdits({}); return r; },
    blocks ? "New incoming connections that no rule accepts will be blocked." : at.scope.at === "cluster" || at.scope.at === "node" ? "This changes what can reach your nodes." : undefined);
  if (!data) return error ? <p className="error pad">{error}</p> : <div className="empty">Loading…</div>;
  return <form className="stack pad fwopts" onSubmit={(e) => { e.preventDefault(); save(); }}><div className="fields">{list.map((o) => { const [k, label, kind, standard] = o, choices = kind === "bool" ? ["1", "0"] : kind === "log" ? LEVELS : kind === "forward" ? ["ACCEPT", "DROP"] : ["ACCEPT", "DROP", "REJECT"]; return <Choose key={k} label={label} value={edits[k] ?? str(data[k])} options={[["", `Default (${reads(o, standard).toLowerCase()})`], ...choices.map((x): [string, string] => [x, reads(o, x)])]} onValue={(v) => setEdits((p) => ({ ...p, [k]: v }))} />; })}</div>
    <footer><button type="button" disabled={!dirty.length} onClick={() => setEdits({})}>Discard</button><button className="primary" disabled={!dirty.length}>{blocks || at.scope.at !== "guest" ? "Save…" : "Save"}</button></footer></form>;
}

// ---- Aliases, IP sets and security groups
const NAME = { pattern: "[A-Za-z][A-Za-z0-9_\\-]+", title: "Start with a letter; use letters, digits, - and _", required: true };
function ItemForm({ at, what: kind, set: inSet, now, onClose, onMade }: { at: At; what: "alias" | "ipset" | "group" | "entry"; set?: string; now?: Any; onClose: () => void; onMade?: (name: string) => void }) {
  const [f, setF] = useState({ name: str(now?.name), cidr: str(now?.cidr), comment: str(now?.comment) }), [not, setNot] = useState(false), put = (x: Partial<typeof f>) => setF((p) => ({ ...p, ...x })), cidr = kind === "alias" || kind === "entry";
  const heading = { alias: now ? `Edit alias ${now.name}` : "New alias", ipset: "New IP set", group: "New security group", entry: `Add to ${inSet}` }[kind];
  const job = () => invoke("fw_item_save", { cluster: at.c, scope: at.scope, what: kind, name: inSet ?? f.name, create: !now, set: { ...(cidr ? { cidr: f.cidr.trim() } : {}), ...(f.comment.trim() || now ? { comment: f.comment.trim() } : {}), ...(not ? { nomatch: "1" } : {}) } });
  return <FormDialog title={heading} ok={now ? "Save" : kind === "entry" ? "Add" : "Create"} onClose={onClose} job={job} done={() => { onMade?.(f.name); refresh(at, "save")(); }}>
    {kind !== "entry" && !now && <Text label="Name" autoFocus {...NAME} value={f.name} onValue={(name) => put({ name })} />}{cidr && <Text label="Address or network" required placeholder="10.0.0.5 or 10.0.0.0/24" value={f.cidr} onValue={(v) => put({ cidr: v })} />}
    <Text label="Comment" value={f.comment} onValue={(comment) => put({ comment })} />{kind === "entry" && <Check on={not} onValue={setNot}>Leave this out of the set, if a wider network includes it</Check>}</FormDialog>;
}
const remove = (at: At, kind: string, name: string, text: string, entry = "") => at.run(kind === "entry" ? `remove ${entry} from ${name}` : `delete ${{ alias: "alias", ipset: "IP set", group: "security group" }[kind]} ${name}`, at.r, () => invoke("fw_item_delete", { cluster: at.c, scope: at.scope, what: kind, name, entry }), text);
function Aliases({ at }: { at: At }) {
  const { data, error } = useApi<Any[]>(at.c, `${at.base}/aliases`, 15000, at.rev), [edit, setEdit] = useState<Any | "new">();
  return <><div className="inline"><button className="primary" onClick={() => setEdit("new")}>New alias…</button></div>{error && <p className="error pad">{error}</p>}{data && <Table rows={arr(data)} id={(x) => str(x.name)} empty="No aliases. They give an address a name to use in rules." onOpen={setEdit} cols={[s("Name", "name"), s("Address", "cidr"), s("Comment", "comment"), { name: "", value: () => 0, right: true, cell: (x) => <span className="rowact" {...stop}><button onClick={() => setEdit(x)}>Edit…</button><button className="danger" onClick={() => remove(at, "alias", str(x.name), "Rules that use this alias stop working, and are ignored.")}>Delete</button></span> }]} />}
    {edit && <ItemForm at={at} what="alias" now={edit === "new" ? undefined : edit} onClose={() => setEdit(undefined)} />}</>;
}
/** A list on the left and what the chosen one holds on the right. */
function Sets({ at, kind }: { at: At; kind: "ipset" | "group" }) {
  const isSet = kind === "ipset", path = `${at.base}/${isSet ? "ipset" : "groups"}`, { data, error } = useApi<Any[]>(at.c, path, 15000, at.rev), [sel, setSel] = useState(""), [form, setForm] = useState<"new" | "entry">();
  const list = arr(data).map((x) => ({ name: str(x.name ?? x.group), comment: str(x.comment) })).sort((a, b) => a.name.localeCompare(b.name)), one = list.find((x) => x.name === sel) ?? list[0];
  return <>{error && <p className="error pad">{error}</p>}<div className="inline">{list.length > 0 && <Pick label={isSet ? "IP set" : "Security group"} value={one.name} options={list.map((x): [string, string] => [x.name, `${x.name}${x.comment ? ` – ${x.comment}` : ""}`])} onValue={setSel} />}<button className={list.length ? "" : "primary"} onClick={() => setForm("new")}>{isSet ? "New IP set…" : "New security group…"}</button>
      {one && <button className="danger" onClick={() => remove(at, kind, one.name, isSet ? "It must be empty. Rules that use it stop working, and are ignored." : "It must be empty. Rules that use it stop working.")}>Delete {one.name}</button>}</div>
    {data && !one && <div className="empty">{isSet ? "No IP sets. They hold several addresses to use in rules." : "No security groups. They hold rules to share between guests and nodes."}</div>}
    {one && (isSet ? <Entries key={one.name} at={at} name={one.name} add={() => setForm("entry")} /> : <Rules key={one.name} at={{ ...at, scope: { at: "group", group: one.name }, base: `/cluster/firewall/groups/${one.name}`, r: { ...at.r, name: `security group ${one.name}` } }} empty="No rules in this group yet." />)}
    {form && <ItemForm at={at} what={form === "new" ? kind : "entry"} set={form === "entry" ? one?.name : undefined} onClose={() => setForm(undefined)} onMade={form === "new" ? setSel : undefined} />}</>;
}
function Entries({ at, name, add }: { at: At; name: string; add: () => void }) {
  const { data, error } = useApi<Any[]>(at.c, `${at.base}/ipset/${name}`, 15000, at.rev);
  return <><div className="inline"><button className="primary" onClick={add}>Add address…</button></div>{error && <p className="error pad">{error}</p>}{data && <Table rows={arr(data)} id={(x) => str(x.cidr)} empty="This set is empty, so rules that use it match nothing." cols={[{ name: "Address", value: (x) => str(x.cidr), cell: (x) => <>{x.cidr}{yes(x.nomatch) && <span className="muted"> left out</span>}</> }, s("Comment", "comment"), { name: "", value: () => 0, right: true, cell: (x) => <span className="rowact"><button className="danger" onClick={() => remove(at, "entry", name, "Rules that use this set change at once.", str(x.cidr))}>Remove</button></span> }]} />}</>;
}

// ---- Log
const SPANS: [string, string][] = [["3600", "Last hour"], ["86400", "Last day"], ["604800", "Last week"]], MOST = 5000;
function Log({ at }: { at: At }) {
  const [span, setSpan] = useState("3600"), [since, setSince] = useState(() => Math.floor(Date.now() / 1000) - 3600), go = (x: string) => { setSpan(x); setSince(Math.floor(Date.now() / 1000) - Number(x)); };
  const { data, error } = useApi<{ n: number; t: string }[]>(at.c, `${at.base}/log?since=${since}&limit=${MOST}`, 10000), lines = Array.isArray(data) ? data.map((l) => l.t).filter((t) => t && t !== "no content") : [];
  return <><div className="inline"><Pick label="Period" value={span} options={SPANS} onValue={go} /></div>{at.scope.at === "guest" ? <Needs cluster={at.c} path={`/vms/${at.r.vmid}`} priv="VM.Console" why="Proxmox won't show this log." /> : <Needs cluster={at.c} path={`/nodes/${at.r.node}`} priv="Sys.Syslog" why="Proxmox won't show this log." />}{error && <p className="error pad">{error}</p>}
    {lines.length >= MOST && <p className="muted pad">Too much to show: these are the first {MOST} lines of the period. Pick a shorter one.</p>}{data && (lines.length ? <pre className="journal">{lines.reverse().join("\n")}</pre> : <div className="empty">Nothing was logged. Turn logging on in Options, or in a rule.</div>)}</>;
}

// ---- Is it doing anything?
function TurnOn({ at, onClose }: { at: At; onClose: () => void }) {
  const rules = arr(useApi(at.c, "/cluster/firewall/rules", 60000).data).filter((r) => yes(r.enable) && r.type === "in" && r.action === "ACCEPT").length;
  return <FormDialog title={`Turn on the firewall of ${title(at.r)}`} ok="Turn on" danger onClose={onClose} job={() => invoke("fw_enable", { cluster: at.c })} done={refresh(at, "turn on firewall")}>
    <p>All nodes start filtering. New incoming connections to them are blocked unless a rule accepts them. The web interface, SSH and consoles stay open to the nodes' own local network.</p>
    <p>{rules ? `${rules} cluster rule${rules > 1 ? "s accept" : " accepts"} incoming traffic.` : <b>No cluster rule accepts incoming traffic yet.</b>} If you or anything else connects from another network, such as a VPN, add rules for that first.</p>
    <p className="muted">Quorate turns it on for a trial of one minute and checks that it can still connect. If it can't, Proxmox turns the firewall off again by itself. The check takes about 15 seconds, and only covers this computer.</p></FormDialog>;
}
function State({ at }: { at: At }) {
  const { c, scope, r, run, rev } = at, cl = useApi<Any>(c, "/cluster/firewall/options", 10000, rev), own = useApi<Any>(c, `${at.base}/options`, 10000, rev).data, conf = useApi<Any>(c, scope.at === "guest" ? `${guestPath(r)}/config` : "/pools", 30000, rev).data, [ask, setAsk] = useState(false);
  if (!cl.data) return cl.error ? <p className="muted pad">Quorate can't tell if the cluster's firewall is on: {cl.error}</p> : null;
  const on = yes(cl.data.enable);
  if (scope.at === "cluster") return <div className="inline"><Status s={on ? "active" : "inactive"} /><span>{on ? "The firewall is on. Guests are filtered only where it is also on for them." : "The firewall is off. No rules apply anywhere, guests included."}</span><span className="grow" />{on ? <button className="danger" onClick={() => run("turn off firewall", r, () => invoke("fw_options", { cluster: c, scope, digest: str(cl.data!.digest), set: { enable: "0" }, delete: [] }), "All nodes and guests of this cluster stop filtering at once.")}>Turn off…</button> : <button className="primary" onClick={() => setAsk(true)}>Turn on…</button>}{ask && <TurnOn at={at} onClose={() => setAsk(false)} />}</div>;
  if (!own) return null;
  const mine = yes(own.enable, scope.at === "node"), cards = Object.entries(conf ?? {}).filter(([k]) => scope.at === "guest" && /^net\d+$/.test(k)), open = cards.filter(([, v]) => !/(^|,)firewall=1/.test(str(v))).map(([k]) => k);
  const why = !on ? "the cluster's firewall is off. Turn it on in the cluster's Firewall tab." : !mine ? "it is off here. Turn it on under Options." : open.length && open.length === cards.length ? "no network card has its Firewall box ticked. Tick it in the Config tab." : "";
  return <div className="inline"><Status s={why ? "inactive" : "active"} /><span>{why ? `These rules do nothing: ${why}` : open.length ? `Filtering, except ${open.join(", ")}: the Firewall box is not ticked in the Config tab.` : "Filtering."}</span></div>;
}

const VIEWS = { cluster: ["Rules", "Security groups", "IP sets", "Aliases", "Options"], node: ["Rules", "Options", "Log"], guest: ["Rules", "IP sets", "Aliases", "Options", "Log"] };
export function Firewall({ c, name, r, run, rev }: { c: string; name: string; r?: Resource; run: Run; rev: number }) {
  const kind = !r ? "cluster" : isGuest(r) ? "guest" : "node", [view, setView] = useState("Rules");
  const at: At = { c, run, rev, r: r ?? { id: "firewall", type: "object", cluster: c, name }, base: !r ? "/cluster/firewall" : `${isGuest(r) ? guestPath(r) : `/nodes/${r.node}`}/firewall`, scope: !r ? { at: "cluster" } : isGuest(r) ? { at: "guest", node: r.node!, kind: r.type, vmid: r.vmid! } : { at: "node", node: r.node! } };
  return <><State at={at} /><div className="frames fwviews" role="group" aria-label="Firewall">{VIEWS[kind].map((v) => <button key={v} aria-pressed={v === view} onClick={() => setView(v)}>{v}</button>)}</div>
    {view !== "Log" && (kind === "guest" ? <Needs cluster={c} path={`/vms/${r!.vmid}`} priv="VM.Config.Network" why="You can see this firewall, but not change it." /> : <Needs cluster={c} path={r ? `/nodes/${r.node}` : "/"} at={r ? `/nodes/${r.node}` : "/"} priv="Sys.Modify" why="You can see this firewall, but not change it." />)}
    {view === "Rules" ? <Rules at={at} empty={kind === "cluster" ? "No rules for the cluster. These apply to every node, but not to guests." : kind === "node" ? "No rules for this node. The cluster's rules apply too." : "No rules for this guest."} /> : view === "Options" ? <Options at={at} /> : view === "Aliases" ? <Aliases at={at} /> : view === "Log" ? <Log at={at} /> : <Sets key={view} at={at} kind={view === "IP sets" ? "ipset" : "group"} />}</>;
}
