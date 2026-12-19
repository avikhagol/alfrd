# Metadata edit icon

Replaced the Metadata input-file text action in `src/alfrd/web/js/components/details_avica.js` with the existing `icon("edit")` pencil and `icon-btn sm` styles. Native buttons retain keyboard activation, focus styling, the existing data-input-edit handler and visibility conditions. Each has a filename-specific title and aria-label; the SVG is decorative. Backend routes and permission logic are unchanged. Existing row flex alignment keeps the control compact and centered.

Verification:
- Node: input_file_editor, avica_wizard, quickstart_paths and workflow_edit: **17 passed**.
- Node input_file_editor.browser: **1 skipped**, Playwright unavailable; direct Brave CDP verification covered the live UI.
- `PYTHONPATH=src .venv-merge-check/bin/python -m pytest tests/test_input_files.py tests/test_input_files_edges.py tests/test_quickstart.py tests/test_avica_layout.py tests/test_studio_defs.py -q`: **117 passed** (22.53 seconds).
- `bash docs/avica-kv-editor/edit-icon-browser/run.sh`: fresh source-backed server on port 19871, fresh Brave profile/CDP on 19872. Verified no visible edit text, title/aria-label, Tab reachability, Enter activation and clicking observation.inp opens the key/value modal. The inherited r0003 driver additionally checks saves, conflict handling, lockdown disabled fields/save and non-AVICA refusal. Stable data attributes and aria-label selectors are used; no existing tests required visible-text selector updates.

Artifacts: `edit-icon-browser/metadata-icon.png` shows the pencil controls; `edit-icon-browser/metadata-icon-modal.png` shows the opened observation.inp modal. Reproducible driver, run script and logs are in that directory. The harness reuses `browser/server.py` without modifying it. Initial verification encountered sandbox loopback restrictions and an older CDP browser on the original ports; the successful run uses isolated ports.

**Restart your running `alfrd serve` to see the change.** No commit was made. Earlier working-tree changes were preserved.
