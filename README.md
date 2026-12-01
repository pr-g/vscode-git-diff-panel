# vscode-vdiff-panel

配合终端里的 `vdiff` 命令，在 VS Code 里打开 Git diff：

- 每个差异文件一个原生 git diff 面板（和 SCM 里点文件一致，内容来自 Git 扩展虚拟文档）
- 仓库不在当前窗口工作区时，自动让 VS Code 新开窗口打开该仓库并弹出 diff
- 可选「Changes」多文件面板（`vdiff -m`）
- Explorer 侧边栏（和 Outline 平级）提供 `vdiff Changes` 视图：目录/文件层级展示
  变更文件，点击文件直接打开对应 diff

## 安装

```bash
./install.sh            # 打包 VSIX，装到 Remote-SSH 服务端或本机 VS Code
./install.sh --force    # 已安装时更新
```

安装后重载 VS Code 窗口（Developer: Reload Window）。

## 触发方式

插件监听 `~/.cache/configfiles/vdiff/requests/`。终端侧由 ConfigFiles 仓库的
`vdiff` 脚本写入请求文件；插件读取后调用 Git 扩展 API 打开 diff，不依赖
`code` CLI 的 IPC。

请求文件格式（NUL 分隔）：

```text
VDIFF1 <panel> <repo> <title> <emptyTree> <count>
每条文件记录：<leftRef> <rightRef> <leftPath> <rightPath> <title>
```

- `panel`：`diff`（逐文件）或 `changes`（多文件面板）
- `leftRef/rightRef`：git ref；`~` 表示 index，空字符串表示工作区真实文件，`-` 表示空树一侧

## 与新窗口

- 插件会为仓库生成 `~/.cache/configfiles/vdiff/workspaces/<repo>-<hash>.code-workspace`，
  里面只有一个仓库文件夹，并设置 `diffEditor.renderSideBySide: false`（单列 inline）。
- 收到请求后把 `<request>.req` 原子重命名为 `<request>.delegated` 认领，
  再用 `vscode.openFolder(forceNewWindow)` 打开这个 workspace 窗口；
  该窗口里的扩展接手请求并打开 diff。
- 因此 diff 始终在**独立的评审窗口**里，且是单列视图，不影响用户其他窗口的 diff 布局。

## 卸载

删除 `~/.vscode-server/extensions/local.vdiff-panel-*`（或 `~/.vscode/extensions/...`）后重载。
