import { useCallback, useEffect, useRef, useState } from "react";
import { get, type Cluster, type Resource, type Task } from "./api";

/** Run `fn` now and `ms` after each completion, so slow servers never pile up requests. */
export function usePoll(fn: () => Promise<void>, ms: number, deps: unknown[]) {
  const ref = useRef(fn);
  ref.current = fn;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true, t: ReturnType<typeof setTimeout>;
    const run = async () => {
      if (!document.hidden) await ref.current().catch(() => {});
      if (live) t = setTimeout(run, ms);
    };
    run();
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, tick, ...deps]);
  return useCallback(() => setTick((n) => n + 1), []);
}

export interface State { resources: Resource[]; tasks: Task[]; error?: string; loaded: boolean }

const TEXT = ["id", "type", "node", "name", "status", "tags", "pool", "storage", "plugintype", "content", "hastate", "lock", "upid", "user"];
/** Servers are not trusted to send the right types: one odd value must not break the whole window. */
function clean<T>(list: unknown, cluster: string): T[] {
  if (!Array.isArray(list)) throw new Error("Unexpected answer from the server");
  return list.filter((x) => x && typeof x === "object").map((x) => Object.fromEntries([...Object.entries(x).flatMap(([k, v]) => (v == null || typeof v === "object" ? [] : [[k, TEXT.includes(k) ? String(v) : typeof v === "string" && v !== "" && !isNaN(+v) ? +v : v]])), ["cluster", cluster]]) as T);
}

/** Poll one cluster. On failure the last known data stays, with the error beside it. */
export function useCluster(c: Cluster, onState: (id: string, s: State) => void, refresh: number) {
  const last = useRef<State>({ resources: [], tasks: [], loaded: false });
  const seq = useRef(0);
  usePoll(async () => {
    const n = ++seq.current;
    try {
      const [r, t] = await Promise.all([
        get<unknown>(c.id, "/cluster/resources"),
        get<unknown>(c.id, "/cluster/tasks"),
      ]);
      last.current = { loaded: true, resources: clean<Resource>(r, c.id), tasks: clean<Task>(t, c.id) };
    } catch (e) {
      last.current = { ...last.current, loaded: true, error: String(e) };
    }
    if (n === seq.current) onState(c.id, last.current);
  }, 4000, [c.id, refresh]);
}

/** Poll one API path. Keeps the last data when a later request fails. */
export function useApi<T>(cluster: string, path: string, ms = 15000, rev = 0) {
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  const seq = useRef(0);
  useEffect(() => { setState({}); }, [cluster, path]);
  usePoll(async () => {
    const n = ++seq.current;
    try { const data = await get<T>(cluster, path); if (n === seq.current) setState({ data }); }
    catch (e) { if (n === seq.current) setState((s) => ({ ...s, error: String(e) })); }
  }, ms, [cluster, path, rev]);
  return state;
}
