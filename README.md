# Quorate

Desktop client for Proxmox VE: several clusters in one window, nothing to install on the servers.
Not affiliated with Proxmox Server Solutions GmbH.

![Overview of three clusters, with sample data](docs/overview.png)


- **Tree of everything:** clusters, nodes, guests and storage, with a filter and a `Ctrl+K` palette.
- **Overview:** what needs attention first: unreachable clusters, offline nodes, full storage, failed tasks.
- **Consoles:** VM displays, container terminals and node shells. They stay connected while you work elsewhere, and close after 10 idle minutes (adjustable).
- **Create** VMs and containers. Upload ISOs, or have the node download them, container templates included.
- **Guests:** power, hibernate, stats, notes, a config editor (form or text) that shows the changes before sending them, disks (add, enlarge, move), cloud-init, mapped USB and PCI devices, clone, convert to template, migrate, delete. Right-click for all actions.
- Mouse side buttons or `Alt+←`/`Alt+→` go back and forward.
- **Restore points:** snapshots and backups in one list. Take and roll back snapshots;
  make backups (with the options of the web UI), restore (as a new guest or over the old one), protect and delete them.
- **Nodes:** graphs from the last hour to the last year, services, pending updates, disks, network and system log.
- **Clusters:** backup jobs, replication, high availability (guests and rules).
- **Firewall** of clusters, nodes and guests: rules, security groups, IP sets, aliases, options and logs. Turning it on is only kept if Quorate can still connect.
- A live list of tasks with their logs. Close to tray.

Not covered yet: node and storage setup, SDN, Ceph and user management.

## Install
Arch Linux: [`quorate`](https://aur.archlinux.org/packages/quorate) on the AUR, or [`quorate-bin`](https://aur.archlinux.org/packages/quorate-bin) to skip compiling. For example, `yay -S quorate-bin`.
To build a checkout instead: `cd packaging && makepkg -si`. Tested on Linux only, with Proxmox VE 9.3.

## API token
Read-only, run on a Proxmox node:

    pveum user add quorate@pve
    pveum acl modify / --users quorate@pve --roles PVEAuditor
    pveum user token add quorate@pve desktop --privsep 0

Then add `quorate@pve!desktop` in the app. Grant more only as you need it:

| To use | Grant |
|---|---|
| Guest actions, config and consoles | `PVEVMAdmin` on `/vms` |
| Backups (even to see them) and full clones | also `PVEDatastoreUser` on `/storage` |
| Restoring and cloning guests with a network card | also `PVESDNUser` on `/sdn` |
| Uploading and deleting ISOs and templates | `PVEDatastoreAdmin` on `/storage` |
| Downloading from any URL | a custom role with `Sys.AccessNetwork`, on `/nodes` |
| Changing backup jobs | a custom role with `Sys.Modify` on `/`, and `PVEDatastoreAdmin` on `/storage` |
| Changing the firewall of guests | `PVEVMAdmin` on `/vms` |
| Changing the firewall of nodes and clusters | a custom role with `Sys.Modify`, on `/nodes` and `/` |
| Changing HA | `PVESysAdmin` on `/` |
| Mapped USB and PCI devices | `PVEMappingUser` on `/mapping` |
| Node shell and system log | `PVESysAdmin` on `/nodes` |
| Restarting services | a custom role that also has `Sys.Modify`, on `/nodes` |

`Sys.Modify` on `/` lets the token change settings of the whole cluster. Skip it if you rarely edit backup jobs or the cluster's firewall.

Consoles need a recent Proxmox VE 9: older versions refuse API tokens there.
The node shell asks for a login, because only `root@pam` itself gets a direct root shell.

Tokens are kept in the system keyring. `~/.config/es.nullbyte.quorate/clusters.json` holds only addresses,
token IDs and certificate trust.

## Close to tray
Closing the window keeps Quorate in the tray. Turn this off, or quit, from the tray icon's menu.
Launching Quorate again also brings the window back. Without a tray, closing the window quits.
GNOME needs the AppIndicator extension to show tray icons.

## Certificates
Quorate uses the system CAs. If a certificate is valid for a different name, it asks, then always requires that name.
Self-signed certificates are pinned by SHA-256 fingerprint.

## Development

    npm install
    npm run tauri dev       # the app
    npm run dev             # UI with sample data at http://localhost:1420
    cd src-tauri && cargo test
    npm run test:ui         # needs Chrome; set CHROME to its path if it is not found
    cd packaging && makepkg -si

Regenerate `THIRD-PARTY-LICENSES.txt` with `python3 scripts/licenses.py` after changing dependencies.

To release, set the version in `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `package.json` and
`packaging/aur/PKGBUILD`, then push a `v*` tag. The `aur` workflow builds and tests it,
attaches the program to the GitHub release (creating it if needed), and publishes `quorate` and `quorate-bin`.

## License
[MIT](LICENSE). Bundled libraries keep their own licenses: see [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt).
