import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Needs, useSaved } from "./ui";
import { openConsole, title, type Resource, type Session } from "./api";

/** Looks like an already open WebSocket to noVNC. Holds data back until noVNC is ready for it. */
class Pipe {
  binaryType = "arraybuffer"; protocol = "binary"; readyState = 1;
  onopen: unknown = null; onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null; onerror: unknown = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  session?: Session;
  private early: ArrayBuffer[] | null = [];
  push(d: ArrayBuffer) { if (this.early) this.early.push(d); else this.onmessage?.({ data: d }); }
  start() { const q = this.early ?? []; this.early = null; for (const d of q) this.onmessage?.({ data: d }); }
  send(d: ArrayBuffer | Uint8Array) { this.session?.send(d instanceof Uint8Array ? d : new Uint8Array(d)); }
  close() { this.session?.close(); this.ended("closed"); }
  ended(reason: string) { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code: 1000, reason, wasClean: true }); }
}

type Phase = { is: "connecting" | "open"; why?: string } | { is: "closed"; why: string };

/** Minutes a console may stay open unseen. For terminals, output counts as activity, so a running job is not cut off. */
const IDLE: [number, string][] = [[0, "Close when I leave"], [10, "Close after 10 idle minutes"], [60, "Close after 1 idle hour"], [-1, "Keep open"]];

export function Console({ r, visible, onDisconnect, onIdle }: { r: Resource; visible: boolean; onDisconnect: () => void; onIdle: () => void }) {
  const [idle, setIdle] = useSaved("console-idle", 10), used = useRef(Date.now()), leave = useRef(onIdle);
  leave.current = onIdle;
  useEffect(() => {
    if (visible) used.current = Date.now(); else if (idle === 0) leave.current();
    const t = setInterval(() => {
      if (visible && !document.hidden) used.current = Date.now();
      else if (idle > 0 && Date.now() - used.current > idle * 60000) leave.current();
    }, 5000);
    return () => clearInterval(t);
  }, [visible, idle]);
  const box = useRef<HTMLDivElement>(null), focus = useRef<() => void>(undefined), cad = useRef<() => void>(undefined);
  const [phase, setPhase] = useState<Phase>({ is: "connecting" }), [attempt, setAttempt] = useState(0);
  const graphical = r.type === "qemu";

  useEffect(() => {
    const el = box.current!;
    let gone = false, session: Session | undefined, cleanup = () => {};
    setPhase({ is: "connecting" });
    const closed = (why: string) => { if (!gone) setPhase({ is: "closed", why }); };

    const vnc = async () => {
      const pipe = new Pipe();
      const [{ default: RFB }, s] = await Promise.all([import("@novnc/novnc"), openConsole(r, (d) => pipe.push(d), (why) => { pipe.ended(why); closed(why); })]);
      session = pipe.session = s;
      if (gone) return s.close();
      const rfb = new RFB(el, pipe as unknown as WebSocket, { credentials: { username: "", password: s.password ?? "", target: "" }, shared: true });
      rfb.scaleViewport = true;
      rfb.background = "transparent";
      rfb.addEventListener("connect", () => { if (!gone) { setPhase({ is: "open" }); rfb.focus(); } });
      rfb.addEventListener("disconnect", () => closed("Disconnected"));
      rfb.addEventListener("securityfailure", (e: CustomEvent<{ reason?: string }>) => closed(e.detail.reason ?? "The console refused the password"));
      focus.current = () => rfb.focus();
      cad.current = () => rfb.sendCtrlAltDel();
      cleanup = () => { try { rfb.disconnect(); } catch { /* already closed */ } };
      pipe.start();
    };

    const terminal = async () => {
      const term = new Terminal({ cursorBlink: true, fontFamily: "ui-monospace, monospace", fontSize: 13, scrollback: 5000, theme: { background: "#0c1014", foreground: "#dfe5eb", cursor: "#f2a65a" } });
      const fit = new FitAddon(), enc = new TextEncoder();
      const put = (s: string) => session?.send(enc.encode(s));
      term.loadAddon(fit);
      term.open(el);
      const ro = new ResizeObserver(() => { if (el.clientWidth && el.clientHeight) fit.fit(); });
      ro.observe(el);
      // Without this, a full-screen program leaves its last frame behind on the next connection.
      const ping = setInterval(() => put("2"), 25000);
      cleanup = () => { clearInterval(ping); ro.disconnect(); term.dispose(); };
      term.attachCustomKeyEventHandler((e) => {
        if (!(e.ctrlKey && e.shiftKey && e.code === "KeyC")) return true;
        if (e.type === "keydown" && term.hasSelection()) navigator.clipboard.writeText(term.getSelection()).catch(() => {});
        e.preventDefault();
        return false;
      });
      term.onData((d) => put(`0:${enc.encode(d).length}:${d}`));
      term.onResize(({ cols, rows }) => put(`1:${cols}:${rows}:`));
      const s = await openConsole(r, (d) => { used.current = Date.now(); term.write(new Uint8Array(d)); }, closed);
      if (gone) return s.close();
      session = s;
      fit.fit();
      put(`1:${term.cols}:${term.rows}:`);
      focus.current = () => term.focus();
      setPhase({ is: "open" });
      term.focus();
    };

    (graphical ? vnc() : terminal()).catch((e) => closed(String(e)));
    return () => { gone = true; cleanup(); session?.close(); focus.current = cad.current = undefined; el.replaceChildren(); };
    // Status and usage change constantly; only identity should reconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.cluster, r.id, r.node, attempt]);

  useEffect(() => { if (visible) focus.current?.(); }, [visible]);
  return <section className="console" style={{ visibility: visible ? "visible" : "hidden" }} aria-label={`Console of ${title(r)}`} aria-hidden={!visible}>
    <header><span className={`dot ${phase.is === "open" ? "good" : phase.is === "closed" ? "bad" : ""}`} />{phase.is === "open" ? (r.type === "node" ? "Connected. Log in with a Linux account of this node, such as root" : "Connected") : phase.is === "connecting" ? "Connecting…" : phase.why}
      {phase.is === "closed" && <button className="primary" onClick={() => setAttempt((n) => n + 1)}>Reconnect</button>}
      <span className="grow" />{graphical && phase.is === "open" && <button onClick={() => { cad.current?.(); focus.current?.(); }}>Send Ctrl+Alt+Del</button>}<select aria-label="When this console is not on screen" title="When this console is not on screen" value={idle} onChange={(e) => setIdle(Number(e.target.value))}>{IDLE.map(([m, t]) => <option key={m} value={m}>{t}</option>)}</select><button onClick={onDisconnect}>Disconnect</button></header>
    {phase.is === "closed" && <Needs cluster={r.cluster} path={r.type === "node" ? `/nodes/${r.node}` : `/vms/${r.vmid}`} priv={r.type === "node" ? "Sys.Console" : "VM.Console"} why="Proxmox refused this console." />}
    <div className="screen" ref={box} /></section>;
}
