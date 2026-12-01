# Git Diff Panel (vdiff)

[English](README.md) | [简体中文](README_CN.md)

[![CI](https://github.com/pr-g/vscode-git-diff-panel/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/pr-g/vscode-git-diff-panel/actions/workflows/ci.yml)
[![Marketplace](https://img.shields.io/visual-studio-marketplace/v/pr-g.git-diff-panel)](https://marketplace.visualstudio.com/items?itemName=pr-g.git-diff-panel)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Open a Git diff in VS Code's native multi-file **Changes** editor directly from
a terminal, including over Remote-SSH. A small companion CLI sends a request;
the extension opens a dedicated review window with only the changed files, a
compact Explorer tree, single-column inline diffs, and next/previous navigation
that keeps working across files.

```text
┌─ VS Code: repo (vdiff review) ─────────────────────────────┐
│ EXPLORER                    │  Changes (3)                 │
│ ▾ vdiff Changes             │  ▾ src/api                   │
│   ▾ src/api                 │    client.ts       +12 -3    │
│     client.ts           M   │    server.ts       +8  -0    │
│     server.ts           A   │  single-column inline diff   │
└────────────────────────────────────────────────────────────┘
```

The terminal command is **`vdiff`**; the Marketplace extension is
**`pr-g.git-diff-panel`**.

## Why use it

- **Terminal-first.** Run `vdiff` where you already are, including an SSH shell
  on a remote machine. No `code` CLI IPC probing, no path juggling.
- **Native Git diff.** Files are rendered from the built-in Git extension's
  virtual documents, not copied into temporary editor tabs.
- **Dedicated review window.** The extension opens a separate
  `.code-workspace` with only an empty folder and sets
  `diffEditor.renderSideBySide: false`, so the review is single-column and does
  not disturb other windows.
- **Only changed files.** The Explorer shows a `vdiff Changes` tree. The
  project is not loaded just to display a diff.
- **Compact tree.** Single-child directory chains are collapsed, so
  `aa/bbb/ccc/file.ts` appears as one row instead of three nested folders.
- **Cross-file navigation.** Clicking a tree item reveals that file in the
  multi-file diff editor; the editor's next/previous controls continue across
  the whole change set.

## Requirements

- VS Code 1.80 or newer.
- The built-in Git extension.
- Remote-SSH is optional. When used, install the extension on the remote side
  (VS Code does this automatically from the Marketplace).
- `fzf` is optional, only for `vdiff -b`, `vdiff -t`, `vdiff -s`, and
  `vdiff -w`.

## Install

### From the Marketplace

Search for **Git Diff Panel (vdiff)** in the Extensions view, or run:

```bash
code --install-extension pr-g.git-diff-panel
```

For Remote-SSH, run the command in a Remote-SSH terminal, or install it from
the Extensions view while connected to the remote.

### From a VSIX

```bash
code --install-extension git-diff-panel-0.7.0.vsix
```

### From source

```bash
npm install
npm test
npm run package
./install.sh            # package and install into VS Code / Remote-SSH
./install.sh --force    # replace an existing install
```

Run `./install.sh` on the machine where the extension host runs. For
Remote-SSH that is the remote machine. Reload the VS Code window afterwards
(`Developer: Reload Window`).

## Companion CLI

The extension listens to a request queue; it does not guess which diff you
want. Install the companion CLI from this repository:

```bash
install -m 0755 bin/vdiff ~/.local/bin/vdiff
```

Make sure `~/.local/bin` is on `PATH`. Then, inside any Git repository:

```bash
vdiff                          # working tree changes
vdiff main                     # working tree vs main
vdiff main feature             # main...feature (merge-base)
vdiff main..feature            # explicit revision range
vdiff -b                       # pick one branch with fzf
vdiff -b -b                    # pick base and target branches
vdiff -t                       # pick one tag with fzf
vdiff -w                       # pick another worktree with fzf
vdiff -w -b                    # pick a worktree, then a branch
vdiff -s main feature          # pick changed files before opening
vdiff -f main feature          # one native diff editor per file
vdiff -p main feature          # write a .diff file and open it as text
vdiff main..feature -- src/    # limit the diff to a path
```

### Branch, tag, and worktree pickers

`-b` and `-t` are repeatable. One selection compares the working tree with that
ref; two selections compare `base...target` using the merge base:

```bash
vdiff -b          # fzf list of local and remote branches
vdiff -b -b       # first pick = base, second pick = target
vdiff -t -t       # same for tags
```

`-w` lists `git worktree list` entries, including the current worktree and
detached worktrees. The diff then runs entirely inside the selected worktree,
and the review request points at that worktree's path.

## What the extension opens

For a normal request, the extension:

1. Atomically claims the request file from
   `~/.cache/configfiles/vdiff/requests/`.
2. Generates a workspace under `~/.cache/configfiles/vdiff/workspaces/` that
   contains only an empty folder and sets `diffEditor.renderSideBySide: false`.
3. Opens that workspace in a new window.
4. In the review window, opens the native multi-file diff editor with the
   changed files and fills the `vdiff Changes` Explorer view.

`-f` switches to one `vscode.diff` editor per file. `-p` skips the extension
and opens a plain `.diff` file as text.

## Commands

- `vdiff: 检查插件状态` (`vdiff.ping`) shows the loaded version, review
  workspace path, and workspace folders.
- `Open Diff` (`vdiff.openFileDiff`) is used by the change tree and is normally
  not invoked directly.

## How it works

The CLI writes a NUL-separated request:

```text
VDIFF1 <panel> <repo> <title> <emptyTree> <count>
per file: <leftRef> <rightRef> <leftPath> <rightPath> <title>
```

- `panel` is `changes` or `diff`.
- `~` means the index; an empty ref means the real working-tree file; `-` means
  the empty-tree side of an add or delete.

The extension uses the built-in Git extension's `toGitUri` and the same
internal multi-file diff command as the Git extension
(`_workbench.openMultiDiffEditor`). If that internal command is unavailable in
a future VS Code release, it falls back to per-file `vscode.diff` editors.

The extension has no telemetry and makes no network requests. It reads local
request files and talks to the built-in Git extension.

## Troubleshooting

- **`vdiff Changes` is missing.** Reload the window, then run
  `vdiff: 检查插件状态` and confirm the version.
- **The request goes to the wrong window or is ignored.** Check
  `~/.cache/configfiles/vdiff/extension.log`. The extension logs activation and
  request handling there.
- **An old `local.vdiff-panel` is still installed.** Uninstall it and reload.
  Two extensions listening to the same queue will race for requests.
- **Remote-SSH.** Install `./install.sh` on the remote host and run `vdiff` from
  the Remote-SSH integrated terminal.
- **No fzf.** `-b`, `-t`, `-s`, and `-w` need `fzf`; plain revision arguments
  do not.

## Development

```bash
npm ci
npm test
npm run package
```

The test suite runs with Node's built-in test runner and mocks the `vscode`
module, so it does not need a VS Code instance. Release automation is described
in [docs/PUBLISHING.md](docs/PUBLISHING.md).

## License

[MIT](LICENSE)
