# Changelog

## 0.7.9

- Dedicated review windows now close the primary sidebar and use the
  multi-diff editor's built-in file list, switched to tree view on the right.
- Remove the review-only vdiff view container.

## 0.7.8

- Reuse a stable review workspace per repository, so Workspace Trust only
  needs to be granted once per repository.
- Explain the untrusted review-window error and offer a "Manage Trust" action.

## 0.7.7

- Show dedicated review windows in a dedicated vdiff view container, so only
  the change tree is visible (no Outline, Open Editors, or other Explorer
  sections).
- Explicitly close the secondary side bar in minimal review windows.

## 0.7.6

- Open the `vdiff Changes` view automatically in dedicated review windows.
- Hide the secondary side bar by default in review windows.
- Add `vdiff.review.minimalUI` (default `true`) to hide the activity bar,
  status bar, tabs, breadcrumbs, minimap, layout controls, and welcome tips in
  dedicated review windows.

## 0.7.5

- Install `~/.local/bin/vdiff` as a copy instead of a versioned symlink, so
  extension upgrades cannot leave a dangling CLI. Existing symlinks are
  migrated on activation.

## 0.7.4

- Use English labels for the CLI install command, notifications, and PATH
  warning.
- Make CLI completion self-contained: grouped refs, file completion after
  revisions, and `vdiff --install-completion` for bash/zsh/fish.
- Move the CLI test suite into this repository and run it in CI.

## 0.7.3

- Validate revisions before diffing, so unknown refs (including
  `stage`/`staged`/`index`) get a clear hint instead of raw Git errors.

## 0.7.2

- Point the bundled CLI help and the Remote-SSH troubleshooting docs at the
  Marketplace install flow (`code --install-extension pr-g.git-diff-panel`).

## 0.7.1

- Register `vdiff.openMode` and `vdiff.installCli` under
  `contributes.configuration` so they appear in the Settings UI.
- Notify after the bundled CLI is installed (labelling the local or remote
  host), and offer a copyable PATH hint when `~/.local/bin` is not on `PATH`.

## 0.7.0

- Rename the extension to **Git Diff Panel (vdiff)**.
- Add Marketplace and Open VSX–ready packaging metadata, icon, license, and
  release workflows.
- Bundle the `vdiff` CLI in the VSIX and install it with bash/zsh/fish
  completions on activation.
- Add branch, tag, commit, and worktree pickers to the companion CLI.
- Add the `vdiff.openMode` setting (`dedicated` or `reuse`) and the
  `--window` / `--reuse` CLI overrides.
- Keep the Explorer change tree, compact single-child folders, cross-file
  next/previous navigation, and single-column inline diffs.

## 0.6.3

- Compact single-child directory chains in the change tree.

## 0.6.2

- Reveal the selected file in the multi-file diff editor so next/previous keeps
  working across files.

## 0.6.1

- Keep the `vdiff Changes` view visible in the Explorer.

## 0.6.0

- Add the Explorer change tree for the active diff request.

## 0.5.0

- Open diffs through the internal multi-file diff editor used by the Git
  extension.

## 0.4.0

- Open a dedicated review window with a single-column diff layout.

## 0.1.0

- Initial terminal-to-VS Code diff bridge.
