# AVICA input-file editor: final check (2026-12-18)

## What was re-run in this review

| Check | Command (from the repo root) | Result |
|---|---|---|
| Targeted pytest | `PYTHONPATH=src .venv/bin/python -m pytest tests/test_input_files.py tests/test_input_files_edges.py tests/test_quickstart.py tests/test_avica_layout.py tests/test_studio_defs.py -q` | **117 passed**, 0 failed, 0 xfailed (23.1 s) |
| Node unit tests | `node tests/studio_js/<name>.test.mjs` | input_file_editor 2/2, avica_wizard 3/3, quickstart_paths 1/1, workflow_edit 11/11 (**17 passed**, 0 failed) |
| Playwright test | `node tests/studio_js/input_file_editor.browser.test.mjs` | 1 skipped (Playwright is not installed). The Brave run below covers the same ground. |
| Real Brave (headless, isolated temporary profile) | `bash docs/avica-kv-editor/browser/run.sh` | exit 0, ended with `PASS: no runtime exceptions or non-AVICA writes`. All 9 screenshots were regenerated at 14:38. |
| `git diff --check` | | clean |

The hash of `git diff` was the same before and after the Brave run, so the driver changed no tracked files. I did not re-run the full suite. The fix stage's run (fixes.md) had 7 failures and 7 errors, all matching the baseline except `test_public_api.py::test_version_uses_four_components`. That one fails because the `.venv` has stale `alfrd-0.4.0.2.dist-info` metadata. It is not a product regression.

## What was checked in the real browser (driver.log, console.json, screenshots)

- **Workflow button and modal**: the `avica.inp` button sits next to Edit workflow and opens the light "Edit avica.inp" key/value modal.
- **Edit, add, save, reopen**: the first and second saves both report `Saved` with no false 409. After reopening, the values are `x=3, browser_test=added`. The file on disk matches, and `avica.inp.bak` exists.
- **External change while the dialog is open**: the save returns 409 and shows "File changed on disk; reload before saving … Reload to reconcile" (`conflict.png`, checked by eye).
- **Metadata view**: array.inp and observation.inp each have an Edit action, and array.inp saved `x = 42`.
- **Lockdown (fixed)**: with `lockdown.read_only=true`, GET returns `writable=false`. All value fields and Save are disabled, and the footer says "this Studio is read-only (superuser setting lockdown.read_only)". POST returns 403. Checked by eye in `lockdown.png`.
- **Non-AVICA project (fixed)**: there is no avica.inp button (`basic.png`, checked by eye). GET and POST both return 403 "Input editing requires an AVICA project", and no avica.inp is created.
- **Keyboard**: Enter opens the modal and focus goes to the first value. Tab stays inside the modal. Escape returns focus to the button that opened it. A dirty Escape asks to discard. Reopening shows fresh values.
- **JS errors**: console.json has no `Runtime.exceptionThrown`. The only entries are the expected 409 and 403 network messages.

## What was fixed (reviewed in the uncommitted diff)

1. **Medium: non-AVICA projects could create avica.inp through the API.** `src/alfrd/input_files.py:39` now refuses with 403 unless the manifest template is `avica`. This check runs before any path is resolved. The strict xfail was removed, and the test now passes.
2. **Medium: GET advertised `writable=true` under superuser lockdown.** `src/alfrd/gui/studio.py` (the `project_input_file` handler) now combines `mutations_enabled()` with `lockdown_refusal(["file_edits"])` and returns the policy reason. `security.py` also adds the endpoint to the `file_edits` locked set, so POST is refused as well. Tests cover both `read_only` and `file_edits`.

## Still open

| Severity | Issue |
|---|---|
| Low | **The footer status stays at "Saving…" after a failed save.** In `src/alfrd/web/js/components/input_file_editor.js:82-83`, the `catch` sets the error text but neither the `catch` nor the `finally` resets `status`. After a 409 or 403 the footer keeps saying "Saving…" even though the request has finished. You can see this in `conflict.png`. The error line and the disabled Save are correct, so only the label is misleading. The fix is one line: `status.textContent = ""` in the catch. |
| Nit | Under lockdown, the "Edit complete text" and "Reload" buttons stay enabled. Text mode then shows a disabled textarea, so nothing can be written. This is cosmetic only. |
| Known limitation (carried over) | Race with an external writer or a symlink swap between the check and the write. This is documented as a filesystem limitation in the original summary (issue 3). |
| Test tooling | The Playwright test always skips here because Playwright is not installed. The Brave CDP driver is the real browser coverage. |
| Environment | One full-suite failure comes from stale `.venv` dist-info (0.4.0.2 vs 0.4.0.3). Reinstalling the package into `.venv` (`uv pip install -e .`) should clear it. |

## How to run the browser check again

From `/mnt/6438D98627D1388F/Intelligence/gh/alfrd`:

```sh
bash docs/avica-kv-editor/browser/run.sh
tail -1 docs/avica-kv-editor/browser/driver.log   # expect: PASS: no runtime exceptions or non-AVICA writes
```

Requirements:
- the alfrd uv-tool Python (`~/.local/share/uv/tools/alfrd/bin/python`)
- `/usr/bin/brave-browser`
- Node 22
- free localhost ports 18761 and 18762, plus permission to bind them. In a sandbox without socket access, Brave fails with EPERM.

The script starts a throwaway fixture server (`server.py`, temporary projects under `/tmp/alfrd-browser-*`) and Brave with a fresh `/tmp/alfrd-brave-profile-*` profile. Your personal profile is never used. It then runs `driver.mjs` and kills both processes on exit. Screenshots, `driver.log` and `console.json` in this folder are overwritten on each run.

Nothing was committed. HEAD is still `dbefb53` ("version update"), and all changes remain uncommitted in the working tree.
