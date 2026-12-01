#!/usr/bin/env bash
set -euo pipefail

source_dir="$(cd "$(dirname "$(readlink "${BASH_SOURCE[0]}" 2>/dev/null || printf '%s' "${BASH_SOURCE[0]}")")" && pwd)"
force=0

usage() {
    cat <<'EOF'
用法：install-vdiff-extension [--force]

把 configs/vscode/vdiff-panel 安装到本机 VS Code / Remote-SSH 的扩展目录。
目标已存在时默认保留并提示，--force 才覆盖。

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
        printf 'install-vdiff-extension: 未知参数：%s\n' "${1}" >&2
        usage >&2
        exit 2
        ;;
esac

if [ ! -f "${source_dir}/package.json" ]; then
    printf 'install-vdiff-extension: 缺少插件源码：%s\n' "${source_dir}" >&2
    exit 1
fi

version="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "${source_dir}/package.json" | head -n 1)"
if [ -z "${version}" ]; then
    printf 'install-vdiff-extension: 无法读取 package.json 版本\n' >&2
    exit 1
fi
target_name="local.vdiff-panel-${version}"

roots="${HOME}/.vscode-server/extensions
${HOME}/.vscode/extensions
${HOME}/.vscode-server-insiders/extensions
${HOME}/.vscode-insiders/extensions"

found=0
while IFS= read -r root; do
    [ -d "${root}" ] || continue
    found=1
    target="${root}/${target_name}"
    if [ -e "${target}" ] && [ "${force}" != "1" ]; then
        printf '保留现有：%s（--force 覆盖）\n' "${target}"
        continue
    fi
    for stale in "${root}"/local.vdiff-panel-*; do
        [ -e "${stale}" ] || continue
        rm -rf "${stale}"
    done
    cp -R "${source_dir}" "${target}"
    printf '已安装：%s\n' "${target}"
done <<EOF
${roots}
EOF

if [ "${found}" = "0" ]; then
    printf 'install-vdiff-extension: 未找到 VS Code 扩展目录\n' >&2
    printf '  需要 ~/.vscode-server/extensions（Remote-SSH）或 ~/.vscode/extensions（本机）。\n' >&2
    exit 1
fi

printf '安装完成；重载 VS Code 窗口后生效。\n'
