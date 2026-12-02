'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Module = require('node:module');

const calls = [];
const errors = [];
const messages = [];
const registered = {};
let capturedProvider;
let configuration = {};

class TreeItem {
    constructor(label, collapsibleState) {
        this.label = label;
        this.collapsibleState = collapsibleState;
    }
}

class EventEmitter {
    constructor() {
        this.event = () => ({ dispose() {} });
    }
    fire() {}
}

function fileUri(fsPath) {
    return {
        scheme: 'file',
        path: fsPath,
        fsPath,
        with(change) {
            return { ...this, ...change };
        },
        toString() {
            return `file://${fsPath}`;
        },
    };
}

const vscode = {
    Uri: {
        file: fileUri,
        from({ scheme, path: fsPath }) {
            return { scheme, path: fsPath, fsPath, toString: () => `${scheme}:${fsPath}` };
        },
    },
    env: { remoteName: 'ssh-remote' },
    workspace: {
        isTrusted: true,
        workspaceFile: undefined,
        workspaceFolders: undefined,
        getConfiguration: () => ({
            get: (key, fallback) =>
                key in configuration ? configuration[key] : fallback,
        }),
    },
    window: {
        createOutputChannel: () => ({ appendLine() {} }),
        showErrorMessage: (message) => errors.push(message),
        showInformationMessage: (message) => messages.push(message),
        showWarningMessage: (message) => messages.push(message),
        createTreeView: (id, options) => {
            capturedProvider = options.treeDataProvider;
            return { dispose() {} };
        },
    },
    commands: {
        registerCommand: (id, handler) => {
            registered[id] = handler;
            return { dispose() {} };
        },
        executeCommand: async (command, ...args) => {
            calls.push({ command, args });
        },
    },
    TreeItem,
    TreeItemCollapsibleState: { None: 0, Expanded: 1 },
    ThemeIcon: class ThemeIcon {
        constructor(id) {
            this.id = id;
        }
    },
    EventEmitter,
    extensions: {
        getExtension: (id) =>
            id === 'vscode.git'
                ? {
                      isActive: true,
                      activate: async () => gitExports,
                      exports: gitExports,
                  }
                : undefined,
    },
};

const gitExports = {
    getAPI: () => ({
        getRepository: () => ({}),
        openRepository: async () => ({}),
        toGitUri: (uri, ref) => ({
            scheme: 'git',
            path: uri.fsPath,
            ref,
            toString: () => `git:${uri.fsPath}?ref=${ref}`,
        }),
    }),
};

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
    if (request === 'vscode') {
        return vscode;
    }
    return originalLoad.call(this, request, parent, isMain);
};

function manifest({
    panel = 'changes',
    repo,
    title = 'a...b',
    files,
    openMode = '',
    version = 'VDIFF2',
}) {
    const fields = [version, panel, repo, title, 'empty-tree-sha', String(files.length)];
    if (version === 'VDIFF2') {
        fields.push(openMode);
    }
    for (const file of files) {
        fields.push(
            file.leftRef,
            file.rightRef,
            file.leftPath,
            file.rightPath,
            file.title
        );
    }
    return Buffer.from(fields.join('\0') + '\0', 'utf8');
}

function setup(home, workspaceFile, folders, config = {}) {
    process.env.HOME = home;
    fs.mkdirSync(path.join(home, '.cache', 'configfiles', 'vdiff', 'requests'), {
        recursive: true,
    });
    vscode.workspace.workspaceFile = workspaceFile;
    vscode.workspace.workspaceFolders = folders;
    configuration = config;
    calls.length = 0;
    errors.length = 0;
    messages.length = 0;
    delete require.cache[require.resolve('../extension.js')];
    return require('../extension.js');
}

