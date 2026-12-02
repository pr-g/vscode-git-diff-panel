'use strict';

const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { version: EXTENSION_VERSION } = require('./package.json');

const QUEUE_DIR = path.join(os.homedir(), '.cache', 'configfiles', 'vdiff', 'requests');
const LOG_FILE = path.join(os.homedir(), '.cache', 'configfiles', 'vdiff', 'extension.log');
const EMPTY_REF = '-';
const MAX_REQUEST_AGE_MS = 5 * 60 * 1000;
const CLI_DIR = path.join(os.homedir(), '.local', 'bin');
const CLI_PATH = path.join(CLI_DIR, 'vdiff');
const COMPLETION_PATHS = {
    bash: path.join(
        os.homedir(),
        '.local',
        'share',
        'bash-completion',
        'completions',
        'vdiff'
    ),
    zsh: path.join(
        os.homedir(),
        '.local',
        'share',
        'zsh',
        'site-functions',
        '_vdiff'
    ),
    fish: path.join(os.homedir(), '.config', 'fish', 'completions', 'vdiff.fish'),
};

let channel;
let watcher;
let treeProvider;
let reviewRepository;

function fileLog(message) {
    try {
        fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
        fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`);
    } catch {}
}

function log(message) {
    if (!channel) {
        channel = vscode.window.createOutputChannel('vdiff');
    }
    channel.appendLine(message);
}

function safeLstat(target) {
    try {
        return fs.lstatSync(target);
    } catch {
        return undefined;
    }
}

function linkTarget(target) {
    const stats = safeLstat(target);
    if (!stats || !stats.isSymbolicLink()) {
        return undefined;
    }
    try {
        return path.resolve(path.dirname(target), fs.readlinkSync(target));
    } catch {
        return undefined;
    }
}

function isOurCli(target, source) {
    const stats = safeLstat(target);
    if (!stats) {
        return false;
    }
    if (stats.isSymbolicLink()) {
        const resolved = linkTarget(target);
        if (!resolved) {
            return false;
        }
        if (path.resolve(resolved) === path.resolve(source)) {
            return true;
        }
        return /git-diff-panel[^/\\]*[/\\]bin[/\\]vdiff$/.test(resolved);
    }
    if (stats.isFile()) {
        try {
            const head = fs.readFileSync(target, 'utf8').slice(0, 300);
            return head.includes('Git Diff Panel') && head.includes('vdiff');
        } catch {
            return false;
        }
    }
    return false;
}

function ensureExecutable(file) {
    try {
        fs.chmodSync(file, 0o755);
    } catch {}
}

function writeCliCopy(source) {
    const temp = `${CLI_PATH}.tmp-${process.pid}`;
    try {
        fs.copyFileSync(source, temp);
        ensureExecutable(temp);
        if (process.platform === 'win32' && safeLstat(CLI_PATH)) {
            fs.unlinkSync(CLI_PATH);
        }
        fs.renameSync(temp, CLI_PATH);
    } catch (error) {
        try {
            fs.unlinkSync(temp);
        } catch {}
        throw error;
    }
}

function installCliFile(source) {
    const stats = safeLstat(CLI_PATH);
    if (stats && !isOurCli(CLI_PATH, source)) {
        return undefined;
    }
    if (stats && !stats.isSymbolicLink()) {
        try {
            const current = fs.readFileSync(CLI_PATH);
            const wanted = fs.readFileSync(source);
            if (current.equals(wanted)) {
                ensureExecutable(CLI_PATH);
                return false;
            }
        } catch {}
    }
    writeCliCopy(source);
    return true;
}

function writeCompletion(source, shell) {
    if (process.platform === 'win32') {
        return false;
    }
    const target = COMPLETION_PATHS[shell];
    if (!target) {
        return false;
    }
    const existing = safeLstat(target);
    if (existing && existing.isFile()) {
        try {
            const head = fs.readFileSync(target, 'utf8').slice(0, 300);
            const ours =
                head.includes('_vdiff_complete') ||
                head.includes('# vdiff completion') ||
                head.includes('#compdef vdiff') ||
                head.includes('complete -c vdiff');
            if (!ours) {
                return false;
            }
        } catch {
            return false;
        }
    }
    try {
        const content = execFileSync('bash', [source, '--completion', shell], {
            encoding: 'utf8',
            timeout: 5000,
        });
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
        fs.writeFileSync(target, content, { mode: 0o644 });
        return true;
    } catch (error) {
        fileLog(`安装 ${shell} 补全失败：${error}`);
        return false;
    }
}

function installCli(context, force) {
    const setting = vscode.workspace.getConfiguration('vdiff').get('installCli', 'auto');
    if (!force && setting === 'off') {
        return { skipped: true };
    }
    if (!force && vscode.workspace.isTrusted === false) {
        fileLog('工作区未受信任，跳过 CLI 自动安装；可执行 vdiff: Install/Update CLI');
        return { skipped: true };
    }
    if (!context || typeof context.asAbsolutePath !== 'function') {
        return { skipped: true };
    }
    const source = context.asAbsolutePath(path.join('bin', 'vdiff'));
    if (!fs.existsSync(source)) {
        fileLog(`CLI 不存在：${source}`);
        return { skipped: true, target: CLI_PATH, completions: 0 };
    }

    let installed = false;
    let kept = false;
    try {
        fs.mkdirSync(CLI_DIR, { recursive: true, mode: 0o755 });
        const result = installCliFile(source);
        if (result === undefined) {
            kept = true;
            fileLog(`保留已有命令：${CLI_PATH}`);
        } else {
            installed = result;
        }
    } catch (error) {
        fileLog(`安装 vdiff CLI 失败：${error}`);
    }

    let completions = 0;
    for (const shell of Object.keys(COMPLETION_PATHS)) {
        if (writeCompletion(source, shell)) {
            completions += 1;
        }
    }
    fileLog(
        `cli installed=${installed} kept=${kept} completions=${completions} ` +
            `target=${CLI_PATH}`
    );
    return { installed, kept, completions, target: CLI_PATH };
}

function cliDirInPath() {
    return (process.env.PATH || '')
        .split(path.delimiter)
        .some((entry) => entry && path.resolve(entry) === path.resolve(CLI_DIR));
}

function cliPathHint() {
    return process.platform === 'win32'
        ? path.join('%USERPROFILE%', '.local', 'bin')
        : 'export PATH="$HOME/.local/bin:$PATH"';
}

function cliHostLabel() {
    return vscode.env.remoteName ? 'remote' : 'local';
}

function reportCliResult(message) {
    const host = cliHostLabel();
    if (cliDirInPath()) {
        vscode.window.showInformationMessage(`${message} (${host})`);
        return;
    }
    vscode.window
        .showWarningMessage(
            `${message} (${host}), but ${CLI_DIR} is not on the ${host} PATH; new terminals may not find vdiff.`,
            'Copy PATH setting'
        )
        .then((choice) => {
            if (choice === 'Copy PATH setting') {
                return vscode.env.clipboard.writeText(cliPathHint());
            }
        });
}

function parseRequest(buffer) {
    const parts = buffer.toString('utf8').split('\0');
    const version = parts[0];
    if (version !== 'VDIFF1' && version !== 'VDIFF2') {
        return null;
    }
    const panel = parts[1] === 'changes' ? 'changes' : 'diff';
    const repository = parts[2];
    const title = parts[3];
    const emptyTree = parts[4];
    const count = Number.parseInt(parts[5], 10);
    if (!repository || !emptyTree || !Number.isFinite(count) || count < 0) {
        return null;
    }
    const files = [];
    let index = version === 'VDIFF2' ? 7 : 6;
    for (let i = 0; i < count; i += 1) {
        files.push({
            leftRef: parts[index++],
            rightRef: parts[index++],
            leftPath: parts[index++],
            rightPath: parts[index++],
            title: parts[index++],
        });
    }
    const openMode =
        version === 'VDIFF2' && (parts[6] === 'reuse' || parts[6] === 'dedicated')
            ? parts[6]
            : '';
    return {
        panel,
        repository,
        title: title || 'Git diff',
        emptyTree,
        openMode,
        files,
    };
}

async function getGitApi() {
    for (let attempt = 0; attempt < 25; attempt += 1) {
        const extension = vscode.extensions.getExtension('vscode.git');
        if (extension) {
            const exports = extension.isActive
                ? extension.exports
                : await extension.activate();
            const api = exports && exports.getAPI ? exports.getAPI(1) : null;
            if (api) {
                return api;
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('未找到内置 Git 扩展');
}

function toGitUri(git, uri, ref) {
    if (typeof git.toGitUri === 'function') {
        return git.toGitUri(uri, ref);
    }
    return uri.with({ scheme: 'git', query: JSON.stringify({ path: uri.fsPath, ref }) });
}

function toUri(git, request, ref, relativePath) {
    const fileUri = vscode.Uri.file(path.join(request.repository, relativePath));
    if (ref === EMPTY_REF) {
        return toGitUri(git, fileUri, request.emptyTree);
    }
    if (ref === '') {
        return fileUri;
    }
    return toGitUri(git, fileUri, ref);
}

function statusOf(file) {
    if (file.leftRef === EMPTY_REF) {
        return 'A';
    }
    if (file.rightRef === EMPTY_REF) {
        return 'D';
    }
    return 'M';
}

function buildTreeItems(request) {
    const root = [];
    const directories = new Map();
    for (const file of request.files) {
        const relativePath = file.rightRef === EMPTY_REF ? file.leftPath : file.rightPath;
        const parts = relativePath.split('/');
        let parentItems = root;
        let parentKey = '';
        let absolute = request.repository;
        for (const part of parts.slice(0, -1)) {
            const key = `${parentKey}/${part}`;
            absolute = path.join(absolute, part);
            let folder = directories.get(key);
            if (!folder) {
                folder = new vscode.TreeItem(
                    part,
                    vscode.TreeItemCollapsibleState.Expanded
                );
                folder.iconPath = new vscode.ThemeIcon('folder');
                folder.contextValue = 'vdiffFolder';
                folder.children = [];
                directories.set(key, folder);
                parentItems.push(folder);
            }
            parentItems = folder.children;
            parentKey = key;
        }
        const item = new vscode.TreeItem(
            path.basename(relativePath),
            vscode.TreeItemCollapsibleState.None
        );
        item.description = statusOf(file);
        item.resourceUri = vscode.Uri.file(path.join(request.repository, relativePath));
        item.contextValue = 'vdiffFile';
        item.command = {
            command: 'vdiff.openFileDiff',
            title: 'Open Diff',
            arguments: [file],
        };
        parentItems.push(item);
    }
    compactTreeItems(root);
    return root;
}

function compactTreeItems(items) {
    for (const item of items) {
        if (item.contextValue !== 'vdiffFolder') {
            continue;
        }
        compactTreeItems(item.children);
        // 只有一个子目录时合并路径，避免 aa > bbb > ccc 这种单链。
        while (
            item.children.length === 1 &&
            item.children[0].contextValue === 'vdiffFolder'
        ) {
            const child = item.children[0];
            item.label = `${item.label}/${child.label}`;
            item.children = child.children;
        }
    }
}

class ChangesTreeProvider {
    constructor() {
        this.request = undefined;
        this.items = [];
        this.emitter = new vscode.EventEmitter();
        this.onDidChangeTreeData = this.emitter.event;
    }

    setRequest(request) {
        this.request = request;
        this.items = request ? buildTreeItems(request) : [];
        this.emitter.fire();
    }

    getTreeItem(item) {
        return item;
    }

    getChildren(item) {
        return item ? item.children || [] : this.items;
    }
}

function multiDiffSource(request) {
    return vscode.Uri.from({
        scheme: 'vdiff-refs',
        path: `${request.repository}/${request.title}`,
    });
}

function buildMultiDiffResources(git, request) {
    return request.files.map((file) => ({
        originalUri:
            file.leftRef === EMPTY_REF
                ? undefined
                : toUri(git, request, file.leftRef, file.leftPath),
        modifiedUri:
            file.rightRef === EMPTY_REF
                ? undefined
                : toUri(git, request, file.rightRef, file.rightPath),
    }));
}

async function openMultiDiff(git, request, revealFile) {
    const options = {
        multiDiffSourceUri: multiDiffSource(request),
        title: request.title,
        resources: buildMultiDiffResources(git, request),
    };
    if (revealFile) {
        options.reveal =
            revealFile.rightRef === EMPTY_REF
                ? {
                      originalUri: toUri(
                          git,
                          request,
                          revealFile.leftRef,
                          revealFile.leftPath
                      ),
                  }
                : {
                      modifiedUri: toUri(
                          git,
                          request,
                          revealFile.rightRef,
                          revealFile.rightPath
                      ),
                  };
    }
    await vscode.commands.executeCommand('_workbench.openMultiDiffEditor', options);
}

async function ensureRepository(git, request) {
    const root = vscode.Uri.file(request.repository);
    const repository = git.getRepository(root) || (await git.openRepository(root));
    if (!repository) {
        throw new Error(`Git 仓库未打开：${request.repository}`);
    }
    return repository;
}

async function openRequest(request) {
    const git = await getGitApi();
    await ensureRepository(git, request);
    const resources = request.files.map((file) => [
        toUri(git, request, file.leftRef, file.leftPath),
        toUri(git, request, file.rightRef, file.rightPath),
    ]);
    if (resources.length === 0) {
        return;
    }
    if (request.panel === 'changes') {
        try {
            await openMultiDiff(git, request);
            return;
        } catch (error) {
            log(`多文件面板不可用，改为逐文件打开：${error}`);
        }
    }
    for (let i = 0; i < resources.length; i += 1) {
        const [left, right] = resources[i];
        await vscode.commands.executeCommand(
            'vscode.diff',
            left,
            right,
            request.files[i].title || path.basename(right.path)
        );
    }
}

function showRequest(request) {
    if (treeProvider) {
        treeProvider.setRequest(request);
    }
    vscode.commands.executeCommand('setContext', 'vdiff.hasChanges', true);
    openRequest(request)
        .then(() => {
            if (reviewRepository) {
                void revealChangesView();
            }
        })
        .catch((error) => {
            log(`打开失败：${error && error.stack ? error.stack : error}`);
            if (!vscode.workspace.isTrusted) {
                vscode.window
                    .showWarningMessage(
                        'vdiff: 评审窗口未受信任，内置 Git 扩展不可用。请信任该 workspace 后重试。',
                        '管理信任'
                    )
                    .then((choice) => {
                        if (choice === '管理信任') {
                            return vscode.commands.executeCommand('workbench.trust.manage');
                        }
                    });
                return;
            }
            vscode.window.showErrorMessage(`vdiff: ${error.message ? error.message : error}`);
        });
}

async function revealChangesView() {
    try {
        if (reviewRepository) {
            await vscode.commands.executeCommand('workbench.view.extension.vdiff');
            await vscode.commands.executeCommand('vdiff.reviewChanges.focus');
        } else {
            await vscode.commands.executeCommand('workbench.view.explorer');
            await vscode.commands.executeCommand('vdiff.changes.focus');
        }
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        if (vscode.workspace.getConfiguration('vdiff').get('reviewMinimalUI', true)) {
            await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
        }
    } catch (error) {
        fileLog(`显示 Changes 视图失败：${error}`);
    }
}

function readQueue() {
    try {
        return fs.readdirSync(QUEUE_DIR);
    } catch {
        return [];
    }
}

function isInside(target, root) {
    const base = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    return target === root || target.startsWith(base);
}

const WORKSPACE_DIR = path.join(os.homedir(), '.cache', 'configfiles', 'vdiff', 'workspaces');

function reviewWindowSettings(minimal) {
    const settings = {
        'diffEditor.renderSideBySide': false,
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
    };
    if (!minimal) {
        return settings;
    }
    return {
        ...settings,
        'workbench.activityBar.location': 'hidden',
        'workbench.statusBar.visible': false,
        'workbench.editor.showTabs': 'none',
        'workbench.editor.empty.hint': 'hidden',
        'breadcrumbs.enabled': false,
        'editor.minimap.enabled': false,
        'workbench.layoutControl.enabled': false,
        'window.commandCenter': false,
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
    };
}

function vdiffWorkspaceFile(repository) {
    fs.mkdirSync(WORKSPACE_DIR, { recursive: true, mode: 0o700 });
    const minimal = vscode.workspace
        .getConfiguration('vdiff')
        .get('reviewMinimalUI', true);
    const key = crypto
        .createHash('sha1')
        .update(repository)
        .digest('hex')
        .slice(0, 12);
    const root = path.join(WORKSPACE_DIR, `review-${key}`);
    const emptyFolder = path.join(root, 'empty');
    fs.mkdirSync(emptyFolder, { recursive: true, mode: 0o700 });
    const file = path.join(WORKSPACE_DIR, `review-${key}.code-workspace`);
    const content = {
        // 评审窗口只挂一个空目录，不加载项目；仓库由扩展通过 Git API 打开。
        folders: [{ path: emptyFolder }],
        settings: reviewWindowSettings(minimal),
    };
    fs.writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`);
    fs.writeFileSync(`${file}.repo`, `${repository}\n`);
    return file;
}

