'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { version: EXTENSION_VERSION } = require('./package.json');

const QUEUE_DIR = path.join(os.homedir(), '.cache', 'configfiles', 'vdiff', 'requests');
const LOG_FILE = path.join(os.homedir(), '.cache', 'configfiles', 'vdiff', 'extension.log');
const EMPTY_REF = '-';
const MAX_REQUEST_AGE_MS = 5 * 60 * 1000;

let channel;
let watcher;
let treeProvider;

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

function parseRequest(buffer) {
    const parts = buffer.toString('utf8').split('\0');
    if (parts[0] !== 'VDIFF1') {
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
    let index = 6;
    for (let i = 0; i < count; i += 1) {
        files.push({
            leftRef: parts[index++],
            rightRef: parts[index++],
            leftPath: parts[index++],
            rightPath: parts[index++],
            title: parts[index++],
        });
    }
    return { panel, repository, title: title || 'Git diff', emptyTree, files };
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
// 评审窗口布局变更时改这个版本号，避免复用旧布局的窗口。
const WORKSPACE_REVISION = '2';

function vdiffWorkspaceFile(repository) {
    fs.mkdirSync(WORKSPACE_DIR, { recursive: true, mode: 0o700 });
    const key = crypto
        .createHash('sha1')
        .update(`${repository}|${WORKSPACE_REVISION}`)
        .digest('hex')
        .slice(0, 12);
    const root = path.join(WORKSPACE_DIR, `${path.basename(repository)}-${key}`);
    const emptyFolder = path.join(root, 'empty');
    fs.mkdirSync(emptyFolder, { recursive: true, mode: 0o700 });
    const file = path.join(WORKSPACE_DIR, `${path.basename(repository)}-${key}.code-workspace`);
    const content = {
        // 评审窗口只挂一个空目录，不加载项目；仓库由扩展通过 Git API 打开。
        folders: [{ path: emptyFolder }],
        settings: { 'diffEditor.renderSideBySide': false },
    };
    fs.writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`);
    return file;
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
    fileLog(
        `request ${name} panel=${request.panel} repo=${request.repository} ` +
            `workspace=${workspaceFile ? workspaceFile.fsPath : '-'} ` +
            `reviewWindow=${isReviewWindow}`
    );
    if (isReviewWindow) {
        try {
            fs.unlinkSync(file);
        } catch {}
        if (treeProvider) {
            treeProvider.setRequest(request);
        }
        vscode.commands.executeCommand('setContext', 'vdiff.hasChanges', true);
        openRequest(request).catch((error) => {
            log(`打开失败：${error && error.stack ? error.stack : error}`);
            vscode.window.showErrorMessage(`vdiff: ${error.message ? error.message : error}`);
        });
        return;
    }
    if (name.endsWith('.delegated')) {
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
    fileLog(
        `activate v${EXTENSION_VERSION} remote=${vscode.env.remoteName || '-'} ` +
            `workspace=${vscode.workspace.workspaceFile ? vscode.workspace.workspaceFile.fsPath : '-'} ` +
            `folders=${(vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath).join(',')}`
    );
    treeProvider = new ChangesTreeProvider();
    context.subscriptions.push(
        vscode.window.createTreeView('vdiff.changes', {
            treeDataProvider: treeProvider,
            showCollapseAll: true,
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
            vscode.window.showInformationMessage(
                `Git Diff Panel (vdiff) ${EXTENSION_VERSION} 已加载；` +
                    `workspace=${vscode.workspace.workspaceFile ? vscode.workspace.workspaceFile.fsPath : '-'}；` +
                    `folders=${folders || '-'}`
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