function activate(extension, context = { subscriptions: [] }) {
    extension.activate(context);
    return context;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const folder = (fsPath) => ({ uri: fileUri(fsPath), name: path.basename(fsPath), index: 0 });

test('review window opens multi diff editor with file tree resources', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const workspace = fileUri(
        path.join(home, '.cache', 'configfiles', 'vdiff', 'workspaces', 'repo.code-workspace')
    );
    fs.mkdirSync(path.dirname(workspace.fsPath), { recursive: true });
    fs.writeFileSync(`${workspace.fsPath}.repo`, '/repo\n');
    const extension = setup(home, workspace, [folder('/empty')]);
    const requestFile = path.join(
        home,
        '.cache',
        'configfiles',
        'vdiff',
        'requests',
        'req-1.delegated'
    );
    fs.writeFileSync(
        requestFile,
        manifest({
            repo: '/repo',
            files: [
                {
                    leftRef: '-',
                    rightRef: 'feat',
                    leftPath: 'aa/bbb/ccc/a.txt',
                    rightPath: 'aa/bbb/ccc/a.txt',
                    title: 'a',
                },
                {
                    leftRef: 'base',
                    rightRef: 'feat',
                    leftPath: 'aa/bbb/ddd/b.txt',
                    rightPath: 'aa/bbb/ddd/b.txt',
                    title: 'b',
                },
            ],
        })
    );

    activate(extension);
    await delay(50);

    const opened = calls.find((call) => call.command === '_workbench.openMultiDiffEditor');
    assert.ok(opened, JSON.stringify(calls));
    const options = opened.args[0];
    assert.equal(options.title, 'a...b');
    assert.equal(options.resources.length, 2);
    assert.equal(options.resources[0].originalUri, undefined);
    assert.equal(options.resources[0].modifiedUri.scheme, 'git');
    assert.equal(options.resources[1].originalUri.ref, 'base');
    assert.equal(options.resources[1].modifiedUri.ref, 'feat');
    assert.equal(options.multiDiffSourceUri.scheme, 'vdiff-refs');
    const roots = capturedProvider.getChildren();
    assert.equal(roots.length, 1);
    assert.equal(roots[0].label, 'aa/bbb');
    const level2 = capturedProvider.getChildren(roots[0]);
    assert.deepEqual(
        level2.map((item) => item.label),
        ['ccc', 'ddd']
    );
    const cccFiles = capturedProvider.getChildren(level2[0]);
    assert.equal(cccFiles[0].label, 'a.txt');
    assert.equal(cccFiles[0].description, 'A');
    assert.equal(cccFiles[0].command.command, 'vdiff.openFileDiff');
    const dddFiles = capturedProvider.getChildren(level2[1]);
    assert.equal(dddFiles[0].label, 'b.txt');
    assert.ok(
        calls.some(
            (call) =>
                call.command === 'setContext' &&
                call.args[0] === 'vdiff.hasChanges' &&
                call.args[1] === true
        )
    );
    assert.equal(fs.existsSync(requestFile), false);
    assert.ok(
        calls.some((call) => call.command === 'multiDiffEditor.viewFileListAsTree')
    );
    assert.ok(
        calls.some((call) => call.command === 'multiDiffEditor.positionFileListRight')
    );
    assert.ok(
        calls.some((call) => call.command === 'workbench.action.closeSidebar')
    );
    assert.ok(
        calls.some(
            (call) => call.command === 'workbench.action.focusActiveEditorGroup'
        )
    );
    assert.ok(
        calls.some((call) => call.command === 'workbench.action.closeAuxiliaryBar')
    );
    assert.deepEqual(errors, []);

    calls.length = 0;
    await registered['vdiff.openFileDiff'](cccFiles[0].command.arguments[0]);
    await delay(20);
    const revealCall = calls.find(
        (call) => call.command === '_workbench.openMultiDiffEditor'
    );
    assert.ok(revealCall, JSON.stringify(calls));
    assert.equal(revealCall.args[0].reveal.modifiedUri.scheme, 'git');
    assert.equal(revealCall.args[0].reveal.modifiedUri.ref, 'feat');
});

test('plain window claims request and opens review workspace', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const extension = setup(home, undefined, [folder('/work')]);
    const requestFile = path.join(
        home,
        '.cache',
        'configfiles',
        'vdiff',
        'requests',
        'req-2.req'
    );
    fs.writeFileSync(
        requestFile,
        manifest({
            repo: '/repo',
            files: [
                { leftRef: 'base', rightRef: 'feat', leftPath: 'a.txt', rightPath: 'a.txt', title: 'a' },
            ],
        })
    );

    activate(extension);
    await delay(50);

    const opened = calls.find((call) => call.command === 'vscode.openFolder');
    assert.ok(opened, JSON.stringify(calls));
    assert.equal(opened.args[1].forceNewWindow, true);
    const workspaceFile = opened.args[0].fsPath;
    const content = JSON.parse(fs.readFileSync(workspaceFile, 'utf8'));
    assert.equal(content.settings['diffEditor.renderSideBySide'], false);
    assert.equal(
        content.settings['workbench.secondarySideBar.defaultVisibility'],
        'hidden'
    );
    assert.equal(content.settings['workbench.activityBar.location'], 'hidden');
    assert.equal(content.settings['workbench.statusBar.visible'], false);
    assert.equal(content.settings['workbench.editor.showTabs'], 'none');
    assert.equal(fs.readFileSync(`${workspaceFile}.repo`, 'utf8').trim(), '/repo');
    assert.match(content.folders[0].path, /empty$/);
    assert.ok(fs.existsSync(content.folders[0].path));
    assert.equal(fs.existsSync(requestFile), false);
    assert.ok(fs.existsSync(requestFile.replace(/\.req$/, '.delegated')));
    assert.deepEqual(errors, []);
});

