// Drives the UI with its sample data (src/demo.ts). SHOTS=dir also saves screenshots.
import { chromium } from "playwright-core";
import { createServer } from "vite";
const server = await createServer({ server: { port: 1421 }, logLevel: "error" });
await server.listen();
const b = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome-stable" });
const p = await b.newPage({ viewport: { width: 1360, height: 860 }, colorScheme: "dark" });
p.setDefaultTimeout(5000);
let failed = 0;
const crashes = []; p.on("pageerror", (e) => crashes.push(String(e)));
const shot = (n) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${n}.png` });
const tree = (n) => p.locator(".tree [role=treeitem]", { hasText: n }).first(), tab = (n) => p.locator(".tabs").getByRole("button", { name: n, exact: true });
const btn = (n) => p.getByRole("button", { name: n, exact: true }), dlg = p.getByRole("dialog"), row = (n) => p.locator(".panel tr", { hasText: n }), see = (t) => p.locator(".panel").getByText(t).first().waitFor();
const sent = async () => { await p.waitForFunction(() => globalThis.sent); return p.evaluate(() => { const s = globalThis.sent; delete globalThis.sent; return s; }); };
const is = (ok, what) => { if (!ok) throw new Error(what); };
const step = async (n, f) => {
  try { await p.goto("http://localhost:1421"); await tree("gateway").waitFor(); await f(); console.log("ok  ", n); }
  catch (e) { failed++; console.log("FAIL", n, "|", String(e).split("\n").slice(0, 3).join(" ")); await shot("fail-" + n.replace(/\W+/g, "_")); }
};
await step("overview shows problems and quorum", async () => { await see("Storage local is 91% full"); await see("quorate, 2 nodes"); await shot("overview"); });
await step("tree filters and collapses", async () => { await tree("n1").focus(); await p.keyboard.press("ArrowLeft"); await tree("gateway").waitFor({ state: "detached" }); await p.getByLabel("Filter").fill("mqtt"); await tree("mqtt").waitFor(); });
await step("stop asks, naming the guest", async () => { await tree("gateway").click(); await btn("stop").click(); is((await dlg.textContent()).includes("lab / n1 / 100"), "guest not named"); await dlg.getByRole("button", { name: "stop" }).click(); await btn("start").first().waitFor(); });
await step("config: diff, bad line, disk deletion warning", async () => {
  await tree("gateway").click(); await tab("Config").click(); const ta = p.getByLabel("Guest configuration"); await p.waitForFunction(() => document.querySelector("textarea")?.value.includes("unused0")); const t = await ta.inputValue();
  await ta.fill(t + "\noops"); await see("should look like"); is(await btn("Apply…").isDisabled(), "apply enabled");
  await ta.fill(t.replace("cores: 4", "cores: 8").replace(/\nunused0:.*/, "")); await btn("Apply…").click(); await dlg.getByText("permanently deletes the disk").waitFor(); await btn("change config").click(); const s = await sent(); is(s.set.cores === "8" && s.delete.join() === "unused0", JSON.stringify(s)); });
await step("config: reattaching a disk never deletes it", async () => { await tree("gateway").click(); await tab("Config").click(); const ta = p.getByLabel("Guest configuration"); await p.waitForFunction(() => document.querySelector("textarea")?.value.includes("unused0")); await ta.fill((await ta.inputValue()).replace("unused0:", "scsi1:")); await btn("Apply…").click(); await btn("change config").click(); const s = await sent(); is(!s.delete.length && s.set.scsi1, JSON.stringify(s)); });
await step("snapshots: create and delete", async () => { await tree("gateway").click(); await tab("Snapshots").click(); await p.getByLabel("Snapshot name").fill("t-1"); await btn("Create snapshot").click(); await row("t-1").getByRole("button", { name: "Delete" }).click(); await btn("delete snapshot t-1").click(); await row("t-1").waitFor({ state: "detached" }); });
await step("restore: new guest by default, never overwrites", async () => {
  await tree("local").click(); await row("vzdump-qemu-100").getByRole("button", { name: "Restore…" }).click(); await p.waitForFunction(() => document.querySelector("dialog input[type=number]")?.value === "120"); is(await dlg.getByRole("radio").nth(1).isDisabled(), "can replace a running guest"); await shot("restore");
  await btn("Restore").click(); const s = await sent(); is(!s.overwrite && s.unique && s.vmid === 120 && s.kind === "qemu" && s.storage === "" && s.node === "n1", JSON.stringify(s)); await tree("restored").waitFor(); });
await step("restore: replacing needs a stopped guest and a second yes", async () => {
  await tree("gateway").click(); await btn("stop").click(); await dlg.getByRole("button", { name: "stop" }).click(); await btn("start").first().waitFor(); await tab("Backups").click(); await row("vzdump-qemu-100").getByRole("button", { name: "Restore…" }).click();
  await dlg.getByRole("radio").nth(1).check(); await btn("Replace…").click(); await dlg.getByText("gateway (100) as it is now will be destroyed").waitFor(); await shot("replace"); is(!(await p.evaluate(() => globalThis.sent)), "sent before confirming"); await dlg.getByRole("button", { name: "replace gateway" }).click(); const s = await sent(); is(s.overwrite && !s.unique && s.vmid === 100, JSON.stringify(s)); });
await step("restore: containers always get a storage", async () => { await tree("local").click(); await row("vzdump-lxc-110").getByRole("button", { name: "Restore…" }).click(); await p.waitForFunction(() => document.querySelector("dialog input[type=number]")?.value === "120"); await btn("Restore").click(); const s = await sent(); is(s.kind === "lxc" && s.storage === "local", JSON.stringify(s)); });
await step("files: protect, delete, and no delete for disks", async () => { await tree("local").click(); await see("vm-100-disk-0"); is(await row("vm-100-disk-0").getByRole("button").count() === 0, "disk has actions"); const c = row("vzdump-lxc-110"); is(await c.getByRole("button", { name: "Delete" }).isDisabled(), "protected can be deleted"); await c.getByRole("button", { name: "Unprotect" }).click(); await c.getByRole("button", { name: "Delete" }).click(); await dlg.getByRole("button", { name: "delete" }).click(); await c.waitFor({ state: "detached" }); await shot("storage"); });
await step("terminals: typing, surviving navigation", async () => { await tree("dns").click(); await tab("Console").click(); const x = p.locator(".xterm-rows"); await x.getByText("Welcome to dns").waitFor(); await p.keyboard.type("uptime /k"); await x.getByText("uptime /k").waitFor(); await tree("n1").click(); await tab("Shell").click(); await x.getByText("Welcome to n1").waitFor(); await tree("dns").click(); await x.getByText("uptime /k").waitFor(); });
await step("node tabs", async () => { await tree("n1").click(); for (const [t, x] of [["Services", "PVE API Proxy"], ["Updates", "pve-manager"], ["Disks", "nvme0n1"], ["Network", "vmbr0"], ["System log", "newer line"], ["Tasks", "vzdump"]]) { await tab(t).click(); await see(x); } });
await step("missing privileges are explained", async () => { await tree("edge1").click(); await tab("Shell").click(); await p.getByText("pveum acl modify /nodes --users demo@pve --roles PVESysAdmin").waitFor(); });
await step("an odd API answer only breaks its panel", async () => { await tree("edge").click(); await tab("HA").click(); await see("could not be shown"); await tab("Guests").click(); await see("camera-nvr"); });
await step("palette", async () => { await p.keyboard.press("Control+k"); await p.getByLabel("Search commands").fill("console dns"); await p.keyboard.press("Enter"); await p.locator(".console:visible").waitFor(); });
await step("adding a cluster asks about the certificate", async () => { await btn("Add cluster").click(); for (const [l, v] of [["Name", "x"], ["Address", "pve.lab"], ["API token ID", "a@pve!b"], ["Token secret", "s"]]) await dlg.getByLabel(l, { exact: true }).fill(v); await btn("Add").click(); await btn("Trust and add").waitFor(); });
await b.close(); await server.close();
if (crashes.length) console.log("uncaught:", crashes);
process.exit(failed || crashes.length ? 1 : 0);
