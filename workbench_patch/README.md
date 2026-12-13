# NNYJ Workbench Patch

Companion for [NNYJ Syntax Highlight](../README.md). With it, standalone images render at full size in a box below their Markdown line, pushing text down, Mermaid diagrams render at full size in place of their code block, and tables render with wrapped cells. Without it, the main extension draws them over the lines.

It wraps the proposed `editorInsets` API, which the Marketplace rejects, so it ships as a vsix. On the first start of each new VS Code or extension version it runs `vscode_workbench_patch.js` on the running install, then asks to quit and reopen.

## Setup

- Install `nnyj-workbench-patch-*.vsix` from the GitHub release, or run `npm run install:patch`.
- `Preferences: Configure Runtime Arguments` opens `argv.json`, add `"enable-proposed-api": ["nnyj.nnyj-workbench-patch"]`.
- Fully quit and reopen VS Code.
- WSL and other remote windows: both extensions run on the Windows side, install them there, not in WSL.

## Workbench patch

- `vscode_workbench_patch.js` patches the workbench bundle: inset scroll, table no-wrap, inset resize. Inset resize also hides the source rows below a table or Mermaid inset.
- Run by hand: `node vscode_workbench_patch.js [install dir]`, then quit and reopen VS Code.
- Restore: copy the `.bak` files over `workbench.desktop.main.js` and `product.json`.
- A VS Code update can move a patch anchor. The script then fails and insets fall back to decorations.

| Feature                                  | Needs the patch | Through                             |
| ---------------------------------------- | --------------- | ----------------------------------- |
| Inset below a line                       | Yes             | Proposed `editorInsets` API         |
| Hidden table and Mermaid rows            | Yes             | `data-zone-rows`                    |
| Height change in the same webview        | Yes             | `zoneHeight`                        |
| Wheel scroll over an inset               | Yes             | Inset scroll patch                  |
| Click, drag selection, `Ctrl+C` on inset | Yes             | `zoneMouse`, `zoneSelection`        |
| Mouse inside an editing table cell       | Yes             | `zoneEditing`                       |
| Table cell edit, keys, `Ctrl+S`, Tab     | No              | Webview and `WorkspaceEdit`         |
| Cell colors                              | No              | Cell html and `preview/preview.css` |

## Inset check

- `python inset_check/inset_check.py` runs the checks in a VS Code instance on a hidden desktop, about 2 min, Windows only, needs `playwright`. Run it after each VS Code update.
- Build `dist/` first.
- `--code-exe` runs a copied install. Pass it after any change to `vscode_workbench_patch.js`, else the check rewrites the workbench of the user install.
- Patch the copy first: `ELECTRON_RUN_AS_NODE=1 <copy>/Code.exe vscode_workbench_patch.js <copy>`.
- Hidden instance by hand: `python inset_check/vscode_hidden.py start <Code.exe args>`, `stop <user-data-dir>`.
  - Args: `--extensionDevelopmentPath` for both extension dirs, `--enable-proposed-api nnyj.nnyj-workbench-patch`, own `--user-data-dir`, `--remote-debugging-port=N` for CDP.
  - `VSCODE_EXE` sets another install.
  - The clipboard is shared with the desktop. Native dialogs need `"window.dialogStyle": "custom"`.
