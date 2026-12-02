from __future__ import annotations

import os
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
VDIFF = ROOT / "bin" / "vdiff"
BASH = shutil.which("bash")
GIT = shutil.which("git")


class VdiffTests(unittest.TestCase):
    def setUp(self) -> None:
        self.assertTrue(VDIFF.is_file(), f"{VDIFF} 不存在")
        self.assertIsNotNone(BASH, "测试需要 bash")
        self.assertIsNotNone(GIT, "测试需要 git")

        self.temporary = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.temporary, True)

        self.home = self.temporary / "home"
        self.home.mkdir()
        self.log = self.temporary / "code.log"
        self.log.write_text("", encoding="utf-8")
        self.fake_code = self.temporary / "code"
        self.fake_code.write_text(
            "#!/usr/bin/env bash\n"
            "{ printf '%s\\0' \"$PWD\" \"$@\"; printf '\\n'; } >> \"${VDIFF_LOG}\"\n",
            encoding="utf-8",
        )
        self.fake_code.chmod(0o755)
        self.tool_path = self.build_tool_path()

        self.repo = self.temporary / "repo"
        self.create_repo()

    def build_tool_path(self) -> str:
        bin_dir = self.temporary / "bin"
        bin_dir.mkdir()
        for name in ("git", "awk", "cksum", "tr", "mkdir", "dirname", "basename", "readlink"):
            executable = shutil.which(name)
            if executable is not None:
                (bin_dir / name).symlink_to(executable)
        return os.pathsep.join([str(bin_dir), "/usr/bin", "/bin"])

    def env(self) -> dict[str, str]:
        return {
            **os.environ,
            "HOME": str(self.home),
            "XDG_CACHE_HOME": str(self.temporary / "cache"),
            "VDIFF_CODE": str(self.fake_code),
            "VDIFF_LOG": str(self.log),
            "VDIFF_REQUEST_TRIES": "1",
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_SYSTEM": os.devnull,
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.com",
        }

    def git(self, *arguments: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [GIT, "-C", str(self.repo), *arguments],
            check=True,
            text=True,
            capture_output=True,
            env=self.env(),
        )

    def create_repo(self) -> None:
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")
        (self.repo / "foo.txt").write_text("a\nb\n", encoding="utf-8")
        (self.repo / "src").mkdir()
        (self.repo / "src" / "keep.txt").write_text("x\n", encoding="utf-8")
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        self.git("checkout", "-qb", "feat")
        (self.repo / "foo.txt").write_text("a\nB\n", encoding="utf-8")
        (self.repo / "added.txt").write_text("new\n", encoding="utf-8")
        self.git("add", ".")
        self.git("commit", "-qm", "feature")
        self.git("checkout", "-q", "main")
        (self.repo / "other.txt").write_text("m\n", encoding="utf-8")
        self.git("add", ".")
        self.git("commit", "-qm", "main only")
        self.git("checkout", "-q", "feat")

    def run_vdiff(
        self,
        *arguments: str,
        env: dict[str, str] | None = None,
        cwd: Path | None = None,
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [BASH, str(VDIFF), *arguments],
            cwd=str(cwd or self.repo),
            env=env or self.env(),
            text=True,
            capture_output=True,
        )

    def picker_env(self, body: str) -> dict[str, str]:
        picker = Path(tempfile.mkdtemp(dir=self.temporary))
        script = picker / "fzf"
        script.write_text(f"#!/usr/bin/env bash\n{body}", encoding="utf-8")
        script.chmod(0o755)
        env = self.env()
        env["PATH"] = str(picker) + os.pathsep + env["PATH"]
        return env

    def pick_line(self, pattern: str) -> str:
        return (
            'input="$(cat)"\n'
            f'line="$(printf "%s\\n" "$input" | grep -F {pattern} | head -n 1)"\n'
            '[ -n "$line" ] || exit 9\n'
            'printf "%s\\n" "$line"\n'
        )

    def capture_request(self, *arguments: str) -> bytes:
        queue = self.home / ".cache" / "configfiles" / "vdiff" / "requests"
        captured: list[bytes] = []
        stop = threading.Event()

        def consume() -> None:
            while not stop.is_set():
                try:
                    for entry in sorted(queue.iterdir()):
                        if entry.name.endswith(".req"):
                            captured.append(entry.read_bytes())
                            entry.rename(
                                entry.with_name(f"{entry.name[:-4]}.delegated")
                            )
                except FileNotFoundError:
                    pass
                time.sleep(0.005)

        thread = threading.Thread(target=consume, daemon=True)
        thread.start()
        env = self.env()
        env["VDIFF_REQUEST_TRIES"] = "200"
        try:
            result = self.run_vdiff(*arguments, env=env)
        finally:
            stop.set()
            thread.join()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(captured), 1, result.stdout + result.stderr)
        return captured[0]

    def code_calls(self) -> list[tuple[str, list[str]]]:
        if not self.log.is_file():
            return []
        calls: list[tuple[str, list[str]]] = []
        for line in self.log.read_bytes().split(b"\n"):
            if not line:
                continue
            fields = line.split(b"\0")
            calls.append(
                (fields[0].decode(), [field.decode() for field in fields[1:-1]])
            )
        return calls

    def git_diff(self, *arguments: str) -> str:
        return self.git("--no-pager", "diff", "--no-color", *arguments).stdout

    def only_patch(self) -> Path:
        calls = self.code_calls()
        self.assertEqual(len(calls), 1, calls)
        arguments = calls[0][1]
        self.assertEqual(len(arguments), 2, calls)
        self.assertEqual(arguments[0], "--reuse-window")
        return Path(arguments[1])

    def test_patch_mode_writes_patch_and_opens_it(self) -> None:
        (self.repo / "foo.txt").write_text("a\nb\nc\n", encoding="utf-8")

        result = self.run_vdiff("-p")

        self.assertEqual(result.returncode, 0, result.stderr)
        patch = self.only_patch()
        self.assertEqual(self.code_calls()[0][0], str(self.repo))
        self.assertTrue(patch.is_file(), patch)
        self.assertTrue(patch.name.endswith(".diff"), patch)
        self.assertEqual(patch.read_text(encoding="utf-8"), self.git_diff())

    def test_single_revision_compares_worktree(self) -> None:
        (self.repo / "foo.txt").write_text("a\nb\nc\n", encoding="utf-8")

        result = self.run_vdiff("-p", "main")

        self.assertEqual(result.returncode, 0, result.stderr)
        patch = self.only_patch()
        self.assertEqual(patch.read_text(encoding="utf-8"), self.git_diff("main"))

    def test_two_revisions_use_merge_base_range(self) -> None:
        result = self.run_vdiff("-p", "main", "feat")

        self.assertEqual(result.returncode, 0, result.stderr)
        patch = self.only_patch()
        content = patch.read_text(encoding="utf-8")
        self.assertIn("main...feat", patch.name)
        self.assertEqual(content, self.git_diff("main...feat"))
        self.assertNotIn("other.txt", content)

    def test_pathspec_limits_patch(self) -> None:
        result = self.run_vdiff("-p", "main..feat", "--", "foo.txt")

        self.assertEqual(result.returncode, 0, result.stderr)
        content = self.only_patch().read_text(encoding="utf-8")
        self.assertIn("foo.txt", content)
        self.assertNotIn("added.txt", content)

    def test_default_opens_diff_editor_per_file(self) -> None:
        result = self.run_vdiff("main", "feat")

        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.code_calls()
        self.assertEqual(len(calls), 2, calls)
        opened: dict[str, tuple[Path, Path]] = {}
        for _, arguments in calls:
            self.assertEqual(len(arguments), 4, arguments)
            self.assertEqual(arguments[0], "--reuse-window")
            self.assertEqual(arguments[1], "--diff")
            left, right = Path(arguments[2]), Path(arguments[3])
            self.assertTrue(left.is_file(), left)
            self.assertTrue(right.is_file(), right)
            opened[right.name] = (left, right)

        self.assertEqual(sorted(opened), ["added.txt", "foo.txt"])
        left, right = opened["added.txt"]
        self.assertEqual(left.read_text(encoding="utf-8"), "")
        self.assertEqual(right.read_text(encoding="utf-8"), "new\n")
        left, right = opened["foo.txt"]
        self.assertEqual(left.read_text(encoding="utf-8"), "a\nb\n")
        self.assertEqual(right.read_text(encoding="utf-8"), "a\nB\n")
        queue = self.home / ".cache" / "configfiles" / "vdiff" / "requests"
        self.assertEqual(list(queue.glob("*.req")), [])

    def test_worktree_diff_keeps_real_file_for_editing(self) -> None:
        (self.repo / "foo.txt").write_text("a\nb\nc\n", encoding="utf-8")

        result = self.run_vdiff()

        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.code_calls()
        self.assertEqual(len(calls), 1, calls)
        _, arguments = calls[0]
        self.assertEqual(Path(arguments[3]), self.repo / "foo.txt")
        self.assertEqual(Path(arguments[2]).read_text(encoding="utf-8"), "a\nB\n")

    def test_select_mode_opens_only_chosen_files(self) -> None:
        picker = self.temporary / "picker"
        picker.mkdir()
        fzf = picker / "fzf"
        fzf.write_text(
            "#!/usr/bin/env bash\n"
            "cat >/dev/null\n"
            "printf '%s\\n' 'added.txt'\n",
            encoding="utf-8",
        )
        fzf.chmod(0o755)
        env = self.env()
        env["PATH"] = str(picker) + os.pathsep + env["PATH"]

        result = self.run_vdiff("-s", "main", "feat", env=env)

        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.code_calls()
        self.assertEqual(len(calls), 1, calls)
        _, arguments = calls[0]
        self.assertEqual(arguments[0], "--reuse-window")
        self.assertEqual(arguments[1], "--diff")
        self.assertTrue(arguments[3].endswith("added.txt"), arguments)

    def test_branch_picker_compares_selected_branch(self) -> None:
        (self.repo / "foo.txt").write_text("a\nb\nc\n", encoding="utf-8")
        env = self.picker_env(self.pick_line("'refs/heads/main'"))

        result = self.run_vdiff("-p", "-b", env=env)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.only_patch().read_text(encoding="utf-8"),
            self.git_diff("main"),
        )

    def test_tag_picker_compares_selected_tag(self) -> None:
        self.git("tag", "v1", "main")
        (self.repo / "foo.txt").write_text("a\nb\nc\n", encoding="utf-8")
        env = self.picker_env(self.pick_line("'refs/tags/v1'"))

        result = self.run_vdiff("-p", "-t", env=env)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.only_patch().read_text(encoding="utf-8"),
            self.git_diff("v1"),
        )

    def test_two_branch_picks_use_merge_base(self) -> None:
        counter = self.temporary / "fzf-counter"
        env = self.picker_env(
            'input="$(cat)"\n'
            'n="$(cat "$FZF_COUNTER" 2>/dev/null || echo 0)"\n'
            'n=$((n + 1)); echo "$n" > "$FZF_COUNTER"\n'
            'if [ "$n" = 1 ]; then want=refs/heads/main; else want=refs/heads/feat; fi\n'
            'line="$(printf "%s\\n" "$input" | grep -F "$want" | head -n 1)"\n'
            '[ -n "$line" ] || exit 9\n'
            'printf "%s\\n" "$line"\n'
        )
        env["FZF_COUNTER"] = str(counter)

        result = self.run_vdiff("-p", "-b", "-b", env=env)

        self.assertEqual(result.returncode, 0, result.stderr)
        patch = self.only_patch()
        self.assertIn("main...feat", patch.name)
        self.assertEqual(
            patch.read_text(encoding="utf-8"),
            self.git_diff("main...feat"),
        )

    def test_ref_picker_compares_selected_commit(self) -> None:
        commit = self.git("rev-parse", "main").stdout.strip()
        env = self.picker_env(self.pick_line(f"'{commit}'"))

        result = self.run_vdiff("-p", "-r", env=env)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.only_patch().read_text(encoding="utf-8"),
            self.git_diff("main"),
        )

    def test_reuse_flag_marks_request(self) -> None:
        request = self.capture_request("main", "feat", "--reuse")

        self.assertEqual(request.split(b"\0")[:7][0], b"VDIFF2")
        self.assertEqual(request.split(b"\0")[6], b"reuse")

    def test_window_flag_marks_request(self) -> None:
        request = self.capture_request("main", "feat", "--window")

        self.assertEqual(request.split(b"\0")[:7][0], b"VDIFF2")
        self.assertEqual(request.split(b"\0")[6], b"dedicated")

    def test_completion_outputs_shell_script(self) -> None:
        result = self.run_vdiff("--completion", "bash", cwd=self.temporary)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("complete -F _vdiff_complete vdiff", result.stdout)

    def test_worktree_picker_diffs_selected_worktree(self) -> None:
        worktree = self.temporary / "wt"
        self.git("worktree", "add", "-q", str(worktree), "-b", "wtbranch", "main")
        (worktree / "foo.txt").write_text("a\nb\nwt\n", encoding="utf-8")
        log = self.temporary / "fzf-input"
        env = self.picker_env(
            """input="$(cat)"
printf "%s\\n" "$input" > "$FZF_LOG"
line="$(printf "%s\\n" "$input" | awk -F '\\t' -v want="$FZF_WANT" '$1 == want { print; exit }')"
[ -n "$line" ] || exit 9
printf "%s\\n" "$line"
"""
        )
        env["FZF_LOG"] = str(log)
        env["FZF_WANT"] = str(worktree)

        result = self.run_vdiff("-p", "-w", env=env)

        self.assertEqual(result.returncode, 0, result.stderr)
        patch = self.only_patch()
        self.assertTrue(patch.name.endswith("worktree-wt.diff"), patch.name)
        worktree_diff = subprocess.run(
            [GIT, "-C", str(worktree), "--no-pager", "diff", "--no-color"],
            check=True,
            text=True,
            capture_output=True,
            env=self.env(),
        ).stdout
        self.assertEqual(patch.read_text(encoding="utf-8"), worktree_diff)
        self.assertEqual(self.code_calls()[0][0], str(worktree))
        picker_input = log.read_text(encoding="utf-8")
        self.assertIn(str(self.repo), picker_input)
        self.assertIn(str(worktree), picker_input)
        self.assertIn("* ", picker_input)

    def test_ref_picker_requires_fzf(self) -> None:
        bin_dir = Path(tempfile.mkdtemp(dir=self.temporary))
        for name in ("git", "awk"):
            executable = shutil.which(name)
            if executable is not None:
                (bin_dir / name).symlink_to(executable)
        env = self.env()
        env["PATH"] = str(bin_dir)

        result = self.run_vdiff("-b", env=env)

        self.assertEqual(result.returncode, 127, result.stderr)
        self.assertIn("需要 fzf", result.stderr)

    def test_rejects_picker_with_revision(self) -> None:
        result = self.run_vdiff("-b", "main")

        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("不要同时使用", result.stderr)

    def test_rejects_more_than_two_picks(self) -> None:
        result = self.run_vdiff("-b", "-b", "-b")

        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("最多选择两次", result.stderr)

    def test_request_is_handled_by_extension(self) -> None:
        queue = self.home / ".cache" / "configfiles" / "vdiff" / "requests"
        captured: list[bytes] = []
        stop = threading.Event()

        def consume() -> None:
            while not stop.is_set():
                try:
                    for entry in sorted(queue.iterdir()):
                        if entry.name.endswith(".req"):
                            captured.append(entry.read_bytes())
                            entry.unlink()
                except FileNotFoundError:
                    pass
                time.sleep(0.005)

        thread = threading.Thread(target=consume, daemon=True)
        thread.start()
        env = self.env()
        env["VDIFF_REQUEST_TRIES"] = "200"
        try:
            result = self.run_vdiff("main", "feat", env=env)
            result_files = self.run_vdiff("-f", "main", "feat", env=env)
        finally:
            stop.set()
            thread.join()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result_files.returncode, 0, result_files.stderr)
        self.assertIn("已交给 VS Code 插件", result.stdout)
        self.assertEqual(self.code_calls(), [])
        self.assertEqual(len(captured), 2, captured)

        parts = captured[0].split(b"\0")
        self.assertEqual(parts[0], b"VDIFF2")
        panel, repository, title, empty_tree, count = parts[1:6]
        self.assertEqual(panel, b"changes")
        self.assertEqual(repository.decode(), str(self.repo))
        self.assertEqual(title.decode(), "main...feat")
        self.assertEqual(len(empty_tree.decode()), 40)
        self.assertEqual(int(count), 2)
        self.assertEqual(parts[6], b"")

        records = [parts[7 + index * 5 : 12 + index * 5] for index in range(2)]
        self.assertEqual(records[0][0], b"-")
        self.assertEqual(records[0][1], b"feat")
        self.assertEqual(records[0][2], b"added.txt")
        self.assertEqual(records[0][3], b"added.txt")
        self.assertEqual(records[0][4].decode(), "added.txt (Empty) ↔ added.txt (feat)")
        self.assertEqual(records[1][1], b"feat")
        self.assertEqual(records[1][2], b"foo.txt")
        self.assertEqual(records[1][3], b"foo.txt")
        self.assertNotEqual(records[1][0], b"-")
        self.assertTrue(records[1][4].decode().startswith("foo.txt ("), records[1][4])
        self.assertTrue(records[1][4].decode().endswith(") ↔ foo.txt (feat)"), records[1][4])
        self.assertEqual(captured[1].split(b"\0")[1], b"diff")

    def test_delegates_to_new_window(self) -> None:
        queue = self.home / ".cache" / "configfiles" / "vdiff" / "requests"
        stop = threading.Event()

        def delegate() -> None:
            while not stop.is_set():
                try:
                    for entry in sorted(queue.iterdir()):
                        if entry.name.endswith(".req"):
                            entry.rename(
                                entry.with_name(f"{entry.name[:-4]}.delegated")
                            )
                except FileNotFoundError:
                    pass
                time.sleep(0.005)

        thread = threading.Thread(target=delegate, daemon=True)
        thread.start()
        env = self.env()
        env["VDIFF_REQUEST_TRIES"] = "200"
        try:
            result = self.run_vdiff("main", "feat", env=env)
        finally:
            stop.set()
            thread.join()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("正在新窗口中打开", result.stdout)
        self.assertEqual(self.code_calls(), [])
        self.assertEqual(list(queue.glob("*.req")), [])
        self.assertEqual(len(list(queue.glob("*.delegated"))), 1)

    def test_prints_no_diff_without_opening_editor(self) -> None:
        result = self.run_vdiff()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("没有差异", result.stdout)
        self.assertEqual(self.code_calls(), [])

    def test_files_mode_reports_no_diff(self) -> None:
        result = self.run_vdiff("-f")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("没有差异", result.stdout)
        self.assertEqual(self.code_calls(), [])

    def test_reports_missing_code_cli(self) -> None:
        env = self.env()
        env.pop("VDIFF_CODE")
        env.pop("VSCODE_IPC_HOOK_CLI", None)
        env["HOME"] = str(self.temporary / "empty-home")
        env["TMPDIR"] = str(self.temporary / "empty-tmp")
        Path(env["TMPDIR"]).mkdir()
        env["PATH"] = self.tool_path

        result = self.run_vdiff("-p", "main", "feat", env=env)

        self.assertEqual(result.returncode, 127, result.stderr)
        self.assertIn("未找到 VS Code CLI", result.stderr)
        match = re.search(r"diff 已生成：(.+)", result.stderr)
        self.assertIsNotNone(match, result.stderr)
        self.assertTrue(Path(match.group(1).strip()).is_file())

    def test_reports_missing_window_for_remote_cli(self) -> None:
        home = self.temporary / "remote-home"
        remote_cli = (
            home
            / ".vscode-server"
            / "cli"
            / "servers"
            / "Stable-test"
            / "server"
            / "bin"
            / "remote-cli"
            / "code"
        )
        remote_cli.parent.mkdir(parents=True)
        remote_cli.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
        remote_cli.chmod(0o755)
        runtime = self.temporary / "runtime"
        runtime.mkdir()

        env = self.env()
        env.pop("VDIFF_CODE")
        env.pop("VSCODE_IPC_HOOK_CLI", None)
        env.pop("XDG_RUNTIME_DIR", None)
        env["HOME"] = str(home)
        env["TMPDIR"] = str(runtime)
        env["PATH"] = self.tool_path

        result = self.run_vdiff("main", "feat", env=env)

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("没有已连接的 VS Code 窗口", result.stderr)

    def test_discovers_window_from_xdg_runtime_dir(self) -> None:
        home = self.temporary / "remote-home"
        remote_cli = (
            home
            / ".vscode-server"
            / "cli"
            / "servers"
            / "Stable-test"
            / "server"
            / "bin"
            / "remote-cli"
            / "code"
        )
        remote_cli.parent.mkdir(parents=True)
        remote_cli.write_text(
            "#!/usr/bin/env bash\n"
            "{ printf '%s\\0' \"${VSCODE_IPC_HOOK_CLI:-}\" \"$@\"; printf '\\n'; }"
            " >> \"${VDIFF_LOG}\"\n"
            "exit 0\n",
            encoding="utf-8",
        )
        remote_cli.chmod(0o755)

        runtime = self.temporary / "runtime"
        runtime.mkdir()
        socket_path = runtime / "vscode-ipc-test.sock"
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(str(socket_path))
        listener.listen(1)
        self.addCleanup(listener.close)

        env = self.env()
        env.pop("VDIFF_CODE")
        env.pop("VSCODE_IPC_HOOK_CLI", None)
        env["HOME"] = str(home)
        env["XDG_RUNTIME_DIR"] = str(runtime)
        env["TMPDIR"] = str(self.temporary / "empty-tmp")
        Path(env["TMPDIR"]).mkdir()
        env["PATH"] = self.tool_path

        result = self.run_vdiff("main", "feat", env=env)

        self.assertEqual(result.returncode, 0, result.stderr)
        records = [
            [field.decode() for field in line.split(b"\0")[:-1]]
            for line in self.log.read_bytes().split(b"\n")
            if line
        ]
        self.assertEqual(len(records), 2, records)
        for record in records:
            self.assertEqual(record[0], str(socket_path))
            self.assertEqual(record[1], "--reuse-window")
            self.assertEqual(record[2], "--diff")


if __name__ == "__main__":
    unittest.main()
