import os
from concurrent.futures import ThreadPoolExecutor
import pytest
from alfrd import input_files as api


@pytest.fixture
def root(tmp_path):
    (tmp_path / "alfrd.yaml").write_text("template: avica\n")
    return tmp_path


def payload(root, **extra):
    f = api.representation(root)
    return dict(file=f["file"], exists=f["exists"], base_hash=f["base_hash"],
                format="key_value", changes=[dict(key="new.key", value="001")], **extra)


def test_roundtrip_and_second_save(root):
    path = root / "avica.inp"
    original = b"# comment\r\n  x  =  1  # keep\r\nz = a=b"
    path.write_bytes(original)
    data = payload(root)
    data["changes"].insert(0, dict(key="x", value="False"))
    result = api.save(root, data)
    assert path.read_bytes() == b"# comment\r\n  x  =  False  # keep\r\nz = a=b\r\nnew.key = 001\r\n"
    assert (root / "avica.inp.bak").read_bytes() == original
    with pytest.raises(api.InputError) as err:
        api.save(root, data)
    assert err.value.status == 409
    again = payload(root)
    again["changes"] = [dict(key="new.key", value="é")]
    api.save(root, again)
    assert "new.key = é" in path.read_text()
    before = path.stat().st_mtime_ns
    api.save(root, payload(root, unused=True) | {"changes": []})
    assert path.stat().st_mtime_ns == before


@pytest.mark.parametrize("key,value", [("é", "x"), ("a-b", "x"), ("a", "#"), ("a", "\n"), ("a", "\0")])
def test_validation_retry(root, key, value):
    data = payload(root)
    with pytest.raises(api.InputError):
        api.save(root, data | {"changes": [dict(key=key, value=value)]})
    api.save(root, data)


@pytest.mark.parametrize("path", ["../x", "/tmp/x", "a/../avica.inp", "a\\b", "avica.meta"])
def test_path_refusal(root, path):
    with pytest.raises(api.InputError):
        api.representation(root, path)


@pytest.mark.parametrize("backup", [False, True])
def test_symlink_refusal(root, backup):
    (root / ("avica.inp.bak" if backup else "avica.inp")).symlink_to(root / "elsewhere")
    with pytest.raises(api.InputError):
        api.representation(root)


def test_duplicates_text_limits(root):
    p = root / "avica.inp"
    p.write_text("x = 1\nx = 2\n")
    assert api.representation(root)["entries"][0]["duplicate"]
    with pytest.raises(api.InputError):
        api.save(root, payload(root) | {"changes": [dict(key="x", value="3")]})
    data = payload(root); del data["changes"]
    api.save(root, data | {"format": "text", "content": "free text\n# allowed"})
    assert api.representation(root)["format"] == "text"
    p.write_bytes(b"\xff")
    with pytest.raises(api.InputError) as err:
        api.representation(root)
    assert err.value.status == 415
    p.write_bytes(b"x" * (api.LIMIT + 1))
    with pytest.raises(api.InputError) as err:
        api.representation(root)
    assert err.value.status == 413


def test_atomic_failure_and_creation_race(root, monkeypatch):
    data = payload(root)
    def fail(*args):
        raise OSError("replace failed")
    with monkeypatch.context() as m:
        m.setattr(os, "replace", fail)
        with pytest.raises(OSError):
            api.save(root, data)
    assert not (root / "avica.inp").exists()
    assert not list(root.glob(".input-*"))
    (root / "avica.inp").write_text("")
    with pytest.raises(api.InputError) as err:
        api.save(root, data)
    assert err.value.status == 409


def test_cooperating_saves(root):
    data = payload(root)
    def run(_):
        try:
            api.save(root, data)
            return 200
        except api.InputError as e:
            return e.status
    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(run, range(2))) == [200, 409]


def test_bad_quickstart_is_per_form(root):
    from alfrd.quickstart import forms
    (root / "avica.inp").symlink_to(root / "missing")
    result = forms(root)
    assert next(f for f in result if f["id"] == "setup")["error"]


@pytest.mark.parametrize("name", ["array.inp", "observation.inp", "array_finetune.inp", "flagging.inp", "constants.inp"])
def test_nested_membership(root, name):
    folder = root / "reductions/BV019/wd/input_template"
    folder.mkdir(parents=True)
    path = folder / name
    path.write_text("# preserved\nx = 001\n")
    rel = str(path.relative_to(root))
    f = api.representation(root, rel)
    api.save(root, dict(file=rel, base_hash=f["base_hash"], exists=True,
                        format="key_value", changes=[dict(key="new", value="'é'")]))
    assert path.read_text() == "# preserved\nx = 001\nnew = 'é'\n"
    folder.rename(folder.with_name("real"))
    folder.symlink_to(folder.with_name("real"), target_is_directory=True)
    with pytest.raises(api.InputError) as err:
        api.representation(root, rel)
    assert err.value.status == 403


def test_api_security_and_conflict(tmp_path):
    from alfrd.gui import create_app
    from alfrd.gui.services import RuntimeCatalogReader
    from alfrd.runtime import RuntimeStore, RuntimeService
    from alfrd.project_creation import create_project
    store = RuntimeStore(tmp_path / "runtime.sqlite")
    store.initialize()
    service = RuntimeService(store)
    root = tmp_path / "project"
    create_project(service, root, template="avica")
    app = create_app({"TESTING": True, "SECRET_KEY": "k", "RUNTIME_SERVICE": service,
                      "CATALOG_READER": RuntimeCatalogReader(service),
                      "SQLALCHEMY_DATABASE_URI": f"sqlite:///{tmp_path / 'c.sqlite'}"})
    client = app.test_client()
    headers = {"X-CSRF-Token": client.get("/api/studio/session").get_json()["csrf_token"]}
    url = f"/api/studio/projects/{service.list_projects()[0].identifier}/input-file"
    assert client.get(url).status_code == 200
    data = payload(root)
    assert client.post(url, json=data).status_code == 403
    assert client.post(url, json=data, headers=headers).status_code == 200
    assert client.post(url, json=data, headers=headers).status_code == 409
    assert client.get(url + "?path=../x").status_code == 403
