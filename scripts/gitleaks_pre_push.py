"""Pre-push hook: scan the commits that are about to be pushed.

The pre-commit framework sets PRE_COMMIT_FROM_REF/PRE_COMMIT_TO_REF for
pre-push hooks.  For a new branch (remote SHA is all zeroes) the hook falls
back to the merge base with origin/main, then to the full history.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ZERO = "0" * 40
GITLEAKS = "gitleaks"


def git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=ROOT, text=True, capture_output=True, check=False)


def resolve_range() -> str:
    from_ref = os.environ.get("PRE_COMMIT_FROM_REF", "").strip()
    to_ref = os.environ.get("PRE_COMMIT_TO_REF", "").strip() or "HEAD"
    if from_ref and from_ref != ZERO:
        return f"{from_ref}..{to_ref}"

    for base_ref in ("origin/main", "main"):
        base = git("merge-base", base_ref, to_ref)
        if base.returncode != 0 or not base.stdout.strip():
            continue
        base_sha = base.stdout.strip()
        count = git("rev-list", "--count", f"{base_sha}..{to_ref}")
        if count.returncode == 0 and count.stdout.strip() == "0":
            return ""
        return f"{base_sha}..{to_ref}"
    return "--all"


def main() -> int:
    log_opts = resolve_range()
    if not log_opts:
        print("gitleaks pre-push: no commits to scan")
        return 0
    log_opts = f"{log_opts} --diff-merges=first-parent"
    cmd = [
        GITLEAKS,
        "git",
        str(ROOT),
        "--config",
        str(ROOT / ".gitleaks.toml"),
        "--redact",
        "--no-banner",
        f"--log-opts={log_opts}",
        "--exit-code",
        "1",
    ]
    print(f"gitleaks pre-push range: {log_opts}")
    try:
        return subprocess.call(cmd, cwd=ROOT)
    except FileNotFoundError:
        print("gitleaks не установлен; установите gitleaks 8.30.1 и повторите push", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
