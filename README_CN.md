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
- `fzf` 可选，仅 `-b`、`-t`、`-s`、`-w` 需要。

## 安装

### 从商店安装

在扩展视图搜索 **Git Diff Panel (vdiff)**，或执行：

```bash
code --install-extension pr-g.git-diff-panel
```

Remote-SSH 场景请在远端终端执行，或连接远端后从扩展视图安装。

### 从 VSIX 安装

```bash
code --install-extension git-diff-panel-0.7.0.vsix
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

扩展只消费请求队列，不猜你想看哪个 diff。安装本仓库的配套 CLI：

```bash
install -m 0755 bin/vdiff ~/.local/bin/vdiff
```

确保 `~/.local/bin` 在 `PATH` 中，然后在任意 Git 仓库里：

```bash
vdiff                          # 工作区改动
vdiff main                     # 工作区 vs main
vdiff main feature             # main...feature（merge-base）
vdiff main..feature            # 直接使用 revision range
vdiff -b                       # fzf 选一个分支
vdiff -b -b                    # 选 base 和 target 两个分支
vdiff -t                       # fzf 选一个 tag
vdiff -w                       # fzf 选一个 worktree
vdiff -w -b                    # 先选 worktree，再选分支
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

`-w` 列出 `git worktree list` 中的 worktree（包括当前 worktree 和 detached
worktree）。后续 diff 全部在选中的 worktree 内执行，请求中的仓库路径也会指向
那个 worktree。

## 打开效果

普通请求的流程：

1. 原子认领 `~/.cache/configfiles/vdiff/requests/` 下的请求文件。
2. 生成 `~/.cache/configfiles/vdiff/workspaces/` 下的专用 workspace，只挂空
   目录，并设置单列 diff。
3. 在新窗口打开该 workspace。
4. 在评审窗口中打开原生多文件 diff，并填充 `vdiff Changes` 视图。

`-f` 改为每个文件一个 `vscode.diff` 编辑器；`-p` 不经过插件，直接把 `.diff`
文件当文本打开。

## 命令

- `vdiff: 检查插件状态`（`vdiff.ping`）：显示版本、评审 workspace 路径和当前
  工作区目录。
- `Open Diff`（`vdiff.openFileDiff`）：变更树内部使用，通常不需要手动调用。

## 工作原理

CLI 写入 NUL 分隔的请求：

```text
VDIFF1 <panel> <repo> <title> <emptyTree> <count>
每个文件：<leftRef> <rightRef> <leftPath> <rightPath> <title>
```

- `panel` 为 `changes` 或 `diff`。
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
- **Remote-SSH**：在远端执行 `./install.sh`，并从 Remote-SSH 集成终端运行
  `vdiff`。
- **没有 fzf**：`-b`、`-t`、`-s`、`-w` 需要；直接写 revision 不需要。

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
