# Git Diff Panel (vdiff)

[English](README.md) | [简体中文](README_CN.md)

[![CI](https://github.com/pr-g/vscode-git-diff-panel/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/pr-g/vscode-git-diff-panel/actions/workflows/ci.yml)
[![Marketplace](https://img.shields.io/badge/marketplace-pr--g.git--diff--panel-blue)](https://marketplace.visualstudio.com/items?itemName=pr-g.git-diff-panel)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

从终端直接在本机 VS Code 里打开 Git diff，Remote-SSH 场景同样可用。终端里的
`vdiff` 命令只写一个请求文件；插件会打开**独立的评审窗口**，其中只加载变更
文件，提供 Explorer 变更树、单列 inline diff，以及跨文件的上一个/下一个导航。

```text
┌─ VS Code: repo (vdiff review) ─────────────────────────────┐
│ 资源管理器                  │  Changes (3)                 │
│ ▾ vdiff Changes             │  ▾ src/api                   │
│   ▾ src/api                 │    client.ts       +12 -3    │
│     client.ts           M   │    server.ts       +8  -0    │
│     server.ts           A   │  单列 inline diff            │
└────────────────────────────────────────────────────────────┘
```

终端命令是 **`vdiff`**，商店扩展 ID 是 **`pr-g.git-diff-panel`**。

## 特性

- **终端优先**：在 SSH 会话里直接执行，不需要探测 `code` CLI 的 IPC。
- **原生 Git diff**：使用内置 Git 扩展的虚拟文档，不把文件复制成一堆临时标签页。
- **独立评审窗口**：生成专用 `.code-workspace`，只挂一个空目录，并设置
  `diffEditor.renderSideBySide: false`，不影响其他窗口的 diff 布局。
- **只加载变更文件**：不为了看 diff 而打开整个项目。
- **紧凑目录树**：`aa/bbb/ccc/file.ts` 这种单链目录会合并成一行。
- **跨文件导航**：点树节点会在多文件面板中定位，next/previous 仍可跨文件使用。

## 环境要求

- VS Code 1.80 或更新版本。
- 内置 Git 扩展。
- Remote-SSH 可选；使用时插件需要安装在远端扩展宿主。
- 配套 `vdiff` 是 bash 脚本：本机使用需要 Linux、macOS 或 WSL；插件本身也能在
  Windows 运行，但原生 PowerShell 里没有 bash CLI。
- `fzf` 可选，仅 `-b`、`-t`、`-r`、`-s`、`-w` 需要。

## 安装

### 从商店安装

在扩展视图搜索 **Git Diff Panel (vdiff)**，或执行：

```bash
code --install-extension pr-g.git-diff-panel
```

Remote-SSH 场景请在远端终端执行，或连接远端后从扩展视图安装。

CLI 的安装位置跟随扩展宿主：本地窗口装到本机 home，Remote-SSH 窗口装到远端
home。两边终端都要用 `vdiff` 时，需要在两边分别安装扩展。

### 从 VSIX 安装

```bash
code --install-extension git-diff-panel-0.7.8.vsix
```

### 从源码安装

```bash
npm install
npm test
npm run package
./install.sh            # 打包并安装到本机 VS Code / Remote-SSH
./install.sh --force    # 覆盖已安装版本
```

`install.sh` 要在扩展宿主所在机器执行；Remote-SSH 就是远端机器。安装后重载
窗口（`Developer: Reload Window`）。

## 配套 CLI

VSIX 里已包含 `bin/vdiff`。插件激活时会自动安装：

- `~/.local/bin/vdiff`（插件内置脚本的副本，激活时刷新）
- bash 补全：`~/.local/share/bash-completion/completions/vdiff`
- zsh 补全：`~/.local/share/zsh/site-functions/_vdiff`
- fish 补全：`~/.config/fish/completions/vdiff.fish`

确保 `~/.local/bin` 在 `PATH` 中，然后在任意 Git 仓库里直接运行 `vdiff`。
如果因为工作区未受信任、或 `vdiff.installCli` 设为 `off` 而没有自动安装，
执行命令 `vdiff: Install/Update CLI`，或手动安装：

```bash
install -m 0755 bin/vdiff ~/.local/bin/vdiff
```

也可以直接用 CLI 安装补全：`vdiff --install-completion zsh`（或 `bash`、`fish`）。
生成的脚本是自包含的，不依赖 Carapace 等补全框架。

插件和 CLI 必须在同一台机器：Remote-SSH 场景在远端终端运行 `vdiff`，本地
工作区则在本机运行。

```bash
vdiff                          # 工作区改动
vdiff main                     # 工作区 vs main
vdiff main feature             # main...feature（merge-base）
vdiff main..feature            # 直接使用 revision range
vdiff -b                       # fzf 选一个分支
vdiff -b -b                    # 选 base 和 target 两个分支
vdiff -t                       # fzf 选一个 tag
vdiff -r                       # fzf 选分支、tag 或最近提交
vdiff -w                       # fzf 选一个 worktree
vdiff -w -b                    # 先选 worktree，再选分支
vdiff --reuse main             # 在已有窗口里打开
vdiff --window main            # 强制新开独立窗口
vdiff -s main feature          # 先选差异文件再打开
vdiff -f main feature          # 每个文件一个原生 diff 面板
vdiff -p main feature          # 生成 .diff 文件并用文本视图打开
vdiff main..feature -- src/    # 只对比指定路径
```

### 分支 / tag / worktree 选择

`-b` 和 `-t` 可以重复：选一次表示工作区与该 ref 对比；选两次表示
`base...target`，使用 merge-base 对比：

```bash
vdiff -b          # 本地和远程分支列表
vdiff -b -b       # 第一次选 base，第二次选 target
vdiff -t -t       # tag 同理
```

`-r` 把本地分支、远程分支、tag 和最近 50 个提交放进同一个选择器。

`-w` 列出 `git worktree list` 中的 worktree（包括当前 worktree 和 detached
worktree）。后续 diff 全部在选中的 worktree 内执行，请求中的仓库路径也会指向
那个 worktree。

## 打开方式

`vdiff.openMode` 控制请求在哪里打开：

- `dedicated`（默认）：新开独立评审窗口，只加载变更文件。
- `reuse`：由收到请求的已有窗口直接处理，不新开窗口。

独立评审窗口默认是极简布局：自动打开 `vdiff Changes`，并隐藏 activity bar、
secondary sidebar、状态栏、编辑器标签、breadcrumbs、minimap 和布局控件。把
`vdiff.review.minimalUI` 设为 `false` 可恢复常规 VS Code 布局。
评审窗口使用专用的 **vdiff** 视图容器，侧栏只显示变更树，不带 Explorer 的
Outline、Open Editors 等其他区块。

同一仓库第一次打开评审窗口时，VS Code 会询问是否信任生成的 workspace；信任一次后
后续窗口不再提示。内置 Git 扩展需要信任后才能使用。

每次调用可以用参数覆盖设置：

```bash
vdiff --reuse main feature
vdiff --window main feature
```

`reuse` 模式下所有 VS Code 窗口都会监听队列，先原子认领请求的窗口处理。通常
就是执行命令所在窗口的终端；同一台机器开很多窗口时，`dedicated` 更可控。

## Shell 补全

CLI 可以直接输出补全脚本：

```bash
vdiff --completion bash
vdiff --completion zsh
vdiff --completion fish
```

插件会尽量自动安装。zsh 需要把用户 site-functions 目录加入 `fpath`：

```zsh
fpath=(~/.local/share/zsh/site-functions $fpath)
autoload -Uz compinit && compinit
```

## 打开效果

`dedicated` 请求的流程：

1. 原子认领 `~/.cache/configfiles/vdiff/requests/` 下的请求文件。
2. 生成 `~/.cache/configfiles/vdiff/workspaces/` 下的专用 workspace，只挂空
   目录，并设置单列 diff。
3. 在新窗口打开该 workspace。
4. 在评审窗口中打开原生多文件 diff，并填充 `vdiff Changes` 视图。

`reuse` 请求会跳过第 2–3 步，由收到请求的窗口直接打开 diff。

`-f` 改为每个文件一个 `vscode.diff` 编辑器；`-p` 不经过插件，直接把 `.diff`
文件当文本打开。

## 命令

- `vdiff: 检查插件状态`（`vdiff.ping`）：显示版本、评审 workspace 路径和当前
  工作区目录。
- `Open Diff`（`vdiff.openFileDiff`）：变更树内部使用，通常不需要手动调用。

## 工作原理

CLI 写入 NUL 分隔的 `VDIFF2` 请求：

```text
VDIFF2 <panel> <repo> <title> <emptyTree> <count> <openMode>
每个文件：<leftRef> <rightRef> <leftPath> <rightPath> <title>
```

- `panel` 为 `changes` 或 `diff`。
- `openMode` 为 `reuse`、`dedicated` 或空（跟随 `vdiff.openMode` 设置）。
- `~` 表示 index；空 ref 表示工作区真实文件；`-` 表示新增/删除时的空树一侧。

插件使用内置 Git 扩展的 `toGitUri`，并调用 Git 扩展同款内部命令
`_workbench.openMultiDiffEditor`。如果未来 VS Code 移除该内部命令，会回退到
逐文件 `vscode.diff`。

插件没有遥测，也不发网络请求，只读取本地请求文件并调用内置 Git 扩展。

## 常见问题

- **看不到 `vdiff Changes`**：先重载窗口，再执行 `vdiff: 检查插件状态` 确认版本。
- **请求被错误窗口消费或没反应**：查看
  `~/.cache/configfiles/vdiff/extension.log`，里面有激活和请求处理日志。
- **还装着旧的 `local.vdiff-panel`**：卸载旧扩展并重载。两个扩展监听同一队列
  会抢请求。
- **Remote-SSH**：在 Remote-SSH 窗口从 Marketplace 安装扩展（或在远端终端执行
  `code --install-extension pr-g.git-diff-panel`），再从 Remote-SSH 集成终端运行
  `vdiff`；CLI 会在远端自动安装，`./install.sh` 只用于源码开发。
- **没有 fzf**：`-b`、`-t`、`-r`、`-s`、`-w` 需要；直接写 revision 不需要。
- **`vdiff: command not found`**：确认 `~/.local/bin` 在 `PATH`，或执行
  `vdiff: Install/Update CLI`。
- **`vdiff <base> stage` 报错**：`stage` 不是 Git revision。对比工作区用
  `vdiff <base>`，只看暂存区用 `git diff --cached <base>`。
- **本地工作区没反应**：CLI 写入的是它所在机器的 home，插件读取的是扩展宿主
  的 home；两边要在同一侧（本机或远端）。

## 开发

```bash
npm ci
npm test
npm run package
```

测试使用 Node 内置 test runner，并 mock `vscode` 模块，不需要启动 VS Code。
发布流程见 [docs/PUBLISHING.md](docs/PUBLISHING.md)。

## 许可证

[MIT](LICENSE)
