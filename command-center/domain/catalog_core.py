from __future__ import annotations

from pathlib import PurePosixPath
import re

NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
CATALOG_SCHEMA = "workstream-command-center/1"
PROFILE_STAGES = {
    "change/1": (),
    "defect/1": (
        "defect.symptom-recorded", "defect.red-repro-recorded", "defect.minimized",
        "defect.cause-identified", "defect.regression-verified",
    ),
    "rule-admission/1": ("rule.scope-defined", "rule.specimens-recorded", "rule.bite-recorded"),
}


def relative_path_error(relative: str) -> str | None:
    pure = PurePosixPath(relative)
    if pure.is_absolute() or not pure.parts or pure.as_posix() != relative or ".." in pure.parts or "\\" in relative:
        return f"unsafe relative path: {relative}"
    return None


def valid_name(name: object) -> bool:
    return isinstance(name, str) and NAME.fullmatch(name) is not None and 0 < len(name) < 64


def valid_category(category: object) -> bool:
    return isinstance(category, str) and bool(category) and all(valid_name(part) for part in category.split("/"))


def choose_rows(
    rows: list[dict], skills: list[str], categories: list[str], all_skills: bool
) -> tuple[list[dict], str | None]:
    missing = set(skills) - {row["name"] for row in rows}
    if missing:
        return [], f"unknown skills: {', '.join(sorted(missing))}"
    for category in categories:
        if not any(row["category"] == category or row["category"].startswith(category + "/") for row in rows):
            return [], f"unknown category: {category}"
    chosen = [
        row
        for row in rows
        if all_skills
        or row["name"] in skills
        or any(row["category"] == category or row["category"].startswith(category + "/") for category in categories)
    ]
    if not chosen:
        return [], "select --skill, --category, or --all"
    return chosen, None


def valid_workflows(data: object) -> bool:
    """Check the reviewed example path for each versioned profile."""
    if not isinstance(data, dict) or type(data.get("schemaVersion")) is not int:
        return False
    if data["schemaVersion"] != 1 or data.get("skillCatalogSchema") != CATALOG_SCHEMA:
        return False
    profiles = data.get("profiles")
    if data.get("receiptSchema") != "workstream-fsharp-decision/0.1" or not isinstance(profiles, list):
        return False
    if len(profiles) != len(PROFILE_STAGES):
        return False
    for identity, stages in PROFILE_STAGES.items():
        events = ["work.created", "mandate.issued", "work.claimed", *stages,
                  "test.recorded", "review.recorded", "gate.decided"]
        if not any(
            isinstance(row, dict) and row.get("id") == identity
            and row.get("events") == events and row.get("humanGate") is True
            for row in profiles
        ):
            return False
    return True


def file_changes(before: dict[str, str], after: dict[str, str]) -> list[str]:
    return [
        f"{change} {path}"
        for change, paths in (
            ("removed", before.keys() - after.keys()),
            ("added", after.keys() - before.keys()),
            ("changed", {name for name in before.keys() & after.keys() if before[name] != after[name]}),
        )
        for path in sorted(paths)
    ]
