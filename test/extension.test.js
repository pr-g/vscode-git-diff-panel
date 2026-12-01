'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Module = require('node:module');

const calls = [];
const errors = [];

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
        workspaceFile: undefined,
        workspaceFolders: undefined,
        getConfiguration: () => ({ get: () => undefined }),
    },
    window: {
        createOutputChannel: () => ({ appendLine() {} }),
        showErrorMessage: (message) => errors.push(message),
    },
    commands: {
        executeCommand: async (command, ...args) => {
            calls.push({ command, args });
        },
    },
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

function manifest({ panel = 'changes', repo, title = 'a...b', files }) {
    const fields = ['VDIFF1', panel, repo, title, 'empty-tree-sha', String(files.length)];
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

function setup(home, workspaceFile, folders) {
    process.env.HOME = home;
    fs.mkdirSync(path.join(home, '.cache', 'configfiles', 'vdiff', 'requests'), {
        recursive: true,
    });
    vscode.workspace.workspaceFile = workspaceFile;
    vscode.workspace.workspaceFolders = folders;
    calls.length = 0;
    errors.length = 0;
    delete require.cache[require.resolve('../extension.js')];
    return require('../extension.js');
}

function activate(extension) {
    extension.activate({ subscriptions: [] });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const folder = (fsPath) => ({ uri: fileUri(fsPath), name: path.basename(fsPath), index: 0 });

test('review window opens multi diff editor with file tree resources', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const workspace = fileUri(
        path.join(home, '.cache', 'configfiles', 'vdiff', 'workspaces', 'repo.code-workspace')
    );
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
                { leftRef: '-', rightRef: 'feat', leftPath: 'a.txt', rightPath: 'a.txt', title: 'a' },
                { leftRef: 'base', rightRef: 'feat', leftPath: 'b.txt', rightPath: 'b.txt', title: 'b' },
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
    assert.equal(fs.existsSync(requestFile), false);
    assert.deepEqual(errors, []);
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
    assert.match(content.folders[0].path, /empty$/);
    assert.ok(fs.existsSync(content.folders[0].path));
    assert.equal(fs.existsSync(requestFile), false);
    assert.ok(fs.existsSync(requestFile.replace(/\.req$/, '.delegated')));
    assert.deepEqual(errors, []);
});

test('per-file panel opens vscode.diff with git uris', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vdiff-test-'));
    const workspace = fileUri(
        path.join(home, '.cache', 'configfiles', 'vdiff', 'workspaces', 'repo.code-workspace')
    );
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