function reviewRepositoryFor(workspaceFile) {
    if (!workspaceFile || !isInside(workspaceFile.fsPath, WORKSPACE_DIR)) {
        return undefined;
    }
    try {
        return fs.readFileSync(`${workspaceFile.fsPath}.repo`, 'utf8').trim() || undefined;
    } catch {
        return undefined;
    }
}

function processRequest(name) {
    if (!name.endsWith('.req') && !name.endsWith('.delegated')) {
        return;
    }
    const file = path.join(QUEUE_DIR, name);
    let buffer;
    let stats;
    try {
        stats = fs.statSync(file);
        buffer = fs.readFileSync(file);
    } catch {
        return;
    }
    if (Date.now() - stats.mtimeMs > MAX_REQUEST_AGE_MS) {
        try {
            fs.unlinkSync(file);
        } catch {}
        log(`忽略过期请求：${name}`);
        return;
    }
    const request = parseRequest(buffer);
    if (!request) {
        try {
            fs.unlinkSync(file);
        } catch {}
        log(`忽略无效请求：${name}`);
        return;
    }
    const workspaceFile = vscode.workspace.workspaceFile;
    const isReviewWindow =
        !!workspaceFile && isInside(workspaceFile.fsPath, WORKSPACE_DIR);
    const reviewRepo = reviewRepository || reviewRepositoryFor(workspaceFile);
    if (isReviewWindow && reviewRepo && request.repository !== reviewRepo) {
        fileLog(
            `skip ${name}: review window repo=${reviewRepo} request repo=${request.repository}`
        );
        return;
    }
    const configuredMode = vscode.workspace
        .getConfiguration('vdiff')
        .get('openMode', 'dedicated');
    const openMode =
        request.openMode || (configuredMode === 'reuse' ? 'reuse' : 'dedicated');
    fileLog(
        `request ${name} panel=${request.panel} repo=${request.repository} ` +
            `workspace=${workspaceFile ? workspaceFile.fsPath : '-'} ` +
            `reviewWindow=${isReviewWindow} openMode=${openMode}`
    );
    if (isReviewWindow) {
        try {
            fs.unlinkSync(file);
        } catch {}
        showRequest(request);
        return;
    }
    if (name.endsWith('.delegated')) {
        return;
    }
    if (openMode === 'reuse') {
        // 先删除再处理：多个窗口同时收到请求时只有一个能成功认领。
        try {
            fs.unlinkSync(file);
        } catch {
            return;
        }
        fileLog(`reuse in current window: ${file}`);
        showRequest(request);
        return;
    }
    // 原子认领请求，避免多个窗口重复开窗。
    const claimed = file.replace(/\.req$/, '.delegated');
    try {
        fs.renameSync(file, claimed);
    } catch {
        return;
    }
    // 新开一个带 inline diff 设置的专用 workspace 窗口。
    const reviewFile = vdiffWorkspaceFile(request.repository);
    vscode.commands.executeCommand(
        'vscode.openFolder',
        vscode.Uri.file(reviewFile),
        { forceNewWindow: true }
    );
}

