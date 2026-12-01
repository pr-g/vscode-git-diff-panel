#!/usr/bin/env bash
set -euo pipefail

source_dir="$(cd "$(dirname "$(readlink "${BASH_SOURCE[0]}" 2>/dev/null || printf '%s' "${BASH_SOURCE[0]}")")" && pwd)"
force=0

usage() {
    cat <<'EOF'
用法：./install.sh [--force]

打包 VSIX 并安装到本机 VS Code / Remote-SSH 的扩展目录。
安装后需要重载 VS Code 窗口（Developer: Reload Window）。
EOF
}

case "${1:-}" in
    -h | --help)
        usage
        exit 0
        ;;
    --force)
        force=1
        ;;
    "")
        ;;
    *)
        printf 'install-git-diff-panel: 未知参数：%s\n' "${1}" >&2
        usage >&2
        exit 2
        ;;
esac

if [ ! -f "${source_dir}/package.json" ]; then
    printf 'install-git-diff-panel: 缺少插件源码：%s\n' "${source_dir}" >&2
    exit 1
fi

if ! command -v npx >/dev/null 2>&1; then
    printf 'install-git-diff-panel: 需要 npx（Node.js）来打包 VSIX\n' >&2
    exit 127
fi

manifest="${source_dir}/package.json"
extension_name="$(node -e 'process.stdout.write(require(process.argv[1]).name)' "${manifest}")"
extension_publisher="$(node -e 'process.stdout.write(require(process.argv[1]).publisher)' "${manifest}")"
version="$(node -e 'process.stdout.write(require(process.argv[1]).version)' "${manifest}")"
if [ -z "${extension_name}" ] || [ -z "${extension_publisher}" ] || [ -z "${version}" ]; then
    printf 'install-git-diff-panel: 无法读取 package.json 的 name/publisher/version\n' >&2
    exit 1
fi
extension_id="${extension_publisher}.${extension_name}"
legacy_id="local.vdiff-panel"

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT
vsix="${tmp}/${extension_name}-${version}.vsix"

if ! (cd "${source_dir}" && npx --yes @vscode/vsce package \
    --out "${vsix}" >/dev/null); then
    printf 'install-git-diff-panel: VSIX 打包失败\n' >&2
    exit 1
fi

installed=0

server=""
for candidate in \
    "${HOME}"/.vscode-server/cli/servers/*/server/bin/code-server \
    "${HOME}"/.vscode-server/bin/*/bin/code-server
do
    [ -x "${candidate}" ] || continue
    if [ -z "${server}" ] || [ "${candidate}" -nt "${server}" ]; then
        server="${candidate}"
    fi
done
if [ -n "${server}" ] && [ -x "${server}" ]; then
    if [ "${force}" = "1" ]; then
        "${server}" --extensions-dir "${HOME}/.vscode-server/extensions" \
            --install-extension "${vsix}" --force
    else
        "${server}" --extensions-dir "${HOME}/.vscode-server/extensions" \
            --install-extension "${vsix}"
    fi
    if [ "${legacy_id}" != "${extension_id}" ]; then
        "${server}" --extensions-dir "${HOME}/.vscode-server/extensions" \
            --uninstall-extension "${legacy_id}" >/dev/null 2>&1 || true
    fi
    installed=1
fi

# code-server 没有 --profile，安装后把条目同步到现有 profile。
profiles_dir="${HOME}/.vscode-server/data/User/profiles"
if [ -f "${HOME}/.vscode-server/extensions/extensions.json" ] &&
    [ -d "${profiles_dir}" ] && command -v node >/dev/null 2>&1; then
    node - "${HOME}/.vscode-server/extensions/extensions.json" "${profiles_dir}" "${extension_id}" "${legacy_id}" <<'NODE'
const fs = require('fs');
const path = require('path');
const [registry, profilesDir, extensionId, legacyId] = process.argv.slice(2);
const entry = (JSON.parse(fs.readFileSync(registry, 'utf8')) || []).find(
    (item) => item.identifier && item.identifier.id === extensionId
);
if (entry) {
    for (const name of fs.readdirSync(profilesDir)) {
        const file = path.join(profilesDir, name, 'extensions.json');
        let data = [];
        try {
            data = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {}
        data = data.filter(
            (item) =>
                item.identifier &&
                item.identifier.id !== extensionId &&
                item.identifier.id !== legacyId
        );
        data.push(entry);
        fs.writeFileSync(file, `${JSON.stringify(data, null, '\t')}\n`);
    }
}
NODE
fi

if command -v code >/dev/null 2>&1 && [ -d "${HOME}/.vscode/extensions" ]; then
    if [ "${force}" = "1" ]; then
        code --install-extension "${vsix}" --force
    else
        code --install-extension "${vsix}"
    fi
    if [ "${legacy_id}" != "${extension_id}" ]; then
        code --uninstall-extension "${legacy_id}" >/dev/null 2>&1 || true
    fi
    installed=1
fi

if [ "${installed}" = "0" ]; then
    printf 'install-git-diff-panel: 未找到可安装的 VS Code 服务端或本机 code 命令\n' >&2
    exit 1
fi

# 先放一个 CLI 软链，重载窗口后插件还会补齐 shell 补全。
cli_dir="${HOME}/.local/bin"
cli_target="${cli_dir}/vdiff"
if [ ! -e "${cli_target}" ] && [ ! -L "${cli_target}" ]; then
    mkdir -p "${cli_dir}"
    ln -s "${source_dir}/bin/vdiff" "${cli_target}"
    printf '已安装 CLI：%s -> %s\n' "${cli_target}" "${source_dir}/bin/vdiff"
else
    printf '保留已有 CLI：%s\n' "${cli_target}"
fi

printf '安装完成；重载 VS Code 窗口后生效。\n'
