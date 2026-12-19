# Brave verification — 2026-12-18

Real Studio UI was exercised through Node 22 built-in WebSocket/fetch and Chrome DevTools Protocol, not only HTTP tests. Brave version: `Brave Browser 159.1.101.66`.

Launch command for the final isolated browser:

```sh
/usr/bin/brave-browser --headless=new --remote-debugging-port=18762 --user-data-dir=/tmp/alfrd-brave-profile-verify2 --no-first-run --no-sandbox about:blank
```

The first sandbox launch failed with socket permission errors; escalated localhost server/browser launches succeeded. No personal Brave profile was used. The first successful browser used `/tmp/alfrd-brave-profile-$RANDOM`; a fresh profile was used after a driver dialog-handling stall. Ports 18761/18762 were unused before launch. The Flask application factory served the real Studio and API with a temporary runtime database and local access-token requirement disabled. Server command: `PYTHONPATH=src /home/avi/.local/share/uv/tools/alfrd/bin/python docs/avica-kv-editor/browser/server.py 18761`. Test projects were scaffolded with `create_project(..., template='avica'/'basic')` under `/tmp/alfrd-browser-hgbkov2w`. AVICA includes avica.inp and reductions/RDV41/wd/input_template/{array,observation}.inp. Retry fixture uses draft target TEST and avica.meta/sources_X_TEST.avica so the real Metadata view resolves the workdir.

All evidence paths below are relative to this report's directory.

| Check | Result | Evidence |
|---|---|---|
| (a) Workflow button | PASS | `workflow.png`: edit icon and avica.inp beside Edit workflow. |
| (b) Light modal | PASS | `modal.png`: Edit avica.inp, labeled value fields and Add key; no wizard. |
| (c) Edit/add/save/reopen/backup | PASS | `saved.png`, `driver.log`: x becomes 2, browser_test=added, reopen later reads x=3 and added key; disk content verified and avica.inp.bak exists. |
| (d) Second save | PASS | Same dialog changes x to 3; status Saved; no false 409. `driver.log`. |
| (e) External conflict | PASS | Append external=change on disk with dialog open, edit x and save. `conflict.png`: “File changed on disk; reload before saving Reload to reconcile before saving.” Expected 409 recorded in console. |
| (f) Metadata editing | PASS | `metadata.png`: both array.inp and observation.inp have Edit actions. `metadata-saved.png`: array.inp x=42, Saved; driver.log confirms disk x=42. |
| (g) Non-AVICA | FAIL (API); PASS (UI) | `basic.png`: no avica.inp button. `driver.log`: GET writable=true and POST 200 creates avica.inp with test=1 in basic project. |
| (h) Lockdown | FAIL | `lockdown.png`, driver.log: after policy read_only=true and full reload, action and fields remain enabled, editing enables Save; UI reports clear read-only refusal on save. GET writable=true; POST 403. |
| (i) JS errors | PASS | `console.json`: no Runtime.exceptionThrown; expected 409 network resource error only. Metadata and lockdown UI flows also exercised; expected 403 network error recorded. No Runtime.exceptionThrown events. Earlier driver-generated evaluation errors were corrected and are not product JS defects. |
| (j) Keyboard/close/state | PASS | `keyboard.png`, driver.log: focus button then CDP Enter opens modal, initial focus first value; 14 Tabs remain within modal and wrap through Close. Escape restores opener focus. Dirty Escape accepts discard; Close after save and reopen show fresh values and no stale error. |

## Defects

1. **Medium — non-AVICA saves allowed**, `src/alfrd/input_files.py:36` (target eligibility, through line 54). Create basic project, GET `/api/studio/projects/<id>/input-file`, POST file/exists/base_hash/format plus changes with session CSRF token. Actual: 200 and avica.inp created. Expected: refuse this AVICA-specific editor operation for non-AVICA projects. UI correctly hides button. Existing expected-failure test also covers this.
2. **Medium — writable flag ignores superuser lockdown**, `src/alfrd/gui/studio.py:766` and `src/alfrd/gui/security.py:108` (mutations_enabled). Set superuser lockdown.read_only=true and GET same endpoint. Actual writable=true, reason=null; POST correctly returns 403. Expected GET to advertise policy restriction. Reproduced in Brave: reload with policy active, open editor, change x: Save enables, then returns 403. Fields and edit action remain enabled. UI source: src/alfrd/web/js/components/input_file_editor.js:27 (writable relies on advertised flags), :54 (field disabled state). Severity Medium; server still protects disk.

## Tests and limitations

The three referenced files summary.md, verification.md, implementation.md do not exist in this checkout; sha256sum failed for each. Their supplied hashes could not be checked, and the exact prescribed test list could not be recovered. The available directly relevant tests were run instead:

* `PYTHONPATH=src .venv/bin/python -m pytest tests/test_input_files.py tests/test_input_files_edges.py -q`: **55 passed, 1 xfailed**, 4.92s (`pytest.log`).
* `node tests/studio_js/input_file_editor.test.mjs`: **2 passed**, 0 failed (`node-unit.log`).
* `node tests/studio_js/input_file_editor.browser.test.mjs`: **1 skipped**, Playwright unavailable (`node-browser.log`). Direct Brave CDP checks above provide actual UI coverage. Initial `node --test` runner output in node.log reports file-level counts; use the direct logs for accurate test counts.

The prior attempt’s temporary npm install did not produce Playwright; no global installation was performed. The installed alfrd Python environment lacks pytest; repository .venv supplied pytest. Lockdown probe disables access-token authentication in its isolated test client and uses session CSRF normally.

Rerun the self-contained fixture server and browser driver from the repository root with free ports 18761/18762:

```sh
bash docs/avica-kv-editor/browser/run.sh
```

Requires the existing alfrd tool Python, Brave and Node 22, and permission to bind localhost sockets. The driver accepts discard dialogs automatically. It saves screenshots and logs in this directory; rerunning overwrites those artifacts. It completes checks (a)–(j); known failures are reported above. server.py, driver.mjs, lockdown.py and run.sh are retained for review/reuse. Servers and Brave launched for this verification were stopped. No src/ files were edited by this task, no fixes were made, and nothing was committed; pre-existing uncommitted changes were preserved.

Retry completion: final fixture `/tmp/alfrd-browser-ldwrw_ib`; profile is randomized by mktemp in run.sh. Exact launch is the command above with `--user-data-dir` set to that run’s `/tmp/alfrd-brave-profile-XXXXXX` result. Final browser and server exited via run.sh EXIT trap. Before/after SHA-256 comparison of every src file returned true (`src-before.json`); no source changes or commits. Missing input documents remain a provenance/test-list limitation, not a blocker to the completed UI checks. Mailbox checked before finalization: no messages.
