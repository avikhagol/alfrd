"""Import-free reader for an AVICA reduction tree.

ALFRD never imports AVICA. This module only reads the files AVICA leaves on
disk next to an ``alfrd.yaml``::

    <root>/
      alfrd.yaml                 ALFRD project (name = ALFRD project)
      avica.inp                  AVICA config (key = value, ``<step>.<param>`` allowed)
      avica.summary.json         optional cache of ``avica pipe config --summary``
      avica.logs/                avica__log-*.log, avica_crash_<step>.json
      <target_dir>/              from the resolved AVICA config (default ``reductions/``)
        result__<TARGET>__<CODE>__<wd>.csv
                                 per-target step history (one per code + work dir;
                                 AVICA <= 0.3: <TARGET>_result.csv)
        <CODE>/wd/               AVICA project code (e.g. BV019, RDV41) work dir
          avica.meta/            JSON sidecars ``*.avica``, ``listobs.json``, ``*.out``
          input_template/        rPicard ``*.inp`` templates
          wd_<band>/             per-band work dirs
          wd_<band>_<TARGET>/    per-band, per-target work dirs (+ input_template_<band>_<TARGET>/)

Naming: an *ALFRD project* is what ``alfrd.yaml`` declares; an *AVICA project
code* is the observation code taken from the FITS files (the ``<CODE>`` folder).
One ALFRD project holds many targets and a target may appear under several
project codes.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Mapping

AVICA_STEPS = (
    "preprocess_fitsidi",
    "fits_to_ms",
    "phaseshift",
    "avica_avg",
    "avicameta_ms",
    "avica_snr",
    "avica_fill_input",
    "avica_split_ms",
    "rpicard",
)

#: Values AVICA uses when neither avica.inp nor the summary provide one.
DEFAULT_CONFIG = {
    "target_dir": "reductions/",
    "picard_input_template_update": "",
}

SUMMARY_FILENAMES = ("avica.summary.json", "avica.summary.txt")
CONFIG_FILENAME = "avica.inp"
LOGS_DIRNAME = "avica.logs"
META_DIRNAME = "avica.meta"
RESULT_SUFFIX = ".csv"
PICARD_INP_FILES = ("array.inp", "observation.inp", "array_finetune.inp", "flagging.inp", "constants.inp")

_MAX_TEXT = 2 * 1024 * 1024
_BAND_TARGET = re.compile(r"^wd_(?P<band>[A-Z][A-Z0-9]*?)(?:_(?P<target>.+))?$")
_META_TARGET = re.compile(r"^(?P<kind>[a-z][a-z_]*?)_(?P<band>[A-Z][A-Z0-9]*)_(?P<target>.+)\.(?:avica|out)$")


# ---------------------------------------------------------------------------
# alfrd.yaml `avica:` block

_YAML_CACHE: dict[str, tuple[tuple[int, int], Any]] = {}


def load_yaml_cached(path: str | Path) -> Any:
    """``yaml.safe_load`` of a file, parsed again only when its size or mtime changes.

    The live watcher reads alfrd.yaml and the template several times per pass;
    parsing dominated its cost. Returns a deep copy (callers may mutate it) and
    re-raises ``yaml.YAMLError`` / ``OSError`` like a plain load.
    """
    import copy

    import yaml

    p = Path(path)
    st = p.stat()
    key = str(p.resolve())
    sig = (st.st_size, st.st_mtime_ns)
    hit = _YAML_CACHE.get(key)
    if hit is None or hit[0] != sig:
        try:
            value: Any = yaml.safe_load(p.read_text(encoding="utf-8"))
        except yaml.YAMLError as error:
            value = error
        if len(_YAML_CACHE) > 64:
            _YAML_CACHE.clear()
        _YAML_CACHE[key] = hit = (sig, value)
    if isinstance(hit[1], yaml.YAMLError):
        raise hit[1]
    return copy.deepcopy(hit[1])


def manifest_avica(root: str | Path) -> dict[str, Any]:
    """Return the optional ``avica:`` block of the active manifest (see alfrd.manifest_paths)."""
    import yaml

    from alfrd.manifest_default import default_manifest_data
    from alfrd.manifest_paths import project_manifest

    path = project_manifest(root)
    if path is not None:
        try:
            data = load_yaml_cached(path) or {}
        except (yaml.YAMLError, OSError):
            return {}
        block = data.get("avica") if isinstance(data, dict) else None
        return dict(block) if isinstance(block, dict) else {}
    block = default_manifest_data(root).get("avica")  # no local alfrd.yaml: the default one
    return dict(block) if isinstance(block, dict) else {}


def _targets_csv_rel(root: Path) -> str | None:
    """``targets.csv`` of alfrd.yaml (default ``alfrd.targets.csv``), relative, or None when outside the root."""
    try:
        from alfrd.studio_defs import studio_manifest

        block = studio_manifest(root).get("targets")
    except Exception:  # noqa: BLE001 - a broken alfrd.yaml is reported elsewhere
        block = None
    name = str(block.get("csv") or "") if isinstance(block, dict) else ""
    path = Path(name or "alfrd.targets.csv")
    if path.is_absolute() or ".." in path.parts:
        return None
    return path.as_posix()


# ---------------------------------------------------------------------------
# key = value files


def _coerce(value: str) -> Any:
    text = value.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "'\"":
        text = text[1:-1]
    low = text.lower()
    if low in {"true", "false"}:
        return low == "true"
    if low == "none":
        return None
    # Only plain numbers; keep rPicard words such as inf/nan/int as text (and JSON-safe).
    if re.fullmatch(r"[-+]?\d+", text):
        return int(text)
    if re.fullmatch(r"[-+]?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?", text):
        return float(text)
    return text


def _inp_lines(lines):
    """Join all-key continuations (and legacy orphan values after empty assignments).

    Strip each physical piece, then remove a final backslash and concatenate
    without a separator. Spaces before the backslash survive; indentation and
    whitespace after it do not. Semicolons and internal spaces are untouched.
    """
    lines = list(lines)
    i = 0
    while i < len(lines):
        text = lines[i].strip()
        i += 1
        head = text.split("#", 1)[0]
        empty = "=" in head and not head.split("=", 1)[1].strip()
        if text.startswith("#"):
            yield text
            continue
        while text.endswith("\\") or empty:
            continued = text.endswith("\\")
            if continued:
                text = text[:-1]
            empty = False
            if i == len(lines):
                break
            nxt = lines[i].strip()
            if not continued and (not nxt or nxt.startswith("#") or "=" in nxt):
                break
            text += nxt
            i += 1
        yield text


def read_key_values(path: str | Path) -> dict[str, Any]:
    """Read AVICA/rPicard ``key = value`` files (``#`` comments ignored)."""
    source = Path(path)
    if not source.is_file():
        return {}
    values: dict[str, Any] = {}
    for line in _inp_lines(source.read_text(encoding="utf-8", errors="replace").splitlines()):
        stripped = line.split("#", 1)[0].strip()
        if "=" not in stripped:
            continue
        key, value = (part.strip() for part in stripped.split("=", 1))
        if key:
            values[key] = _coerce(value)
    return values


# ---------------------------------------------------------------------------
# `avica pipe config --summary`

_BOX = "│┃|"


def parse_config_summary(text: str) -> list[dict[str, Any]]:
    """Parse the table printed by ``avica pipe config --summary``.

    Handles rich's box drawing (``│``/``┃``) and plain ``|`` tables, blank
    step cells (continuation of the previous step) and values wrapped across
    several lines. Returns rows ``{"step", "parameter", "source", "value"}``.
    """
    rows: list[dict[str, Any]] = []
    step = ""
    for raw in text.splitlines():
        line = raw.rstrip()
        if not line or line.lstrip()[:1] not in _BOX:
            continue
        cells = [cell.strip() for cell in re.split(r"[│┃|]", line)[1:-1]]
        if len(cells) != 4:
            continue
        s, param, source, value = cells
        if s.lower() == "step" and param.lower() == "parameter":
            continue  # header
        if not source and rows and not (s and param):
            # rich wraps long cells onto extra lines without a source cell.
            if param:
                rows[-1]["parameter"] = f"{rows[-1]['parameter']}{param}"
            if value:
                rows[-1]["value"] = f"{rows[-1]['value']}{value}"
            if s:
                rows[-1]["step"] = f"{rows[-1]['step']}{s}"
                step = rows[-1]["step"]
            continue
        if s:
            step = s
        rows.append({"step": step, "parameter": param, "source": source, "value": value})
    for row in rows:
        row["value"] = _coerce(str(row["value"]))
    return rows


def run_config_summary(root: str | Path, timeout: float = 60.0, command: list[str] | None = None) -> dict[str, Any]:
    """Run ``avica pipe config --summary`` in ``root`` and parse its table.

    Only invoked on explicit request (CLI ``alfrd avica summary`` or the
    loopback-only Studio endpoint). Never imports AVICA.
    """
    argv = [str(part) for part in (command or ["avica", "pipe", "config", "--summary"])]
    executable = shutil.which(argv[0])
    if executable is None:
        raise FileNotFoundError(f"`{argv[0]}` is not on PATH")
    env = {**os.environ, "COLUMNS": "400", "NO_COLOR": "1", "TERM": "dumb"}
    completed = subprocess.run(
        [executable, *argv[1:]],
        cwd=str(root), env=env, capture_output=True, text=True, timeout=timeout, check=False,
    )
    if completed.returncode != 0:
        raise RuntimeError((completed.stderr or completed.stdout).strip()[-2000:] or "avica pipe config failed")
    rows = parse_config_summary(completed.stdout)
    if not rows:
        raise RuntimeError("could not parse `avica pipe config --summary` output")
    return {"command": " ".join(argv), "rows": rows}


def write_summary_cache(root: str | Path, summary: Mapping[str, Any], filename: str | None = None) -> Path:
    target = Path(root) / (filename or SUMMARY_FILENAMES[0])
    target.write_text(json.dumps(summary, indent=1, default=str), encoding="utf-8")
    return target


def load_summary_cache(root: str | Path, filename: str | None = None) -> dict[str, Any] | None:
    base = Path(root)
    json_file = base / (filename or SUMMARY_FILENAMES[0])
    if json_file.is_file():
        try:
            data = json.loads(json_file.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("rows"), list):
                data.setdefault("file", json_file.name)
                return data
        except (OSError, json.JSONDecodeError):
            pass
    text_file = base / SUMMARY_FILENAMES[1]
    if text_file.is_file():
        rows = parse_config_summary(text_file.read_text(encoding="utf-8", errors="replace"))
        if rows:
            return {"command": "avica pipe config --summary", "rows": rows, "file": text_file.name}
    return None


@dataclass
class AvicaConfig:
    """Resolved AVICA configuration for one ALFRD project root."""

    values: dict[str, Any]
    sources: dict[str, str]
    summary: dict[str, Any] | None = None

    def get(self, key: str, default: Any = None) -> Any:
        return self.values.get(key, default)

    def step_params(self) -> dict[str, dict[str, Any]]:
        """Parameters grouped by step (``other`` holds core parameters)."""
        grouped: dict[str, dict[str, Any]] = {}
        if self.summary:
            for row in self.summary["rows"]:
                grouped.setdefault(row["step"] or "other", {})[row["parameter"]] = row["value"]
            return grouped
        for key, value in self.values.items():
            step, _, param = key.partition(".")
            if param and step in AVICA_STEPS:
                grouped.setdefault(step, {})[param] = value
        return grouped

    def to_dict(self) -> dict[str, Any]:
        return {"values": self.values, "sources": self.sources, "summary": self.summary}


def resolve_config(root: str | Path, run_summary: bool = False) -> AvicaConfig:
    """Layer defaults ← alfrd.yaml ``avica:`` ← avica.inp ← summary (cached or freshly run)."""
    base = Path(root)
    block = manifest_avica(base)
    values = dict(DEFAULT_CONFIG)
    sources = dict.fromkeys(DEFAULT_CONFIG, "default")
    if block.get("target_dir"):
        values["target_dir"] = block["target_dir"]
        sources["target_dir"] = "alfrd.yaml"
    config_name = str(block.get("config") or CONFIG_FILENAME)
    inp = read_key_values(base / config_name)
    values.update(inp)
    sources.update(dict.fromkeys(inp, config_name))
    cache_name = str(block.get("config_summary_cache") or SUMMARY_FILENAMES[0])
    command = block.get("config_summary") if isinstance(block.get("config_summary"), list) else None
    summary = None
    if run_summary:
        summary = run_config_summary(base, command=command)
        write_summary_cache(base, summary, cache_name)
    else:
        summary = load_summary_cache(base, cache_name)
    if summary:
        for row in summary["rows"]:
            if row["step"] in ("", "other") or str(row.get("source", "")).endswith("/core"):
                values[row["parameter"]] = row["value"]
                sources[row["parameter"]] = f"summary:{row['source']}"
    return AvicaConfig(values=values, sources=sources, summary=summary)


# ---------------------------------------------------------------------------
# Tree scanning


def _within(root: Path, candidate: Path) -> Path:
    resolved = candidate.resolve()
    resolved.relative_to(root.resolve())  # raises ValueError when outside
    return resolved


def resolve_dir(root: str | Path, value: Any) -> Path | None:
    if not value:
        return None
    path = Path(str(value)).expanduser()
    return path if path.is_absolute() else Path(root) / path


#: Layout patterns used when alfrd.yaml's ``avica:`` block does not define them.
#: Placeholders: {target_dir} (resolved config value), {project_code}, {n} (integer),
#: {band} (e.g. X, S2), {target}. Patterns may be a string or a list of alternatives.
DEFAULT_PATTERNS: dict[str, Any] = {
    "workdir": ["{target_dir}/{project_code}/wd", "{target_dir}/{project_code}/wd_{n}"],
    "band_dir": ["wd_{band}", "wd_{band}_{target}"],
    "meta_dir": "avica.meta",
    "input_templates": ["input_template", "input_template_{n}", "wd_{band}_{target}/input_template_{band}_{target}"],
    # Newest AVICA name first (``result__<TARGET>__<CODE>__<wd>.csv``); then the
    # earlier single-underscore name; "{target}_result.csv" is AVICA <= 0.3.
    "result_csv": [
        "{target_dir}/result__{target}__{project_code}__{workdirname}.csv",
        "{target_dir}/{project_code}/{workdirname}/result__{target}__{project_code}__{workdirname}.csv",
        "{target_dir}/result_{target}_{project_code}_{workdirname}.csv",
        "{target_dir}/{project_code}/{workdirname}/result_{target}_{project_code}_{workdirname}.csv",
        "{target_dir}/{target}_result.csv",
    ],
}

_PLACEHOLDER = re.compile(r"\{(\w+)\}")
_GROUPS = {
    # A target / project code never starts or ends with "_": the "_" / "__"
    # separators in result CSV names belong to the pattern, not to the name.
    "project_code": r"[^/_](?:[^/]*[^/_])?",
    "n": r"\d+",
    "band": r"[A-Z][A-Z0-9]*?",
    "target": r"[^/_](?:[^/]*?[^/_])?",
    # Base name of a work dir (wd, wd_1). layout_patterns() derives the real
    # alternatives from the ``workdir`` patterns; this is only the fallback.
    "workdirname": r"wd(?:_\d+)?",
}


def workdirname_regex(workdir_patterns: Iterable[str]) -> str:
    """Regex for ``{workdirname}``: the last segment of each ``workdir`` pattern."""
    alternatives = []
    for pattern in workdir_patterns:
        last = str(pattern).rstrip("/").split("/")[-1]
        parts, pos = [], 0
        for match in _PLACEHOLDER.finditer(last):
            parts.append(re.escape(last[pos:match.start()]))
            parts.append(r"\d+" if match.group(1) == "n" else r"[^/_]+")
            pos = match.end()
        parts.append(re.escape(last[pos:]))
        alternatives.append("".join(parts))
    alternatives = list(dict.fromkeys(a for a in alternatives if a))
    return "(?:" + "|".join(alternatives) + ")" if alternatives else _GROUPS["workdirname"]


def _as_list(value: Any) -> list[str]:
    if value is None:
        return []
    return [str(v) for v in value] if isinstance(value, (list, tuple)) else [str(value)]


def layout_patterns(root: str | Path) -> dict[str, list[str]]:
    """Patterns from alfrd.yaml (``avica:`` block and the ``result_csv`` artifact) or defaults."""
    block = manifest_avica(root)
    patterns = {key: _as_list(block.get(key, default)) for key, default in DEFAULT_PATTERNS.items()}
    import yaml

    from alfrd.manifest_default import manifest_data

    if "result_csv" not in block:
        try:
            data, _path, _default = manifest_data(root)
            for artifact in data.get("artifacts") or []:
                if isinstance(artifact, dict) and artifact.get("name") == "result_csv":
                    declared = result_csv_artifact_patterns(artifact)
                    if declared:
                        patterns["result_csv"] = declared
        except yaml.YAMLError:
            pass
    return patterns


def result_csv_artifact_patterns(artifact: Mapping[str, Any]) -> list[str]:
    """``result_csv`` artifact: ``path_pattern`` + ``fallback_patterns``, then the
    built-in names it doesn't list (so an older alfrd.yaml still finds
    ``result__{target}__{project_code}__{workdirname}.csv``). Discovery only."""
    declared = [str(p) for p in [artifact.get("path_pattern"), *_as_list(artifact.get("fallback_patterns"))] if p and "{target}" in str(p)]
    if not declared:
        return []
    return list(dict.fromkeys([*declared, *_as_list(DEFAULT_PATTERNS["result_csv"])]))


def pattern_regex(
    pattern: str,
    fixed: Mapping[str, str] | None = None,
    groups: Mapping[str, str] | None = None,
) -> re.Pattern[str]:
    """Compile a layout pattern; repeated placeholders must match the same text.

    ``groups`` overrides the regex used for a placeholder (e.g. ``workdirname``).
    """
    fixed = dict(fixed or {})
    group_res = {**_GROUPS, **dict(groups or {})}
    # A target_dir of "." (or "./", "") means the project root itself: drop the
    # "{target_dir}/" prefix so root-relative paths like "BV019/wd" still match.
    if "target_dir" in fixed and str(fixed["target_dir"]).strip("/") in ("", "."):
        pattern = pattern.replace("{target_dir}/", "")
        fixed.pop("target_dir")
    seen: set[str] = set()
    out = []
    pos = 0
    for match in _PLACEHOLDER.finditer(pattern):
        out.append(re.escape(pattern[pos:match.start()]))
        name = match.group(1)
        if name in fixed:
            out.append(re.escape(str(fixed[name]).rstrip("/")))
        elif name in seen:
            out.append(f"(?P={name})")
        else:
            seen.add(name)
            out.append(f"(?P<{name}>{group_res.get(name, r'[^/]+?')})")
        pos = match.end()
    out.append(re.escape(pattern[pos:]))
    return re.compile("^" + "".join(out) + "$")


def _match_any(regexes: list[re.Pattern[str]], text: str) -> re.Match[str] | None:
    for regex in regexes:
        match = regex.match(text)
        if match:
            return match
    return None


def _most_specific_match(regexes: list[re.Pattern[str]], text: str) -> re.Match[str] | None:
    """Match from the pattern with the most placeholders; ties keep pattern order.

    A loose pattern such as ``{project_code}/{workdirname}/result_{target}.csv``
    also matches ``result_T_CODE_wd.csv`` (with ``target = "T_CODE_wd"``); the
    pattern that repeats the code and work dir in the name must win. Repeated
    placeholders (back-references) count, so that pattern scores higher.
    """
    best: re.Match[str] | None = None
    best_score = -1
    for regex in regexes:
        match = regex.match(text)
        if match:
            score = regex.pattern.count("(?P")
            if score > best_score:
                best, best_score = match, score
    return best


@dataclass
class ProjectCode:
    """One AVICA work dir: ``<target_dir>/<CODE>/<workdir>`` (e.g. wd, wd_1)."""

    id: str
    code: str
    wd: Path
    bands: list[str] = field(default_factory=list)
    targets: list[str] = field(default_factory=list)
    meta_files: list[str] = field(default_factory=list)
    templates: list[str] = field(default_factory=list)
    #: Band folders (relative to ``wd``) found by the same walk: the Studio's markers.
    band_dirs: list[str] = field(default_factory=list)

    def to_dict(self, root: Path) -> dict[str, Any]:
        return {
            "id": self.id,
            "code": self.code,
            "wd": os.path.relpath(self.wd, root),
            "workdir": self.wd.name,
            "bands": self.bands,
            "targets": self.targets,
            "meta_files": self.meta_files,
            "templates": self.templates,
        }


def _meta_targets(names: Iterable[str]) -> set[str]:
    found = set()
    for name in names:
        match = _META_TARGET.match(name)
        if match:
            found.add(match.group("target"))
    return found


def _iter_dirs(base: Path, depth: int) -> Iterable[Path]:
    # os.scandir: the entry type comes with the listing, so files and plain
    # folders cost no extra stat (symbolic links are still followed).
    if depth <= 0:
        return
    try:
        entries = sorted(os.scandir(base), key=lambda e: e.name.lower())
    except (FileNotFoundError, NotADirectoryError):
        return
    for entry in entries:
        if entry.name.endswith(".ms") or entry.name.startswith("."):
            continue
        try:
            if not entry.is_dir():
                continue
        except OSError:
            continue
        child = Path(entry.path)
        yield child
        yield from _iter_dirs(child, depth - 1)


def scan_project_codes(root: str | Path, target_dir: Path, patterns: Mapping[str, list[str]] | None = None) -> list[ProjectCode]:
    """Find work dirs matching the ``workdir`` patterns without walking measurement sets."""
    base = Path(root).resolve()
    pats = patterns or {k: _as_list(v) for k, v in DEFAULT_PATTERNS.items()}
    rel_target = os.path.relpath(target_dir, base)
    workdir_res = [pattern_regex(p, {"target_dir": rel_target}) for p in pats["workdir"]]
    band_res = [pattern_regex(p) for p in pats["band_dir"]]
    tpl_res = [pattern_regex(p) for p in pats["input_templates"]]
    meta_dir = pats["meta_dir"][0]
    depth = max(p.count("/") for p in pats["workdir"]) - pats["workdir"][0].split("/").index("{target_dir}") if pats["workdir"] else 2
    found: list[tuple[str, Path]] = []
    for candidate in _iter_dirs(target_dir, max(1, depth)):
        match = _match_any(workdir_res, os.path.relpath(candidate, base))
        if match:
            found.append((match.groupdict().get("project_code") or candidate.parent.name, candidate))
    per_code: dict[str, int] = {}
    for code, _ in found:
        per_code[code] = per_code.get(code, 0) + 1
    codes: list[ProjectCode] = []
    for code, wd in found:
        item = ProjectCode(id=code if per_code[code] == 1 else f"{code}/{wd.name}", code=code, wd=wd)
        targets: set[str] = set()
        bands: set[str] = set()
        for child in _iter_dirs(wd, 2):
            rel = os.path.relpath(child, wd)
            match = _match_any(band_res, rel.replace(os.sep, "/"))
            if match:
                item.band_dirs.append(rel.replace(os.sep, "/"))
                if match.groupdict().get("band"):
                    bands.add(match.group("band"))
                if match.groupdict().get("target"):
                    targets.add(match.group("target"))
            if _match_any(tpl_res, rel):
                item.templates.extend(sorted(f"{rel}/{p.name}" for p in child.glob("*.inp")))
        meta = wd / meta_dir
        if meta.is_dir():
            item.meta_files = sorted(p.name for p in meta.iterdir() if p.is_file())
            targets |= _meta_targets(item.meta_files)
        item.bands = sorted(bands)
        item.targets = sorted(targets)
        codes.append(item)
    return codes


#: Result CSVs live at most this many path parts below the target dir
#: (``<CODE>/<wd>/<file>.csv``); deeper files are never matched.
RESULT_CSV_DEPTH = 3


def _segment_res(pattern: str, groups: Mapping[str, str]) -> list[re.Pattern[str] | None]:
    """Per-folder regexes of a ``result_csv`` pattern below ``{target_dir}/``.

    ``None`` marks a literal segment. Back-references are relaxed to the
    group's own regex, so a folder that can belong to a match is never pruned;
    the whole-path regex still decides.
    """
    group_res = {**_GROUPS, **dict(groups)}
    out: list[re.Pattern[str] | None] = []
    for seg in pattern.split("/"):
        if not _PLACEHOLDER.search(seg):
            out.append(None)
            continue
        parts, pos = [], 0
        for match in _PLACEHOLDER.finditer(seg):
            parts.append(re.escape(seg[pos:match.start()]))
            parts.append(f"(?:{group_res.get(match.group(1), r'[^/]+?')})")
            pos = match.end()
        parts.append(re.escape(seg[pos:]))
        out.append(re.compile("^" + "".join(parts) + "$"))
    return out


def _result_csv_candidates(target_dir: Path, patterns: list[str], groups: Mapping[str, str]) -> list[Path]:
    """``*.csv`` files at most :data:`RESULT_CSV_DEPTH` parts below ``target_dir``.

    Only folders some pattern can pass through are listed: a placeholder
    segment never enters a measurement set or a hidden folder (like
    :func:`scan_project_codes`), a literal one enters exactly that name. A
    pattern not rooted at ``{target_dir}/`` disables pruning (bounded walk).
    Symbolic links to folders are not followed (as ``Path.rglob``).
    """
    segs: list[list[re.Pattern[str] | None] | list[str]] = []
    unpruned = False
    for pattern in patterns:
        if not pattern.startswith("{target_dir}/"):
            unpruned = True
            break
        rest = pattern[len("{target_dir}/"):]
        segs.append(list(zip(rest.split("/"), _segment_res(rest, groups))))

    def wanted(names: list[str]) -> bool:
        if unpruned:
            return True
        depth = len(names)
        for pattern_segs in segs:
            if len(pattern_segs) <= depth:
                continue
            for name, (text, regex) in zip(names, pattern_segs):
                if regex is None:
                    if name != text:
                        break
                elif name.endswith(".ms") or name.startswith(".") or not regex.match(name):
                    break
            else:
                return True
        return False

    found: list[Path] = []
    stack: list[tuple[Path, list[str]]] = [(target_dir, [])]
    while stack:
        folder, names = stack.pop()
        try:
            entries = list(os.scandir(folder))
        except OSError:
            continue
        for entry in entries:
            try:
                is_dir = entry.is_dir(follow_symlinks=False)
            except OSError:
                continue
            if is_dir:
                child = [*names, entry.name]
                if len(child) < RESULT_CSV_DEPTH and wanted(child):
                    stack.append((Path(entry.path), child))
            elif entry.name.endswith(".csv"):
                try:
                    if entry.is_file():
                        found.append(Path(entry.path))
                except OSError:
                    continue
    return sorted(found)


def result_csvs(
    root: str | Path,
    target_dir: Path,
    patterns: Mapping[str, list[str]] | None = None,
    known_codes: Iterable[str] = (),
) -> list[dict[str, str]]:
    """Result CSVs matching the ``result_csv`` patterns.

    Each item: ``file``, ``target`` and, when the name carries them (AVICA's
    ``result__{target}__{project_code}__{workdirname}.csv``), ``project_code`` and
    ``workdir``. Names are parsed with the patterns, never split on ``_``; a
    target containing ``_`` is resolved with the known project codes.
    """
    base = Path(root).resolve()
    pats = patterns or {k: _as_list(v) for k, v in DEFAULT_PATTERNS.items()}
    rel_target = os.path.relpath(target_dir, base)
    groups = {"workdirname": workdirname_regex(pats.get("workdir") or [])}
    regexes = [pattern_regex(p, {"target_dir": rel_target}, groups) for p in pats["result_csv"]]
    codes = sorted(set(known_codes), key=len, reverse=True)
    if not target_dir.is_dir():
        return []
    out = []
    for path in _result_csv_candidates(target_dir, pats["result_csv"], groups):
        rel =os.path.relpath(path, base).replace(os.sep, "/")
        match = _most_specific_match(regexes, rel)
        if not match:
            continue
        found = {k: v for k, v in match.groupdict().items() if v}
        if codes and found.get("project_code") and found["project_code"] not in codes:
            for code in codes:
                if f"_{code}_" not in path.name:
                    continue
                fixed = {"target_dir": rel_target, "project_code": code}
                better = _match_any([pattern_regex(p, fixed, groups) for p in pats["result_csv"]], rel)
                if better:
                    found = {**{k: v for k, v in better.groupdict().items() if v}, "project_code": code}
                    break
        item = {"file": rel, "target": found.get("target") or ""}
        if found.get("project_code"):
            item["project_code"] = found["project_code"]
        if found.get("workdirname"):
            item["workdir"] = found["workdirname"]
        out.append(item)
    return out


def result_csv_matches(root: str | Path, target: str, project_code: str = "", workdir: str = "") -> list[dict[str, Any]]:
    """Result CSVs for one target (optionally one code / work dir), newest first.

    Items as :func:`result_csvs` plus ``path``. A file whose name carries no code /
    work dir (AVICA <= 0.3) matches any code / work dir.
    """
    base = Path(root).resolve()
    cfg = resolve_config(base)
    target_dir = resolve_dir(base, cfg.get("target_dir")) or base / "reductions"
    patterns = layout_patterns(base)
    known = [c.code for c in scan_project_codes(base, target_dir, patterns)]
    items = [
        {**item, "path": base / item["file"]}
        for item in result_csvs(base, target_dir, patterns, known)
        if item["target"] == target
        and (not project_code or item.get("project_code") in (None, project_code))
        and (not workdir or item.get("workdir") in (None, workdir))
    ]
    return sorted(items, key=lambda i: i["path"].stat().st_mtime, reverse=True)


def result_csv_path(root: str | Path, target: str, project_code: str = "", workdir: str = "") -> list[Path]:
    """Existing result CSVs for one target (optionally one code / work dir), newest first."""
    return [item["path"] for item in result_csv_matches(root, target, project_code, workdir)]


def logs_listing(root: Path, dirname: str = LOGS_DIRNAME) -> list[dict[str, Any]]:
    logs = root / dirname
    if not logs.is_dir():
        return []
    items = []
    for path in sorted(logs.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        if path.is_file():
            kind = "crash" if path.name.startswith("avica_crash_") else "log"
            step = path.stem.removeprefix("avica_crash_") if kind == "crash" else None
            items.append({"name": path.name, "size": path.stat().st_size, "mtime": path.stat().st_mtime, "kind": kind, "step": step})
    return items


def scan_layout(root: str | Path, config: AvicaConfig | None = None) -> dict[str, Any]:
    """Describe everything the Studio can show for one ALFRD project root."""
    base = Path(root).resolve()
    cfg = config or resolve_config(base)
    target_dir = resolve_dir(base, cfg.get("target_dir")) or base / "reductions"
    update_dir = resolve_dir(base, cfg.get("picard_input_template_update"))
    patterns = layout_patterns(base)
    codes = scan_project_codes(base, target_dir, patterns)
    detected_update = None
    if not update_dir:
        candidates = [p for p in base.iterdir() if p.is_dir() and re.search(r"input_temp.*update", p.name)]
        detected_update = os.path.relpath(candidates[0], base) if candidates else None
    return {
        "root": str(base),
        "config": cfg.to_dict(),
        "target_dir": os.path.relpath(target_dir, base) if target_dir.exists() else str(cfg.get("target_dir")),
        "target_dir_exists": target_dir.is_dir(),
        "result_csvs": result_csvs(base, target_dir, patterns, [c.code for c in codes]),
        "patterns": patterns,
        "project_codes": [code.to_dict(base) for code in codes],
        "logs_dir": str(manifest_avica(base).get("logs") or LOGS_DIRNAME),
        "logs": logs_listing(base, str(manifest_avica(base).get("logs") or LOGS_DIRNAME)),
        "picard_input_template_update": os.path.relpath(update_dir, base) if update_dir and update_dir.is_dir() else None,
        "picard_input_template_update_detected": detected_update,
    }


def _read_meta_file(path: Path) -> dict[str, Any]:
    size = path.stat().st_size
    entry: dict[str, Any] = {"name": path.name, "size": size}
    match = _META_TARGET.match(path.name)
    if match:
        entry.update(kind=match.group("kind"), band=match.group("band"), target=match.group("target"))
    else:
        entry["kind"] = path.stem
    if size > _MAX_TEXT:
        entry["error"] = "file too large to preview"
        return entry
    text = path.read_text(encoding="utf-8", errors="replace")
    if path.suffix in {".avica", ".json"}:
        try:
            entry["data"] = json.loads(text)
            entry["format"] = "json"
            return entry
        except json.JSONDecodeError as error:
            entry["error"] = f"invalid JSON: {error}"
    entry["format"] = "text"
    entry["text"] = text
    return entry


def read_workdir(root: str | Path, code: str, target: str | None = None, config: AvicaConfig | None = None) -> dict[str, Any]:
    """Read ``avica.meta`` and rPicard templates for one work dir (id ``CODE`` or ``CODE/wd_1``)."""
    base = Path(root).resolve()
    cfg = config or resolve_config(base)
    target_dir = resolve_dir(base, cfg.get("target_dir")) or base / "reductions"
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]*(/[A-Za-z0-9][A-Za-z0-9._+-]*)?", code or ""):
        raise ValueError("invalid project code")
    patterns = layout_patterns(base)
    entry = next((c for c in scan_project_codes(base, target_dir, patterns) if c.id == code or (c.code == code and "/" not in code)), None)
    if entry is None:
        raise FileNotFoundError(f"no work dir for {code} under {target_dir}")
    wd = _within(base, entry.wd)
    meta_dir_name = patterns["meta_dir"][0]

    meta: list[dict[str, Any]] = []
    meta_dir = wd / meta_dir_name
    if meta_dir.is_dir():
        for path in sorted(meta_dir.iterdir(), key=lambda p: p.name):
            if not path.is_file():
                continue
            item = _read_meta_file(path)
            # Keep shared files and files for this target only.
            if target and item.get("target") and item["target"] != target:
                continue
            meta.append(item)

    update_dir = resolve_dir(base, cfg.get("picard_input_template_update"))
    updates = {}
    if update_dir and update_dir.is_dir():
        for name in PICARD_INP_FILES:
            values = read_key_values(update_dir / name)
            if (update_dir / name).is_file():
                updates[name] = values

    tpl_res = [pattern_regex(p, {"target": target} if target else None) for p in patterns["input_templates"]]
    templates = []
    for folder in _iter_dirs(wd, 2):
        if not _match_any(tpl_res, os.path.relpath(folder, wd)):
            continue
        for name in PICARD_INP_FILES:
            path = folder / name
            if path.is_file():
                templates.append({
                    "folder": os.path.relpath(folder, base),
                    "file": name,
                    "values": read_key_values(path),
                    "updated": dict(updates.get(name, {})),
                })
    return {
        "code": entry.code,
        "id": entry.id,
        "target": target,
        "wd": os.path.relpath(wd, base),
        "bands": entry.bands,
        "meta": meta,
        "templates": templates,
        "template_update": {"folder": os.path.relpath(update_dir, base) if update_dir and update_dir.is_dir() else None, "files": updates},
    }


def read_log(root: str | Path, name: str, tail: int = 400_000) -> str:
    base = Path(root).resolve()
    if "/" in name or "\\" in name or name.startswith("."):
        raise ValueError("invalid log name")
    path = _within(base, base / str(manifest_avica(base).get("logs") or LOGS_DIRNAME) / name)
    if not path.is_file():
        raise FileNotFoundError(name)
    with path.open("rb") as stream:
        size = path.stat().st_size
        if size > tail:
            stream.seek(size - tail)
        return stream.read().decode("utf-8", errors="replace")


def collect_studio_files(root: str | Path, log_tail: int = 64 * 1024, read: bool = True,
                         only: Iterable[str] | None = None) -> dict[str, Any]:
    """Collect the files the Studio reads for one ALFRD project root.

    Same selection as the browser's targeted folder scan: alfrd.yaml, the AVICA
    config and summary cache, root dataset tables, ``result_csv`` files, every
    work dir's ``avica.meta/`` and input templates (band dirs as markers),
    ``picard_input_template_update`` and ``avica.logs/`` (crash snapshots in
    full, the last ``log_tail`` bytes of each log). Import the JSON in the
    Studio when the reduction tree lives on another machine.

    ``read=False`` lists the same files with sizes and mtimes only (the live
    watcher's cheap pass); ``only`` limits the output, and the reads, to those
    relative paths (the Studio's incremental refresh).
    """
    import datetime as _dt
    import time as _time

    wanted = set(only) if only is not None else None

    started = _time.time()
    base = Path(root).resolve()
    from alfrd.manifest_default import default_manifest_path, default_manifest_text

    from alfrd.manifest_paths import project_manifest

    manifest = project_manifest(base)
    default_path = default_manifest_path() if manifest is None else None
    if manifest is None and default_path is None:
        raise FileNotFoundError(f"no alfrd.yaml in {base} and no default alfrd.yaml")
    block = manifest_avica(base)
    files: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(path: Path, limit: int | None = _MAX_TEXT, tail: bool = False, hint: str | None = None) -> None:
        rel = os.path.relpath(path, base).replace(os.sep, "/")
        if rel in seen or not path.is_file():
            return
        seen.add(rel)
        stat = path.stat()
        size = stat.st_size
        item: dict[str, Any] = {"rel": rel, "size": size, "mtime": stat.st_mtime}
        if hint:
            item["hint"] = hint
        if not read or (wanted is not None and rel not in wanted):
            if tail or limit is None or size <= limit:
                item["content"] = True
            files.append(item)
            return
        if tail:
            with path.open("rb") as stream:
                if size > limit:
                    stream.seek(size - limit)
                item["text"] = stream.read().decode("utf-8", errors="replace")
        elif limit is None or size <= limit:
            item["text"] = path.read_text(encoding="utf-8", errors="replace")
        files.append(item)

    if manifest is not None:
        add(manifest)
    else:
        # No local alfrd.yaml: the Studio gets the default one as "alfrd.yaml".
        rel = "alfrd.yaml"
        seen.add(rel)
        stat = default_path.stat()
        item = {"rel": rel, "size": stat.st_size, "mtime": stat.st_mtime, "default": True, "source": str(default_path)}
        if not read or (wanted is not None and rel not in wanted):
            item["content"] = True
        else:
            item["text"] = default_manifest_text(base)
        files.append(item)
    add(base / str(block.get("config") or CONFIG_FILENAME))
    for name in [block.get("config_summary_cache"), *SUMMARY_FILENAMES]:
        if name:
            add(base / str(name), hint="summary")
    targets_rel = _targets_csv_rel(base)
    if targets_rel:
        add(base / targets_rel, hint="targets")  # read last by the Studio: its FITS names / codes win
    add(base / "alfrd.notes.jsonl", limit=4 * 1024 * 1024, hint="notes")  # annotations (alfrd.notes): travel with the data
    for path in sorted(base.glob("*.csv")) + sorted(base.glob("*.tsv")):
        add(path)

    cfg = resolve_config(base)
    target_dir = resolve_dir(base, cfg.get("target_dir")) or base / "reductions"
    patterns = layout_patterns(base)
    # One walk of the work dirs per request: result CSVs, meta files, templates,
    # band markers and studio_context() below all reuse it.
    codes = scan_project_codes(base, target_dir, patterns)
    for item in result_csvs(base, target_dir, patterns, [c.code for c in codes]):
        add(base / item["file"])
    meta_dir = patterns["meta_dir"][0]
    for code in codes:
        for name in code.meta_files:
            add(code.wd / meta_dir / name, limit=_MAX_TEXT)
        for rel in code.templates:
            add(code.wd / rel, limit=512 * 1024)
        for rel in code.band_dirs:
            marker = os.path.relpath(code.wd / rel, base).replace(os.sep, "/") + "/.dir"
            files.append({"rel": marker, "size": 0, "marker": True})

    update_dir = resolve_dir(base, cfg.get("picard_input_template_update"))
    update_dirs = [update_dir] if update_dir else [p for p in base.iterdir() if p.is_dir() and re.search(r"input_temp.*update", p.name)]
    for folder in update_dirs:
        if folder and folder.is_dir():
            for path in sorted(folder.glob("*.inp")):
                add(path, limit=512 * 1024)

    logs = base / str(block.get("logs") or LOGS_DIRNAME)
    if logs.is_dir():
        for path in sorted(logs.iterdir()):
            if re.match(r"avica_crash_.*\.json$", path.name):
                add(path)
            elif path.suffix == ".log" and log_tail > 0:
                add(path, limit=log_tail, tail=True)

    # Step logs and log artifacts declared in alfrd.yaml. The server lists them
    # (log_tail=0) and serves them on open; a --bundle has no server behind it,
    # so it carries the last ``log_tail`` bytes of each, like avica.logs/*.log.
    from alfrd.studio_defs import (
        ScanCache,
        collect_log_files,
        collect_ms_paths,
        studio_context,
    )

    studio = studio_context(base, layout={"target_dir": target_dir, "patterns": patterns, "codes": codes})
    fs = ScanCache()  # this request only: log and ms_path patterns list each folder once
    by_rel = {f["rel"]: f for f in files}
    for item in collect_log_files(base, studio, fs):
        info = {k: item[k] for k in ("groups", "steps", "band", "target", "workdir") if item.get(k)}
        if item["rel"] in by_rel:
            entry = by_rel[item["rel"]]
            entry["log"] = info
            entry["mtime"] = item["mtime"]
        else:
            entry = {"rel": item["rel"], "size": item["size"], "mtime": item["mtime"], "log": info}
            files.append(entry)
            by_rel[item["rel"]] = entry
        if read and log_tail > 0 and "text" not in entry and (wanted is None or entry["rel"] in wanted):
            path = base / entry["rel"]
            try:
                with path.open("rb") as stream:
                    size = path.stat().st_size
                    if size > log_tail:
                        stream.seek(size - log_tail)
                    entry["text"] = stream.read().decode("utf-8", errors="replace")
            except OSError:
                pass
    if wanted is not None:
        files = [f for f in files if f["rel"] in wanted]
    return {
        "alfrd_avica_scan": 1,
        "root": str(base),
        "root_name": base.name,
        "generated": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds"),
        "generated_ts": started,
        "target_dir": os.path.relpath(target_dir, base),
        "files": files,
        "default_manifest": manifest is None,
        "ms_paths": collect_ms_paths(base, studio, fs),
    }


__all__ = [
    "AVICA_STEPS",
    "AvicaConfig",
    "collect_studio_files",
    "DEFAULT_CONFIG",
    "DEFAULT_PATTERNS",
    "layout_patterns",
    "load_summary_cache",
    "manifest_avica",
    "pattern_regex",
    "parse_config_summary",
    "read_key_values",
    "read_log",
    "read_workdir",
    "resolve_config",
    "run_config_summary",
    "scan_layout",
    "scan_project_codes",
    "write_summary_cache",
]
