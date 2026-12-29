#!/usr/bin/env python3
"""Write THIRD-PARTY-LICENSES.txt: every library that ends up in the Linux build."""
import json, pathlib, subprocess

root = pathlib.Path(__file__).resolve().parent.parent
found = []  # name, version, licence, source, directory


def npm():
    lock = json.loads((root / "package-lock.json").read_text())["packages"]
    for path, p in lock.items():
        if path and not p.get("dev") and not p.get("optional"):
            d = root / path
            meta = json.loads((d / "package.json").read_text())
            found.append((path.split("node_modules/")[-1], p["version"], meta.get("license", "?"), p["resolved"], d))


def cargo():
    meta = json.loads(subprocess.check_output(
        ["cargo", "metadata", "--format-version=1", "--locked", "--filter-platform", "x86_64-unknown-linux-gnu"], cwd=root / "src-tauri"))
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
    todo, seen = [meta["resolve"]["root"]], set()
    while todo:
        i = todo.pop()
        if i in seen:
            continue
        seen.add(i)
        todo += [d["pkg"] for d in nodes[i]["deps"] if any(k["kind"] is None for k in d["dep_kinds"])]
    for p in meta["packages"]:
        if p["id"] in seen and p["source"]:
            src = f"https://crates.io/crates/{p['name']}/{p['version']}"
            found.append((p["name"], p["version"], p["license"] or "see below", src, pathlib.Path(p["manifest_path"]).parent))


npm()
cargo()
texts = {}
for name, version, lic, src, d in sorted(found, key=lambda f: f[0].lower()):
    files = sorted(f for f in d.rglob("*") if f.is_file() and "node_modules" not in f.relative_to(d).parts
                   and f.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE", "COPYRIGHT", "UNLICENSE")) and f.suffix not in (".js", ".ts", ".rs", ".py"))
    for f in files:
        texts.setdefault(f.read_text(errors="replace").strip(), []).append(f"{name} {version}")

out = ["Quorate itself is under the MIT licence (see LICENSE). It includes the libraries below.",
       "The source of each one, including those under the MPL-2.0, is available unmodified at the address given.", ""]
out += [f"{n} {v}\n    {l}\n    {s}" for n, v, l, s, _ in sorted(found, key=lambda f: f[0].lower())]
for text, users in texts.items():
    out += ["", "=" * 78, "Applies to: " + ", ".join(sorted(set(users))), "=" * 78, "", text]
(root / "THIRD-PARTY-LICENSES.txt").write_text("\n".join(out) + "\n")
print(len(found), "libraries,", len(texts), "licence texts")
