"""Physical AVICA input editing with exact-byte optimistic concurrency."""
import hashlib
import os
from pathlib import Path
import re
import tempfile

from alfrd.quickstart import _locked

LIMIT = 1024 * 1024
KEY = re.compile(r"[A-Za-z_][A-Za-z0-9_.]*")
LINE = re.compile(r"^([ \t]*)([A-Za-z_][A-Za-z0-9_.]*)([ \t]*=[ \t]*)(.*?)([ \t]*(?:#.*)?)$")


class InputError(ValueError):
    def __init__(self, message, status=400, **extra):
        super().__init__(message)
        self.status, self.extra = status, extra


def eligible(root):
    from alfrd.avica_layout import resolve_config, resolve_dir, scan_project_codes, layout_patterns, read_workdir
    config = resolve_config(root)
    target = resolve_dir(root, config.get("target_dir")) or root / "reductions"
    paths = set()
    for code in scan_project_codes(root, target, layout_patterns(root)):
        wd = read_workdir(root, code.id)
        paths.update(f"{f['folder']}/{f['file']}" for f in wd["templates"])
    from alfrd.avica_layout import PICARD_INP_FILES
    update = resolve_dir(root, config.get("picard_input_template_update"))
    if update and update.is_relative_to(root):
        paths.update(str((update / name).relative_to(root)) for name in PICARD_INP_FILES if (update / name).is_file())
    return paths


def target(root, file=None):
    from alfrd.avica_layout import manifest_avica
    from alfrd.studio_defs import studio_manifest, template_name
    if template_name(studio_manifest(root)) != "avica":
        raise InputError("Input editing requires an AVICA project", 403)
    config = manifest_avica(root).get("config") or "avica.inp"
    if not isinstance(config, str) or "/" in config or "\\" in config or config.startswith("."):
        raise InputError("Unsafe configuration name", 403)
    file = config if file is None else file
    if not isinstance(file, str) or not file or "\\" in file or Path(file).is_absolute() or any(p in (".", "..", "") for p in file.split("/")):
        raise InputError("Unsafe input path", 403)
    path = root / file
    for part in [path, *path.parents]:
        if part == root:
            break
        if part.is_symlink():
            raise InputError("Symlinks are not editable", 403)
    if not path.resolve().is_relative_to(root) or path.with_name(path.name + ".bak").is_symlink():
        raise InputError("Unsafe input path or backup", 403)
    if file != config and file not in eligible(root):
        raise InputError("Not a discovered input file", 404)
    return path


def representation(root, file=None):
    root = Path(root).resolve()
    path = target(root, file)
    if path.exists() and path.stat().st_size > LIMIT:
        raise InputError("Input exceeds 1 MiB", 413)
    raw = path.read_bytes() if path.exists() else b""
    try:
        content = raw.decode("utf-8")
    except UnicodeError:
        raise InputError("Input must be UTF-8", 415) from None
    if "\0" in content:
        raise InputError("Binary input is read-only", 415)
    entries, mode = {}, "key_value"
    for n, line in enumerate(content.splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        match = LINE.fullmatch(line)
        if not match:
            mode = "text"
            continue
        key, value = match[2], match[4]
        entry = entries.setdefault(key, dict(key=key, value=value, lines=[], duplicate=False))
        entry["value"] = value
        entry["lines"].append(n)
        entry["duplicate"] = len(entry["lines"]) > 1
    return dict(file=str(path.relative_to(root)), format=mode, exists=path.exists(), content=content,
                base_hash=hashlib.sha256(raw).hexdigest(), entries=list(entries.values()), writable=True,
                read_only_reason=None)


@_locked
def save(root, payload):
    from alfrd import history
    root = Path(root).resolve()
    if not isinstance(payload, dict):
        raise InputError("Payload must be an object")
    if not isinstance(payload.get("base_hash"), str) or not re.fullmatch(r"[0-9a-f]{64}", payload["base_hash"]):
        raise InputError("base_hash must be a SHA256 hash")
    if not isinstance(payload.get("exists"), bool):
        raise InputError("exists must be a boolean")
    before = representation(root, payload.get("file"))
    if payload.get("base_hash") != before["base_hash"] or payload.get("exists") is not before["exists"]:
        raise InputError("File changed on disk; reload before saving", 409,
                         current_hash=before["base_hash"], current_exists=before["exists"])
    mode = payload.get("format")
    content = before["content"]
    written = []
    if mode == "text":
        if "changes" in payload:
            raise InputError("Use only one mutation representation")
        content = payload.get("content")
        if not isinstance(content, str) or "\0" in content:
            raise InputError("Text must be a string without NUL")
    elif mode == "key_value" and before["format"] == mode:
        changes = payload.get("changes")
        if not isinstance(changes, list) or "content" in payload:
            raise InputError("Changes must be a list")
        edits = {}
        duplicates = {e["key"] for e in before["entries"] if e["duplicate"]}
        for item in changes:
            if not isinstance(item, dict):
                raise InputError("Invalid change")
            key, value = item.get("key"), item.get("value")
            if not isinstance(key, str) or not KEY.fullmatch(key) or key in edits or key in duplicates:
                raise InputError("Invalid or duplicate key")
            if not isinstance(value, str) or any(c in value for c in "\r\n\0#"):
                raise InputError("Values must be strings without CR, LF, NUL or #")
            edits[key] = value
        lines = []
        for line in content.splitlines(keepends=True):
            bare = line.rstrip("\r\n")
            m = LINE.fullmatch(bare)
            if m and m[2] in edits:
                value = edits.pop(m[2])
                line = m[1] + m[2] + m[3] + value + m[5] + line[len(bare):]
            lines.append(line)
        content = "".join(lines)
        newline = "\r\n" if "\r\n" in content else "\n"
        for key, value in edits.items():
            if content and not content.endswith(("\n", "\r")):
                content += newline
            content += f"{key} = {value}" + newline
        written = [item["key"] for item in changes]
    else:
        raise InputError("Invalid editor format")
    try:
        raw = content.encode("utf-8")
    except UnicodeError:
        raise InputError("Invalid UTF-8 text") from None
    if len(raw) > LIMIT:
        raise InputError("Input exceeds 1 MiB", 413)
    backup = None
    version = None
    tracked = history.is_tracked(root, before["file"])
    if content != before["content"]:
        path = target(root, before["file"])
        fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=".input-")
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(raw)
                stream.flush()
                os.fsync(stream.fileno())
            if path.exists():
                os.chmod(temporary, path.stat().st_mode & 0o777)
                path.with_name(path.name + ".bak").write_bytes(path.read_bytes())
                backup = before["file"] + ".bak"
            target(root, before["file"])
            if tracked:
                history.ensure_baseline(root, before["file"])
            os.replace(temporary, path)
            if tracked:
                version = history.record(root, before["file"], source="studio", message="Edit input file")
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
    return dict(representation(root, before["file"]), written=written, backup=backup,
                history_tracked=tracked, version=version)
