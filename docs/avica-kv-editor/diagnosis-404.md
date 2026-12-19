# Edit observation.inp: running-server diagnosis

Inspected 2026-12-18, approximately 14:46–14:50 IST. Root cause: **the GUI process predates the new input-file route and has a stale Flask route table**. Its editable installation already points at the correct checkout. No reinstall or source fix is needed for this route-level failure.

## Process and import evidence

The host process inspection (outside the sandbox PID namespace) found one GUI server:

| PID | Start (IST, 2026-12-18) | Command | cwd |
|---|---|---|---|
| 140174 | 13:16:41 | `/home/avi/.local/share/uv/tools/alfrd/bin/python /home/avi/.local/bin/alfrd gui` | `/home/avi` |
| 140183 | 13:16:42 | `/home/avi/.local/share/uv/tools/alfrd/bin/python -u -m alfrd.extensions.services telegram run` | `/home/avi` |

PID 140183 is the Telegram service child, not another GUI. Both executables resolve through `/proc/<pid>/exe` to `/home/avi/.local/share/uv/python/cpython-3.14.5-linux-x86_64-gnu/bin/python3.14`. The tool venv's site-packages editable `.pth` contains `/mnt/6438D98627D1388F/Intelligence/gh/alfrd/src`; its `alfrd*.dist-info/direct_url.json` contains `{"url":"file:///mnt/6438D98627D1388F/Intelligence/gh/alfrd","dir_info":{"editable":true}}`. A separate `python -B` using that interpreter resolves `alfrd.__file__` to that checkout's `src/alfrd/__init__.py`. This establishes import provenance; no memory injection was used to inspect live Python objects.

`ss -ltnp` attributes `127.0.0.1:5000` to PID 140174. Source mtimes are `studio.py`: **14:28:01.925926700 IST**, `input_files.py`: **14:28:39.796782900 IST**, over an hour after server startup. A fresh Flask app registering the current `studio_api` blueprint lists `/api/studio/projects/<project_name>/input-file`. The blueprint registration is present in `gui/__init__.py:98–122`; the handler is at `gui/studio.py:751`.

## Live HTTP evidence

Read-only curl GETs to `http://127.0.0.1:5000` returned:

| URL | Status | Body |
|---|---|---|
| `/studio/projects/avica-project/input-file?path=observation.inp` | 404 | default HTML below |
| `/api/studio/projects/avica-project/input-file?path=observation.inp` | 404 | default JSON below |
| `/api/studio/projects/khagol.mnt.6438D98627D1388F.Intelligence.tests.avica_0.3.avica-project/input-file?path=observation.inp` | 404 | same default JSON |
| `/api/studio/projects/avica-project/input-file?path=reductions%2FBV015%2Fwd%2Finput_template%2Fobservation.inp` | 404 | same default JSON |
| `/api/studio/session` | 401 | `{"error":{"code":401,"message":"access token required: open the link printed by `alfrd serve`"}}` |
| `/api/studio/avica/avica-project/layout` | 401 | same authentication JSON |
| `/studio/projects/avica-project/avica-inp` | 404 | default HTML (not a current source route) |

Default HTML (207 bytes):

```html
<!doctype html>
<html lang=en>
<title>404 Not Found</title>
<h1>Not Found</h1>
<p>The requested URL was not found on the server. If you entered the URL manually please check your spelling and try again.</p>
```

Default API JSON (156 bytes):

```json
{"error":{"code":404,"message":"The requested URL was not found on the server. If you entered the URL manually please check your spelling and try again."}}
```

The frontend correctly prepends `/api` (`web/js/data/server.js:8,44`) to the endpoint at line 157. Testing only the unprefixed URL would be misleading. Existing registered routes reach authentication (401), while the new route returns the routing 404 even with a valid discovered path. No access tokens were read or exposed. A live route enumeration endpoint was not available; the route list above was obtained from a separate fresh import.

## Project and input validation

The runtime database was opened with SQLite `mode=ro`. Saved Studio selection includes the canonical identifier `khagol.mnt.6438D98627D1388F.Intelligence.tests.avica_0.3.avica-project`, row UUID `87d20075-aa04-4757-9fab-36f59aeb91ca`, name `avica-project`, root `/mnt/6438D98627D1388F/Intelligence/tests/avica_0.3`. Another remembered project shares the display name but is absent from the saved shown selection; use the canonical identifier for unambiguous checks.

Its `alfrd.yaml:23` declares `template: avica`; a fresh `template_name(studio_manifest(root))` returns `avica`. Read-only `collect_studio_files(root, log_tail=0)` lists:

- `reductions/BV015/wd/input_template/observation.inp` (264 bytes)
- `reductions/BW106/wd_1/input_template/observation.inp` (258 bytes)

Both are in `input_files.eligible(root)` and `input_files.representation(root, full_relative_path)` succeeds with `exists=True`, `format=key_value`. Thus encoding, symlinks, eligibility and size do not block these files. The raw scanner lists `rel`, size and mtime rather than a `kind` field; this inspection did not independently verify the live Metadata row's `kind: input` label behind authentication.

Bare `observation.inp` is **not** a valid project-relative discovered input: fresh representation raises `InputError(404, "Not a discovered input file")` at `input_files.py:64–65`. The route catches this and would return that custom JSON message, unlike the observed default routing error. After restarting, any caller actually sending only the basename must send one of the full relative paths above; no evidence here establishes that the GUI does send only the basename (the task's test URL does).

## Remedy for the user (not executed)

At a convenient point after active work finishes, stop the existing GUI with Ctrl-C in its owning terminal, then launch the same installed command:

```bash
cd /home/avi
rtk /home/avi/.local/bin/alfrd gui --host 127.0.0.1 --port 5000
```

Reload the GUI and retry Edit. The existing editable installation requires no reinstall. Do not start a second server on port 5000 while PID 140174 still owns it. If explicitly opening this project instead of restoring the saved selection is desired, the equivalent command is:

```bash
rtk /home/avi/.local/bin/alfrd serve --host 127.0.0.1 --port 5000 --project /mnt/6438D98627D1388F/Intelligence/tests/avica_0.3
```

No source files were modified, and no server processes were stopped, restarted or signaled. Only this report and a temporary diagnostic script were written. Imports used `-B` to avoid bytecode writes.