function scanQueue() {
    for (const name of readQueue()) {
        processRequest(name);
    }
}

function activate(context) {
    fs.mkdirSync(QUEUE_DIR, { recursive: true, mode: 0o700 });
    reviewRepository = reviewRepositoryFor(vscode.workspace.workspaceFile);
    fileLog(
        `activate v${EXTENSION_VERSION} remote=${vscode.env.remoteName || '-'} ` +
            `workspace=${vscode.workspace.workspaceFile ? vscode.workspace.workspaceFile.fsPath : '-'} ` +
            `reviewRepo=${reviewRepository || '-'} ` +
            `folders=${(vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath).join(',')}`
    );
    try {
        const result = installCli(context);
        if (result && result.installed) {
            reportCliResult(`vdiff CLI installed: ${result.target}`);
        }
    } catch (error) {
        fileLog(`CLI 自动安装失败：${error}`);
    }
    treeProvider = new ChangesTreeProvider();
    context.subscriptions.push(
        vscode.window.createTreeView('vdiff.changes', {
            treeDataProvider: treeProvider,
            showCollapseAll: true,
        })
    );
    context.subscriptions.push(
        vscode.window.createTreeView('vdiff.reviewChanges', {
            treeDataProvider: treeProvider,
            showCollapseAll: true,
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('vdiff.installCli', async () => {
            const result = installCli(context, true);
            const target = result && result.target ? result.target : CLI_PATH;
            const kept = result && result.kept ? ' (existing command kept)' : '';
            reportCliResult(
                `vdiff CLI ${target}${kept}; completion files: ${result ? result.completions : 0}`
            );
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('vdiff.openFileDiff', async (file) => {
            const request = treeProvider.request;
            if (!request) {
                return;
            }
            const git = await getGitApi();
            await ensureRepository(git, request);
            try {
                // 定位到多文件面板里的这个文件，保留跨文件 next/prev 导航。
                await openMultiDiff(git, request, file);
                return;
            } catch (error) {
                log(`定位多文件面板失败，改为单文件 diff：${error}`);
            }
            const emptyUri = (relativePath) =>
                toGitUri(
                    git,
                    vscode.Uri.file(path.join(request.repository, relativePath)),
                    request.emptyTree
                );
            const left =
                file.leftRef === EMPTY_REF
                    ? emptyUri(file.leftPath)
                    : toUri(git, request, file.leftRef, file.leftPath);
            const right =
                file.rightRef === EMPTY_REF
                    ? emptyUri(file.rightPath)
                    : toUri(git, request, file.rightRef, file.rightPath);
            await vscode.commands.executeCommand('vscode.diff', left, right, file.title);
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('vdiff.ping', async () => {
            const folders = (vscode.workspace.workspaceFolders || [])
                .map((folder) => folder.uri.fsPath)
                .join(', ');
            const openMode = vscode.workspace
                .getConfiguration('vdiff')
                .get('openMode', 'dedicated');
            vscode.window.showInformationMessage(
                `Git Diff Panel (vdiff) ${EXTENSION_VERSION} 已加载；` +
                    `workspace=${vscode.workspace.workspaceFile ? vscode.workspace.workspaceFile.fsPath : '-'}；` +
                    `folders=${folders || '-'}；openMode=${openMode}；cli=${CLI_PATH}`
            );
        })
    );
    scanQueue();
    watcher = fs.watch(QUEUE_DIR, { persistent: false }, scanQueue);
    context.subscriptions.push({ dispose: () => watcher && watcher.close() });
}

function deactivate() {
    if (watcher) {
        watcher.close();
        watcher = undefined;
    }
}

module.exports = { activate, deactivate };
