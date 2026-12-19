# Confirmed defect fixes — 2026-12-18

No commits made. Existing workspace changes preserved.

| Defect | Focused change | Regression |
|---|---|---|
| Non-AVICA projects could create avica.inp through the API | src/alfrd/input_files.py:38 checks the resolved manifest template before resolving any editable path; refuses with 403 | tests/test_input_files_edges.py:183 test_http_non_avica_project_has_no_editable_input; strict xfail removed, now passes |
| GET ignored superuser lockdown, enabling edits which POST refused | src/alfrd/gui/studio.py:766 uses lockdown_refusal(["file_edits"]) alongside session mutation eligibility and returns the refusal reason | tests/test_input_files_edges.py:135 and :155 assert writable=false and policy reason for both read_only and file_edits lockdown |

No additional UI/console/409 defects were confirmed. The existing editor consumes writable and disables fields and Save correctly with the corrected response.

Validation:

- Targeted pytest: 117 passed (input_files, input_files_edges, quickstart, avica_layout, studio_defs) (fix-pytest.log).
- Node unit tests: all 4 files passed (input_file_editor, avica_wizard, quickstart_paths, workflow_edit) (fix-node-unit.log).
- Node Playwright test: 1 skipped because Playwright is unavailable (fix-node-browser.log); actual Brave CDP verification completed instead.
- Saved Brave run.sh rerun with isolated temporary server/project/profile and localhost socket permission. driver.mjs now sends a valid non-AVICA POST independently of the refused GET. driver.log confirms GET/POST 403, lockdown writable=false/POST 403, disabled fields and Save, successful Metadata and repeated saves, expected external-edit 409, keyboard/focus behavior, no Runtime.exceptionThrown. All screenshots refreshed: workflow, modal, saved, conflict, metadata, metadata-saved, keyboard, lockdown, basic. console.json contains expected HTTP refusal/conflict network messages only.
- Full suite: parallel non-serial portion **7 failed, 2085 passed, 1 skipped, 11 xfailed, 7 errors** in 216.49s; serial portion **8 passed, 2111 deselected** in 23.64s. Full failure list is in fix-full-parallel.log. Baseline comparison: all six failed test IDs and all seven error IDs in `/mnt/6438D98627D1388F/Intelligence/agents/alfrd_brainstorm/docs/avica-wizard/baseline-output.txt` recur. The one additional failure is `tests/test_public_api.py::test_version_uses_four_components`: expected 0.4.0.3, actual 0.4.0.2. This is environmental stale installed metadata: `importlib.metadata.distribution("alfrd")` resolves `.venv/lib/python3.14/site-packages/alfrd-0.4.0.2.dist-info`. Both HEAD and working-tree pyproject.toml declare 0.4.0.3; `git diff -- pyproject.toml src/alfrd/__init__.py` is empty. No version code or metadata was changed by these fixes. Thus the raw count is one above baseline, with no additional product regression. The full parallel run remains in fix-full-parallel.log; the serial portion was rerun and passed. Initial interrupted sequential output remains in fix-full-suite.log and is not included in final counts.

Read the supplied summary at `/mnt/6438D98627D1388F/Intelligence/agents/alfrd_brainstorm/docs/avica-kv-editor/summary.md`. Issues 1 and 2 are fixed above; issue 4 now has real Brave evidence. The documented external-writer/symlink race (issue 3) remains a filesystem limitation. Issue 5 lists contract/design differences, not additional confirmed browser defects: numeric conflict code, cache refresh, and refusal of unsupported files/paths remain as documented. No further UI, console or false-409 defects were found.

Final rerun: the unprivileged Brave attempt encountered EPERM on localhost; the isolated fixture rerun with socket permission exited 0, refreshed screenshots, and ended `PASS: no runtime exceptions or non-AVICA writes`. This is an environment requirement, not a blocked UI check. `git diff --check` passes. Nothing committed.