test('review window honors vdiff.review.minimalUI=false', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const extension = setup(home, undefined, [folder('/work')], {
        reviewMinimalUI: false,
    });
    const requestFile = path.join(
        home,
        '.cache',
        'configfiles',
        'vdiff',
        'requests',
        'req-minimal.req'
    );
    fs.writeFileSync(
        requestFile,
        manifest({
            repo: '/repo',
            files: [
                {
                    leftRef: 'base',
                    rightRef: 'feat',
                    leftPath: 'a.txt',
                    rightPath: 'a.txt',
                    title: 'a',
                },
            ],
        })
    );

    activate(extension);
    await delay(50);

    const opened = calls.find((call) => call.command === 'vscode.openFolder');
    assert.ok(opened, JSON.stringify(calls));
    const content = JSON.parse(fs.readFileSync(opened.args[0].fsPath, 'utf8'));
    assert.equal(content.settings['diffEditor.renderSideBySide'], false);
    assert.equal(
        content.settings['workbench.secondarySideBar.defaultVisibility'],
        'hidden'
    );
    assert.equal(content.settings['workbench.activityBar.location'], undefined);
    assert.equal(content.settings['workbench.statusBar.visible'], undefined);
    assert.deepEqual(errors, []);
});

test('per-file panel opens vscode.diff with git uris', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const workspace = fileUri(
        path.join(home, '.cache', 'configfiles', 'vdiff', 'workspaces', 'repo.code-workspace')
    );
    fs.mkdirSync(path.dirname(workspace.fsPath), { recursive: true });
    fs.writeFileSync(`${workspace.fsPath}.repo`, '/repo\n');
    const extension = setup(home, workspace, [folder('/empty')]);
    const requestFile = path.join(
        home,
        '.cache',
        'configfiles',
        'vdiff',
        'requests',
        'req-3.delegated'
    );
    fs.writeFileSync(
        requestFile,
        manifest({
            panel: 'diff',
            repo: '/repo',
            files: [
                { leftRef: 'base', rightRef: 'feat', leftPath: 'a.txt', rightPath: 'a.txt', title: 'a (base) ↔ a (feat)' },
            ],
        })
    );

    activate(extension);
    await delay(50);

    const opened = calls.find((call) => call.command === 'vscode.diff');
    assert.ok(opened, JSON.stringify(calls));
    assert.equal(opened.args[0].scheme, 'git');
    assert.equal(opened.args[0].ref, 'base');
    assert.equal(opened.args[1].ref, 'feat');
    assert.equal(opened.args[2], 'a (base) ↔ a (feat)');
    assert.deepEqual(errors, []);
});

test('review window ignores requests for another repository', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const workspace = fileUri(
        path.join(home, '.cache', 'configfiles', 'vdiff', 'workspaces', 'repo-a.code-workspace')
    );
    fs.mkdirSync(path.dirname(workspace.fsPath), { recursive: true });
    fs.writeFileSync(`${workspace.fsPath}.repo`, '/repo-a\n');
    const extension = setup(home, workspace, [folder('/empty')]);
    const requestFile = path.join(
        home,
        '.cache',
        'configfiles',
        'vdiff',
        'requests',
        'req-other.req'
    );
    fs.writeFileSync(
        requestFile,
        manifest({
            repo: '/repo-b',
            files: [
                {
                    leftRef: 'base',
                    rightRef: 'feat',
                    leftPath: 'a.txt',
                    rightPath: 'a.txt',
                    title: 'a',
                },
            ],
        })
    );

    activate(extension);
    await delay(50);

    assert.equal(
        calls.some((call) => call.command === '_workbench.openMultiDiffEditor'),
        false
    );
    assert.ok(fs.existsSync(requestFile));
    assert.deepEqual(errors, []);
});

