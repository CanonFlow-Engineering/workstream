#!/usr/bin/env python3
"""Validate, synchronize, install, and verify the portable Workstream catalog."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
# Isolated Python omits the script directory. Load only this distribution's module.
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from domain.catalog_core import (
    CATALOG_SCHEMA, PROFILE_STAGES, choose_rows, file_changes, relative_path_error,
    valid_category, valid_name, valid_workflows,
)

FRONTMATTER = re.compile(r'\A---\nname: ([^\n]+)\ndescription: ("[^\n]*")\n---\n')
ARTIFACTS = ["README.md", "action.yml", "domain/catalog_core.py", "installer.py", "workflows.json"]


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def contained(root: Path, relative: str) -> Path:
    path_error = relative_path_error(relative)
    if path_error is not None:
        raise ValueError(path_error)
    path = root / relative
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError(f"path escapes root: {relative}")
    for item in (path, *path.parents):
        if item == root:
            break
        if item.is_symlink():
            raise ValueError(f"symlink in path: {relative}")
    return path


def files_under(folder: Path) -> dict[str, str]:
    if not folder.is_dir() or folder.is_symlink():
        raise ValueError(f"skill folder is missing or linked: {folder}")
    result = {}
    for item in folder.rglob("*"):
        if item.is_symlink() or not (item.is_dir() or item.is_file()):
            raise ValueError(f"unsupported catalog resource: {item}")
        if item.suffix == ".pyc" or item.name == "__pycache__":
            raise ValueError(f"unsupported cached skill resource: {item}")
        if item.is_file():
            result[item.relative_to(folder).as_posix()] = digest(item)
    if not result:
        raise ValueError(f"empty catalog resource: {folder}")
    return result


def raw_catalog() -> dict:
    data = json.loads(contained(ROOT, "catalog.json").read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("schemaVersion") != CATALOG_SCHEMA:
        raise ValueError("unsupported command-center catalog")
    if not isinstance(data.get("skills"), list) or not data["skills"]:
        raise ValueError("unsupported command-center catalog")
    return data


def load_catalog() -> list[dict]:
    data = raw_catalog()
    names, paths = set(), set()
    for row in data["skills"]:
        if not isinstance(row, dict):
            raise ValueError("invalid catalog entry")
        name, category = row.get("name", ""), row.get("category", "")
        if not valid_name(name) or name in names:
            raise ValueError(f"invalid or duplicate skill: {name}")
        if not valid_category(category):
            raise ValueError(f"invalid category: {category}")
        expected = f"skills/{category}/{name}"
        if row.get("path") != expected or expected in paths:
            raise ValueError(f"incorrect or duplicate path: {name}")
        if "sourcePath" not in row or row["sourcePath"] not in (None, expected):
            raise ValueError(f"invalid upstream source path: {name}")
        if not isinstance(row.get("description"), str) or not row["description"].strip():
            raise ValueError(f"missing description: {name}")
        actual = files_under(contained(ROOT, expected))
        if row.get("files") != actual:
            raise ValueError(f"catalog bytes differ from manifest: {name}")
        names.add(name)
        paths.add(expected)
    expected_artifacts = {name: digest(contained(ROOT, name)) for name in ARTIFACTS}
    if data.get("artifacts") != expected_artifacts:
        raise ValueError("command-center artifacts differ from manifest")
    return data["skills"]


def validate() -> list[dict]:
    rows = load_catalog()
    if not valid_workflows(json.loads((ROOT / "workflows.json").read_text(encoding="utf-8"))):
        raise ValueError("workflow examples differ from the supported profile or schema")
    expected = {"catalog.json", *ARTIFACTS}
    expected.update(row["path"] + "/" + name for row in rows for name in row["files"])
    observed = set()
    for item in ROOT.rglob("*"):
        if item.is_symlink():
            raise ValueError(f"symlink in catalog: {item}")
        if item.is_dir():
            continue
        relative = item.relative_to(ROOT)
        if not item.is_file():
            raise ValueError(f"unsupported catalog resource: {item}")
        # Local imports may cache this module. Never copy that cache to a staged tree.
        if relative.parent == Path("domain/__pycache__") and item.match("catalog_core.*.pyc"):
            continue
        observed.add(relative.as_posix())
    if expected != observed:
        raise ValueError(f"catalog coverage differs: missing={expected-observed}, unlisted={observed-expected}")
    for row in rows:
        path = ROOT / row["path"] / "SKILL.md"
        content = path.read_text(encoding="utf-8")
        match = FRONTMATTER.match(content)
        fields = {"name": match[1], "description": json.loads(match[2])} if match else {}
        if fields != {key: row[key] for key in ("name", "description")}:
            raise ValueError(f"frontmatter mismatch: {path}")
        if match is None or not content[match.end():].strip():
            raise ValueError(f"empty skill: {path}")
    for path in ROOT.rglob("*.md"):
        text = path.read_text(encoding="utf-8")
        for target in re.findall(r"\[[^\]]*\]\(([^\s)]+)(?:\s+[^)]*)?\)", text):
            target = target.strip("<>").split("#", 1)[0]
            if not target or re.match(r"[a-zA-Z][a-zA-Z0-9+.-]*:", target):
                continue
            dest = (path.parent / target).resolve()
            if not dest.is_relative_to(ROOT) or not dest.exists():
                raise ValueError(f"broken local link: {path}: {target}")
            if "skills" in path.relative_to(ROOT).parts:
                owner = next((ROOT / row["path"] for row in rows if path.is_relative_to(ROOT / row["path"])), None)
                if owner is None or not dest.is_relative_to(owner.resolve()):
                    raise ValueError(f"skill link breaks after flat install: {path}: {target}")
    return rows


def select(rows: list[dict], skills: list[str], categories: list[str], all_skills: bool) -> list[dict]:
    chosen, error = choose_rows(rows, skills, categories, all_skills)
    if error is not None:
        raise ValueError(error)
    return chosen


def checked_directory(directory: Path) -> Path:
    path = directory.expanduser()
    if ".." in path.parts:
        raise ValueError("parent traversal is not allowed in a workspace or source path")
    path = path.absolute()
    for item in (path, *path.parents):
        if item.is_symlink():
            raise ValueError(f"path contains a symlink: {item}")
    return path


def install(rows: list[dict], destination: Path) -> list[str]:
    destination = checked_directory(destination)
    if destination.exists() and not destination.is_dir():
        raise ValueError("destination is not a directory")
    targets = [destination / row["name"] for row in rows]
    collisions = [path for path in targets if path.exists() or path.is_symlink()]
    if collisions:
        raise ValueError("refusing to overwrite existing skills: " + ", ".join(map(str, collisions)))
    destination.parent.mkdir(parents=True, exist_ok=True)
    created_destination = not destination.exists()
    published = []
    with tempfile.TemporaryDirectory(prefix=".workstream-skills-", dir=destination.parent) as stage:
        try:
            for row in rows:
                shutil.copytree(contained(ROOT, row["path"]), Path(stage) / row["name"])
            verify(rows, Path(stage), True)
            destination.mkdir(parents=True, exist_ok=True)
            for row, target in zip(rows, targets):
                if target.exists() or target.is_symlink():
                    raise ValueError(f"destination changed during install: {target}")
                (Path(stage) / row["name"]).rename(target)
                published.append(target)
        except Exception:
            for target in reversed(published):
                shutil.rmtree(target)
            if created_destination and destination.exists():
                destination.rmdir()
            raise
    return [str(path) for path in targets]


def verify(rows: list[dict], destination: Path, exact_root: bool) -> None:
    destination = checked_directory(destination)
    if not destination.is_dir() or destination.is_symlink():
        raise ValueError("installed destination is missing or linked")
    expected_root = {row["name"] for row in rows}
    if exact_root:
        actual_root = {path.name for path in destination.iterdir()}
        if actual_root != expected_root:
            raise ValueError(f"installed root differs: {actual_root ^ expected_root}")
    for row in rows:
        folder = destination / row["name"]
        if folder.is_symlink() or not folder.is_dir():
            raise ValueError(f"installed skill is missing or linked: {row['name']}")
        actual = {}
        for item in folder.rglob("*"):
            if item.is_symlink() or not (item.is_file() or item.is_dir()):
                raise ValueError(f"unsupported installed resource: {item}")
            if item.is_file():
                actual[item.relative_to(folder).as_posix()] = digest(item)
        if actual != row["files"]:
            raise ValueError(f"installed bytes differ: {row['name']}")


def sync(source: Path, update: bool) -> bool:
    validate()
    data = raw_catalog()
    source = checked_directory(source)
    updates = []
    drift = []
    for row in data["skills"]:
        relative = row.get("sourcePath")
        if relative is None:
            continue
        source_folder = contained(source, relative)
        if not source_folder.is_dir():
            raise ValueError(f"upstream skill is missing: {relative}")
        upstream = files_under(source_folder)
        updates.append((row, source_folder, upstream))
        for change in file_changes(row["files"], upstream):
            drift.append(f"{row['name']}: {change}")
    for detail in drift:
        print(detail)
    if not update:
        return not drift
    if not source.is_dir():
        raise ValueError("upstream source is unavailable")
    revision = subprocess.run(
        ["git", "-C", str(source), "rev-parse", "HEAD"], check=True, capture_output=True, text=True
    ).stdout.strip()

    stage_parent = Path(tempfile.mkdtemp(prefix=".workstream-sync-stage-", dir=ROOT.parent))
    staging = stage_parent / "command-center"
    backup_parent = Path(tempfile.mkdtemp(prefix=".workstream-sync-backup-", dir=ROOT.parent))
    backup = backup_parent / "command-center"
    moved_staging = False
    committed = False
    try:
        shutil.copytree(ROOT, staging, ignore=shutil.ignore_patterns("__pycache__"))
        for row, source_folder, upstream in updates:
            destination = contained(staging, row["path"])
            if destination.exists():
                shutil.rmtree(destination)
            shutil.copytree(source_folder, destination)
            if files_under(destination) != upstream:
                raise ValueError(f"staged bytes differ from upstream: {row['name']}")
            row["files"] = upstream
        data["source"]["revision"] = revision
        (staging / "catalog.json").write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        checked = subprocess.run(
            [sys.executable, str(staging / "installer.py"), "validate"],
            capture_output=True,
            text=True,
            env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"),
        )
        if checked.returncode != 0:
            raise ValueError(f"staged sync validation failed: {checked.stderr.strip()}")
        staged_identity = staging.stat()
        ROOT.rename(backup)
        if os.path.lexists(ROOT):
            raise FileExistsError(f"catalog destination reappeared: {ROOT}")
        staging.rename(ROOT)
        moved_staging = True
        validate()
        if not os.path.samestat(ROOT.lstat(), staged_identity):
            raise ValueError("catalog destination changed during validation")
        committed = True
        shutil.rmtree(backup)
    finally:
        if not committed and backup.exists():
            # Roll back only our own publication. Leave a competing tree and
            # the complete backup in place if restoration would overwrite it.
            if moved_staging and os.path.lexists(ROOT) and os.path.samestat(ROOT.lstat(), staged_identity):
                ROOT.rename(staging)
            if not os.path.lexists(ROOT):
                backup.rename(ROOT)
            else:
                print(f"Original catalog retained at {backup}", file=sys.stderr)
        if stage_parent.exists():
            shutil.rmtree(stage_parent)
        if backup_parent.exists() and not os.path.lexists(backup):
            backup_parent.rmdir()
    return True


def main() -> int:
    profiles = ", ".join(PROFILE_STAGES)
    parser = argparse.ArgumentParser(description=__doc__, epilog=f"F# preview profiles: {profiles}.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("validate")
    listing = commands.add_parser("list")
    listing.add_argument("--json", action="store_true")
    for name in ("install", "verify"):
        command = commands.add_parser(name)
        command.add_argument("--skill", action="append", default=[])
        command.add_argument("--category", action="append", default=[])
        command.add_argument("--all", action="store_true")
        command.add_argument("--dest", type=Path, required=True)
    synchronizer = commands.add_parser("sync")
    synchronizer.add_argument("--source", type=Path, required=True)
    synchronizer.add_argument("--update", action="store_true")
    args = parser.parse_args()
    try:
        if args.command == "sync":
            clean = sync(args.source, args.update)
            print("Catalog synchronized" if clean or args.update else "Catalog drift detected")
            return 0 if clean or args.update else 1
        rows = validate()
        if args.command == "validate":
            print(f"Validated {len(rows)} portable skills and command-center artifacts")
        elif args.command == "list":
            if args.json:
                print(json.dumps(rows, indent=2))
            else:
                for row in rows:
                    print(f"{row['name']}\t{row['category']}\t{row['description']}")
        else:
            chosen = select(rows, args.skill, args.category, args.all)
            if args.command == "install":
                for target in install(chosen, args.dest):
                    print(f"Installed {target}")
            else:
                verify(chosen, args.dest, args.all)
                print(f"Verified {len(chosen)} installed skills")
        return 0
    except (ValueError, OSError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
