#!/usr/bin/env python3
"""Build the wiki artifact; retain recording data in Git and serve it by commit."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess


ASSET_DIRECTORIES = (
    "recordings", "recordings_751", "recordings_dulingyuan", "recordings_fengxu",
    "recordings_huaqinrui", "recordings_jiangximing", "recordings_jifangsheng",
    "recordings_lichengyun", "recordings_liman", "recordings_lingyu",
    "recordings_longyao", "recordings_lujianxin", "recordings_muhu",
    "recordings_muyifeng", "recordings_nangongsheng", "recordings_tanshuyan",
    "recordings_tukui", "recordings_wuce", "recordings_wuxingzhi",
    "recordings_xiaobu", "recordings_yanchen", "recordings_yanxue",
    "recordings_yaoling", "recordings_yemingming",
)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    source, output, report = args.source.resolve(), args.output.resolve(), args.report.resolve()
    require(re.fullmatch(r"[0-9a-f]{40}", args.commit), "Expected a full Git commit SHA")
    require(output != source and source not in output.parents, "Output must be outside the checkout")
    require(not output.exists() and not report.exists(), "Output and report must be new paths")
    require(report != output and output not in report.parents, "Report must be outside the site")

    def git(*command):
        return subprocess.check_output(["git", "-C", str(source), *command])

    def check_checkout():
        require(git("rev-parse", "HEAD").decode().strip() == args.commit, "Checkout commit differs")
        require(not git("status", "--porcelain=v1", "--untracked-files=all").strip(), "Checkout is dirty")

    check_checkout()
    # Validate the catalogs that the pinned raw-data URLs will expose before
    # creating any publishable artifact. Every refresh path passes this gate.
    result_metadata = json.loads(subprocess.check_output([
        "node", str(Path(__file__).with_name("verify-recording-results.mjs")),
        str(source), *ASSET_DIRECTORIES,
    ]))
    require(result_metadata.get("ok") is True, "Recording result metadata validation failed")
    prefixes = tuple(f"assets/{name}/data/" for name in ASSET_DIRECTORIES)
    pages = {f"{language}/{name}/index.html": name
             for name in ASSET_DIRECTORIES for language in ("en", "zh")}
    raw = f"https://raw.githubusercontent.com/sharpobject/yxp_wiki/{args.commit}"
    records = []
    for line in git("ls-tree", "-r", "-l", "-z", args.commit).split(b"\0"):
        if not line:
            continue
        metadata, filename = line.split(b"\t", 1)
        mode, kind, blob, size = metadata.split()
        name = filename.decode()
        require(kind == b"blob" and mode in (b"100644", b"100755"), f"Unsupported entry: {name}")
        require(not Path(name).is_absolute() and ".." not in Path(name).parts, "Unsafe tracked path")
        records.append((name, int(size)))
    require(set(pages) <= {name for name, _ in records}, "Expected all 48 recording pages")
    omitted = [(name, size) for name, size in records if name.startswith(prefixes)]
    require(all(any(name.startswith(prefix) for name, _ in omitted) for prefix in prefixes),
            "Expected all 24 recording data directories")
    included = [(name, size) for name, size in records if not name.startswith(prefixes)]
    output.mkdir(parents=True)
    changes, output_bytes = [], 0
    for name, original_size in included:
        original, target = source / name, output / name
        require(original.is_file() and not original.is_symlink(), f"Missing regular file: {name}")
        require(original.stat().st_size == original_size, f"Source size changed: {name}")
        target.parent.mkdir(parents=True, exist_ok=True)
        if name in pages:
            before = original.read_bytes()
            old = f'data-recording-base="/yxp_wiki/assets/{pages[name]}/data"'.encode()
            new = f'data-recording-base="{raw}/assets/{pages[name]}/data"'.encode()
            require(before.count(b"data-recording-base=") == 1 and before.count(old) == 1,
                    f"Unexpected recording base: {name}")
            after = before.replace(old, new, 1)
            require(after.replace(new, old, 1) == before, f"Unexpected page changes: {name}")
            target.write_bytes(after)
            shutil.copystat(original, target)
            changes.append({"path": name, "beforeSha256": hashlib.sha256(before).hexdigest(),
                            "sha256": hashlib.sha256(after).hexdigest(),
                            "recordingBase": f"{raw}/assets/{pages[name]}/data"})
        else:
            shutil.copy2(original, target)
        output_bytes += target.stat().st_size
    require(len(changes) == 48, "Expected exactly 48 recording-base changes")
    require(not any((output / prefix).exists() for prefix in prefixes), "Recording data copied into site")
    check_checkout()
    proof = {"ok": True, "commit": args.commit, "source": str(source), "output": str(output),
             "includedFiles": len(included), "omittedFiles": len(omitted),
             "outputBytes": output_bytes, "omittedBytes": sum(size for _, size in omitted),
             "omittedDirectoryPrefixes": sorted(prefixes), "pageChanges": changes,
             "recordingResultMetadata": result_metadata}
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text(json.dumps(proof, indent=2) + "\n")
    print(json.dumps({key: proof[key] for key in ("ok", "commit", "includedFiles", "omittedFiles",
                                                "outputBytes", "omittedBytes")}))


if __name__ == "__main__":
    main()
