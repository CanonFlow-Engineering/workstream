from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

REPO = Path(__file__).resolve().parents[2]
REAL_ROOT = REPO / "command-center"
spec = importlib.util.spec_from_file_location("workstream_installer", REAL_ROOT / "installer.py")
sys.path.insert(0, str(REAL_ROOT))
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.addCleanup(self.temp.cleanup)
        self.root = self.base / "catalog"
        self.rows = []
        for name, category in [("alpha", "languages/fsharp"), ("beta", "data/retrieval")]:
            folder = self.root / "skills" / category / name
            (folder / "references").mkdir(parents=True)
            description = f"Exercise {name}"
            (folder / "SKILL.md").write_text(
                f'---\nname: {name}\ndescription: "{description}"\n---\n\nRead [details](references/case.md).\n',
                encoding="utf-8",
            )
            (folder / "references/case.md").write_text("A concrete decision.\n", encoding="utf-8")
            self.rows.append({
                "name": name,
                "category": category,
                "path": f"skills/{category}/{name}",
                "description": description,
                "sourcePath": None,
                "files": {},
            })
        for name in installer.ARTIFACTS:
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(REAL_ROOT / name, self.root / name)
        self.original_root = installer.ROOT
        installer.ROOT = self.root
        self.addCleanup(self.restore_root)
        self.write_catalog()
        self.destination = self.base / "installed"

    def restore_root(self):
        installer.ROOT = REAL_ROOT

    def write_catalog(self):
        for row in self.rows:
            row["files"] = installer.files_under(self.root / row["path"])
        data = {
            "schemaVersion": "workstream-command-center/1",
            "source": {"repository": "synthetic", "revision": "0" * 40},
            "artifacts": {name: installer.digest(self.root / name) for name in installer.ARTIFACTS},
            "skills": self.rows,
        }
        (self.root / "catalog.json").write_text(json.dumps(data), encoding="utf-8")

    def test_pure_domain_validates_paths_and_selection(self):
        from domain.catalog_core import choose_rows, relative_path_error
        self.assertIsNone(relative_path_error("skills/example"))
        self.assertIsNotNone(relative_path_error("../outside"))
        chosen, error = choose_rows(installer.validate(), [], ["languages"], False)
        self.assertIsNone(error)
        self.assertEqual([row["name"] for row in chosen], ["alpha"])

    def test_sync_rejects_tampered_destination_before_mutation(self):
        source = self.base / "source"
        source.mkdir()
        original = self.root / "catalog.json"
        data = json.loads(original.read_text())
        data["skills"][0]["sourcePath"] = data["skills"][0]["path"]
        source_skill = source / data["skills"][0]["path"]
        shutil.copytree(self.root / data["skills"][0]["path"], source_skill)
        data["skills"][0]["path"] = "domain"
        original.write_text(json.dumps(data))
        protected = self.root / "domain/protected.txt"
        protected.parent.mkdir(exist_ok=True)
        protected.write_text("keep")
        with self.assertRaises(Exception):
            installer.sync(source, True)
        self.assertEqual(protected.read_text(), "keep")

    def test_sync_late_failure_preserves_original_catalog(self):
        source = self.base / "source"
        catalog_data = json.loads((self.root / "catalog.json").read_text())
        for row in self.rows:
            catalog_data["skills"][self.rows.index(row)]["sourcePath"] = row["path"]
        (self.root / "catalog.json").write_text(json.dumps(catalog_data))
        for row in self.rows:
            folder = source / row["path"]
            folder.mkdir(parents=True)
            for relative in row["files"]:
                target = folder / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text("updated")
        (source / self.rows[1]["path"]).rename(self.base / "removed-later-skill")
        before = {path.relative_to(self.root): path.read_bytes() for path in self.root.rglob("*") if path.is_file()}
        with self.assertRaises(Exception):
            installer.sync(source, True)
        after = {path.relative_to(self.root): path.read_bytes() for path in self.root.rglob("*") if path.is_file()}
        self.assertEqual(after, before)

    def test_sync_success_publishes_complete_validated_tree(self):
        source = self.base / "source"
        catalog_path = self.root / "catalog.json"
        data = json.loads(catalog_path.read_text())
        data["skills"][0]["sourcePath"] = self.rows[0]["path"]
        catalog_path.write_text(json.dumps(data))
        source_skill = source / self.rows[0]["path"]
        shutil.copytree(self.root / self.rows[0]["path"], source_skill)
        (source_skill / "references/case.md").write_text("Updated decision.\n")
        subprocess.run(["git", "-C", str(source), "init", "-q"], check=True)
        subprocess.run(["git", "-C", str(source), "add", "."], check=True)
        subprocess.run([
            "git", "-C", str(source), "-c", "user.name=Synthetic", "-c",
            "user.email=synthetic@example.test", "commit", "-qm", "fixture",
        ], check=True)
        self.assertTrue(installer.sync(source, True))
        self.assertEqual(
            (self.root / self.rows[0]["path"] / "references/case.md").read_text(),
            "Updated decision.\n",
        )
        installer.validate()
        self.assertFalse(any(self.base.glob(".workstream-sync-*")))

    def test_sync_backup_cleanup_failure_preserves_committed_tree(self):
        source = self.base / "source"
        catalog_path = self.root / "catalog.json"
        data = json.loads(catalog_path.read_text())
        data["skills"][0]["sourcePath"] = self.rows[0]["path"]
        catalog_path.write_text(json.dumps(data))
        source_skill = source / self.rows[0]["path"]
        shutil.copytree(self.root / self.rows[0]["path"], source_skill)
        (source_skill / "references/case.md").write_text("Committed new decision.\n")
        subprocess.run(["git", "-C", str(source), "init", "-q"], check=True)
        subprocess.run(["git", "-C", str(source), "add", "."], check=True)
        subprocess.run([
            "git", "-C", str(source), "-c", "user.name=Synthetic", "-c",
            "user.email=synthetic@example.test", "commit", "-qm", "fixture",
        ], check=True)
        original_rmtree = installer.shutil.rmtree
        def fail_backup_cleanup(path, *args, **kwargs):
            if ".workstream-sync-backup-" in str(path) and Path(path).name == "command-center":
                (Path(path) / "catalog.json").unlink()
                raise OSError("simulated cleanup failure")
            return original_rmtree(path, *args, **kwargs)
        with patch.object(installer.shutil, "rmtree", side_effect=fail_backup_cleanup):
            with self.assertRaisesRegex(OSError, "cleanup failure"):
                installer.sync(source, True)
        self.assertEqual(
            (self.root / self.rows[0]["path"] / "references/case.md").read_text(),
            "Committed new decision.\n",
        )
        self.assertTrue(catalog_path.exists())
        installer.validate()

    def test_unlisted_bytecode_cannot_be_installed(self):
        skill = self.root / self.rows[0]["path"]
        (skill / "extra.pyc").write_bytes(b"unlisted")
        with self.assertRaisesRegex(ValueError, "manifest|unsupported"):
            installer.install(installer.validate(), self.destination)
        self.assertFalse(self.destination.exists())

    def test_unlisted_resource_outside_skill_is_rejected(self):
        (self.root / "skills/extra.txt").write_text("orphan")
        with self.assertRaisesRegex(ValueError, "coverage|unlisted"):
            installer.validate()

    def test_install_checks_staged_bytes_before_publication(self):
        rows = installer.validate()
        real_copy = shutil.copytree

        def corrupt(source, target, *args, **kwargs):
            copied = real_copy(source, target, *args, **kwargs)
            if Path(target).name == "beta":
                (Path(target) / "SKILL.md").write_text("unexpected bytes")
            return copied

        with patch.object(installer.shutil, "copytree", side_effect=corrupt):
            with self.assertRaisesRegex(ValueError, "bytes|manifest"):
                installer.install(rows, self.destination)
        self.assertFalse(self.destination.exists())

    def test_verify_rejects_symlinked_destination_ancestor(self):
        rows = installer.validate()
        installer.install(rows, self.destination)
        alias = self.base / "alias"
        alias.symlink_to(self.base, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "symlink"):
            installer.verify(rows, alias / self.destination.name, True)

    def test_install_rejects_parent_traversal_before_writing(self):
        folder = self.base / "workspace"
        folder.mkdir()
        with self.assertRaisesRegex(ValueError, "traversal"):
            installer.install(installer.validate(), folder / ".." / "installed")
        self.assertFalse(self.destination.exists())

    def test_unlisted_artifact_and_link_cannot_enter_sync(self):
        extra = self.root / "untracked.txt"
        extra.write_text("unlisted")
        with self.assertRaisesRegex(ValueError, "unlisted"):
            installer.validate()
        extra.unlink()
        extra.symlink_to(self.base)
        with self.assertRaisesRegex(ValueError, "symlink"):
            installer.validate()

    def test_sync_rejects_changed_bytes_during_copy(self):
        source = self.base / "source"
        row = self.rows[0]
        row["sourcePath"] = row["path"]
        self.write_catalog()
        upstream = source / row["path"]
        shutil.copytree(self.root / row["path"], upstream)
        before = installer.files_under(self.root)
        real_copy = shutil.copytree

        def corrupt(src, dest, *args, **kwargs):
            result = real_copy(src, dest, *args, **kwargs)
            if Path(src) == upstream:
                (Path(dest) / "references/case.md").write_text("changed during sync")
            return result

        with patch.object(shutil, "copytree", side_effect=corrupt), patch.object(installer.subprocess, "run") as run:
            run.return_value.stdout = "1" * 40
            run.return_value.returncode = 0
            with self.assertRaisesRegex(ValueError, "staged bytes"):
                installer.sync(source, True)
        self.assertEqual(installer.files_under(self.root), before)

    def test_sync_reports_removed_added_and_changed_files(self):
        source = self.base / "source"
        row = self.rows[0]
        row["sourcePath"] = row["path"]
        self.write_catalog()
        folder = source / row["path"]
        folder.mkdir(parents=True)
        (folder / "SKILL.md").write_text("changed")
        (folder / "new.md").write_text("new")
        with patch("builtins.print") as report:
            self.assertFalse(installer.sync(source, False))
        for line in ["alpha: removed references/case.md", "alpha: added new.md", "alpha: changed SKILL.md"]:
            report.assert_any_call(line)

    def test_sync_publication_failure_restores_original(self):
        source = self.base / "source"
        source.mkdir()
        before = installer.files_under(self.root)
        original = Path.rename

        def fail_stage(path, target):
            if path.parent.name.startswith(".workstream-sync-stage-"):
                raise OSError("simulated failed publication")
            return original(path, target)

        with patch.object(Path, "rename", fail_stage), patch.object(installer.subprocess, "run") as run:
            run.return_value.stdout = "1" * 40
            run.return_value.returncode = 0
            with self.assertRaisesRegex(OSError, "failed publication"):
                installer.sync(source, True)
        self.assertEqual(installer.files_under(self.root), before)
        installer.validate()

    def test_sync_preserves_original_backup_if_destination_reappears(self):
        source = self.base / "source"
        source.mkdir()
        before = installer.files_under(self.root)
        original = Path.rename

        def reappear(path, target):
            if path.parent.name.startswith(".workstream-sync-stage-"):
                self.root.mkdir()
                (self.root / "other.txt").write_text("other work")
                raise OSError("destination reappeared")
            return original(path, target)

        with patch.object(Path, "rename", reappear), patch.object(installer.subprocess, "run") as run:
            run.return_value.stdout = "1" * 40
            run.return_value.returncode = 0
            with self.assertRaisesRegex(OSError, "destination reappeared"):
                installer.sync(source, True)
        self.assertEqual((self.root / "other.txt").read_text(), "other work")
        backups = list(self.base.glob(".workstream-sync-backup-*/command-center"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(installer.files_under(backups[0]), before)

    def test_sync_preserves_replacement_during_post_swap_validation(self):
        source = self.base / "source"
        source.mkdir()
        before = installer.files_under(self.root)
        original_validate = installer.validate

        def replace_at_validation():
            if installer.raw_catalog()["source"]["revision"] == "1" * 40:
                self.root.rename(self.base / "detached")
                self.root.mkdir()
                (self.root / "other.txt").write_text("other work")
                raise ValueError("concurrent replacement")
            return original_validate()

        with patch.object(installer, "validate", side_effect=replace_at_validation), patch.object(installer.subprocess, "run") as run:
            run.return_value.stdout = "1" * 40
            run.return_value.returncode = 0
            with self.assertRaisesRegex(ValueError, "concurrent replacement"):
                installer.sync(source, True)
        self.assertEqual((self.root / "other.txt").read_text(), "other work")
        backups = list(self.base.glob(".workstream-sync-backup-*/command-center"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(installer.files_under(backups[0]), before)

    def test_sync_post_swap_validation_failure_restores_original(self):
        source = self.base / "source"
        source.mkdir()
        before = installer.files_under(self.root)
        with patch.object(installer, "validate", side_effect=[self.rows, ValueError("invalid swap")]), patch.object(installer.subprocess, "run") as run:
            run.return_value.stdout = "1" * 40
            run.return_value.returncode = 0
            with self.assertRaisesRegex(ValueError, "invalid swap"):
                installer.sync(source, True)
        self.assertEqual(installer.files_under(self.root), before)
        installer.validate()

    def test_sync_partial_backup_cleanup_preserves_published_catalog(self):
        source = self.base / "source"
        source.mkdir()
        original = shutil.rmtree

        def cleanup(path, *args, **kwargs):
            if Path(path).parent.name.startswith(".workstream-sync-backup-"):
                (Path(path) / "installer.py").unlink()
                raise OSError("simulated backup cleanup failure")
            return original(path, *args, **kwargs)

        with patch.object(shutil, "rmtree", side_effect=cleanup), patch.object(installer.subprocess, "run") as run:
            run.return_value.stdout = "1" * 40
            run.return_value.returncode = 0
            with self.assertRaisesRegex(OSError, "cleanup"):
                installer.sync(source, True)
        installer.validate()
        self.assertEqual(installer.raw_catalog()["source"]["revision"], "1" * 40)

    def test_workflow_identities_are_discoverable_offline(self):
        help_text = subprocess.check_output([sys.executable, str(REAL_ROOT / "installer.py"), "--help"], text=True)
        workflows = json.loads((REAL_ROOT / "workflows.json").read_text())
        skill = (REAL_ROOT / "skills/engineering/workflow/workstream/SKILL.md").read_text()
        for profile in workflows["profiles"]:
            self.assertIn(profile["id"], help_text)
            self.assertIn(profile["id"], skill)

    def test_rehashed_workflow_with_missing_claim_is_rejected(self):
        path = self.root / "workflows.json"
        data = json.loads(path.read_text())
        data["profiles"][0]["events"].remove("work.claimed")
        path.write_text(json.dumps(data))
        self.write_catalog()
        with self.assertRaisesRegex(ValueError, "workflow"):
            installer.validate()

    @unittest.skipUnless(sys.version_info >= (3, 11), "Python safe path requires 3.11")
    def test_isolated_installer_uses_its_own_catalog_module(self):
        result = subprocess.run([sys.executable, "-I", str(REAL_ROOT / "installer.py"), "validate"],
                                cwd=self.base, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_source_root_symlink_is_rejected(self):
        source = self.base / "linked-source"
        source.symlink_to(self.root, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "symlink"):
            installer.sync(source, False)

    def test_upstream_path_must_match_the_curated_identity(self):
        self.rows[0]["sourcePath"] = self.rows[1]["path"]
        self.write_catalog()
        with self.assertRaisesRegex(ValueError, "source path"):
            installer.validate()

    def test_real_catalog_validates(self):
        installer.ROOT = REAL_ROOT
        rows = installer.validate()
        self.assertEqual(len(rows), 8)
        self.assertEqual(len({row["name"] for row in rows}), 8)

    def test_real_catalog_installs_and_verifies_offline(self):
        installer.ROOT = REAL_ROOT
        rows = installer.validate()
        installer.install(rows, self.destination)
        installer.verify(rows, self.destination, True)
        self.assertEqual(len(list(self.destination.iterdir())), 8)

    def test_fresh_clone_needs_no_host_source(self):
        clone_root = self.base / "fresh-clone"
        clone = clone_root / "command-center"
        shutil.copytree(REAL_ROOT, clone)
        destination = self.base / "fresh-workspace"
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        for arguments in [
            ["validate"],
            ["install", "--all", "--dest", str(destination)],
            ["verify", "--all", "--dest", str(destination)],
        ]:
            result = subprocess.run(
                [sys.executable, str(clone / "installer.py"), *arguments],
                cwd=self.base,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_flat_install_preserves_references(self):
        rows = installer.validate()
        installer.install(rows, self.destination)
        self.assertEqual(
            (self.destination / "alpha/references/case.md").read_text(),
            "A concrete decision.\n",
        )

    def test_source_tamper_fails_manifest(self):
        (self.root / self.rows[0]["path"] / "SKILL.md").write_text("changed")
        with self.assertRaisesRegex(ValueError, "manifest"):
            installer.validate()

    def test_artifact_tamper_fails_manifest(self):
        (self.root / "action.yml").write_text("changed")
        with self.assertRaisesRegex(ValueError, "artifacts"):
            installer.validate()

    def test_installed_tamper_fails_verification(self):
        rows = installer.validate()
        installer.install(rows, self.destination)
        (self.destination / "alpha/SKILL.md").write_text("changed")
        with self.assertRaisesRegex(ValueError, "installed bytes"):
            installer.verify(rows, self.destination, True)

    def test_collision_preserves_existing_work(self):
        (self.destination / "beta").mkdir(parents=True)
        (self.destination / "beta/user.txt").write_text("keep")
        with self.assertRaisesRegex(ValueError, "overwrite"):
            installer.install(installer.validate(), self.destination)
        self.assertFalse((self.destination / "alpha").exists())
        self.assertEqual((self.destination / "beta/user.txt").read_text(), "keep")

    def test_copy_failure_publishes_no_partial_skills(self):
        real_copy = installer.shutil.copytree
        count = 0
        def fail_copy(*args, **kwargs):
            nonlocal count
            count += 1
            if count == 2:
                raise OSError("simulated full disk")
            return real_copy(*args, **kwargs)
        with patch.object(installer.shutil, "copytree", side_effect=fail_copy):
            with self.assertRaisesRegex(OSError, "full disk"):
                installer.install(installer.validate(), self.destination)
        self.assertFalse(self.destination.exists())

    def test_rename_failure_rolls_back_published_skill(self):
        original = Path.rename
        count = 0
        def fail_rename(path, target):
            nonlocal count
            count += 1
            if count == 2:
                raise OSError("simulated rename failure")
            return original(path, target)
        with patch.object(Path, "rename", fail_rename):
            with self.assertRaisesRegex(OSError, "rename failure"):
                installer.install(installer.validate(), self.destination)
        self.assertFalse(self.destination.exists())

    def test_catalog_path_cannot_escape(self):
        self.rows[0]["path"] = "../outside"
        (self.root / "catalog.json").write_text(json.dumps({
            "schemaVersion": "workstream-command-center/1",
            "skills": self.rows,
            "artifacts": {},
        }))
        with self.assertRaises(ValueError):
            installer.validate()

    def test_unlisted_skill_is_rejected(self):
        extra = self.root / "skills/data/extra"
        extra.mkdir(parents=True)
        (extra / "SKILL.md").write_text("unlisted")
        with self.assertRaisesRegex(ValueError, "coverage"):
            installer.validate()

    def test_broken_reference_is_rejected(self):
        (self.root / self.rows[0]["path"] / "references/case.md").unlink()
        self.write_catalog()
        with self.assertRaisesRegex(ValueError, "broken local link"):
            installer.validate()

    def test_cross_skill_link_is_rejected(self):
        file = self.root / self.rows[0]["path"] / "SKILL.md"
        file.write_text(file.read_text() + "[cross](../../../data/retrieval/beta/SKILL.md)\n")
        self.write_catalog()
        with self.assertRaisesRegex(ValueError, "flat install"):
            installer.validate()

    def test_source_symlink_is_rejected(self):
        folder = self.root / self.rows[0]["path"]
        (folder / "linked").symlink_to(self.base)
        with self.assertRaisesRegex(ValueError, "unsupported|symlink"):
            installer.validate()

    def test_destination_symlink_is_rejected(self):
        real = self.base / "real"
        real.mkdir()
        self.destination.symlink_to(real)
        with self.assertRaisesRegex(ValueError, "symlink"):
            installer.install(installer.validate(), self.destination)

    def test_exact_root_rejects_unexpected_skill(self):
        rows = installer.validate()
        installer.install(rows, self.destination)
        (self.destination / "unexpected").mkdir()
        with self.assertRaisesRegex(ValueError, "installed root"):
            installer.verify(rows, self.destination, True)


if __name__ == "__main__":
    unittest.main()