test('reuse setting opens the diff in the receiving window', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const extension = setup(home, undefined, [folder('/work')], {
        openMode: 'reuse',
    });
    const requestFile = path.join(
        home,
        '.cache',
        'configfiles',
        'vdiff',
        'requests',
        'req-reuse.req'
    );
    fs.writeFileSync(
        requestFile,
        manifest({
            repo: '/repo',
            files: [
                {
                    leftRef: 'base',
                    rightRef: 'feat',
                    leftPath: 'a.txt',
                    rightPath: 'a.txt',
                    title: 'a',
                },
            ],
        })
    );

    activate(extension);
    await delay(50);

    const opened = calls.find(
        (call) => call.command === '_workbench.openMultiDiffEditor'
    );
    assert.ok(opened, JSON.stringify(calls));
    assert.equal(
        calls.some((call) => call.command === 'vscode.openFolder'),
        false
    );
    assert.equal(fs.existsSync(requestFile), false);
    assert.equal(capturedProvider.getChildren().length, 1);
    assert.deepEqual(errors, []);
});

test('request open mode overrides the dedicated setting', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const extension = setup(home, undefined, [folder('/work')], {
        openMode: 'dedicated',
    });
    const requestFile = path.join(
        home,
        '.cache',
        'configfiles',
        'vdiff',
        'requests',
        'req-reuse-2.req'
    );
    fs.writeFileSync(
        requestFile,
        manifest({
            repo: '/repo',
            openMode: 'reuse',
            files: [
                {
                    leftRef: 'base',
                    rightRef: 'feat',
                    leftPath: 'a.txt',
                    rightPath: 'a.txt',
                    title: 'a',
                },
            ],
        })
    );

    activate(extension);
    await delay(50);

    assert.ok(
        calls.find((call) => call.command === '_workbench.openMultiDiffEditor'),
        JSON.stringify(calls)
    );
    assert.equal(
        calls.some((call) => call.command === 'vscode.openFolder'),
        false
    );
    assert.deepEqual(errors, []);
});

test('activation installs the bundled CLI and shell completion', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const extensionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-ext-'));
    fs.mkdirSync(path.join(extensionDir, 'bin'), { recursive: true });
    const source = path.join(extensionDir, 'bin', 'vdiff');
    fs.copyFileSync(
        path.join(__dirname, '..', 'bin', 'vdiff'),
        source
    );
    fs.chmodSync(source, 0o755);

    const extension = setup(home, undefined, [folder('/work')], {
        installCli: 'auto',
    });
    activate(extension, {
        subscriptions: [],
        asAbsolutePath: (relative) => path.join(extensionDir, relative),
    });
    await delay(300);

    const target = path.join(home, '.local', 'bin', 'vdiff');
    const targetStat = fs.lstatSync(target);
    assert.ok(targetStat.isFile(), target);
    assert.equal(fs.readFileSync(target, 'utf8'), fs.readFileSync(source, 'utf8'));
    const completion = path.join(
        home,
        '.local',
        'share',
        'bash-completion',
        'completions',
        'vdiff'
    );
    assert.ok(fs.existsSync(completion), completion);
    assert.match(fs.readFileSync(completion, 'utf8'), /_vdiff_complete/);
    assert.deepEqual(errors, []);
});

test('activation migrates a versioned CLI symlink to a stable copy', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const oldExtensionDir = path.join(
        home,
        'extensions',
        'pr-g.git-diff-panel-0.7.4'
    );
    fs.mkdirSync(path.join(oldExtensionDir, 'bin'), { recursive: true });
    const oldSource = path.join(oldExtensionDir, 'bin', 'vdiff');
    fs.copyFileSync(path.join(__dirname, '..', 'bin', 'vdiff'), oldSource);
    fs.chmodSync(oldSource, 0o755);

    const target = path.join(home, '.local', 'bin', 'vdiff');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(oldSource, target);

    const extensionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-ext-'));
    fs.mkdirSync(path.join(extensionDir, 'bin'), { recursive: true });
    const source = path.join(extensionDir, 'bin', 'vdiff');
    fs.copyFileSync(path.join(__dirname, '..', 'bin', 'vdiff'), source);
    fs.chmodSync(source, 0o755);

    const extension = setup(home, undefined, [folder('/work')], {
        installCli: 'auto',
    });
    activate(extension, {
        subscriptions: [],
        asAbsolutePath: (relative) => path.join(extensionDir, relative),
    });
    await delay(300);

    const targetStat = fs.lstatSync(target);
    assert.ok(targetStat.isFile(), target);
    assert.equal(fs.readFileSync(target, 'utf8'), fs.readFileSync(source, 'utf8'));
    assert.deepEqual(errors, []);
});
