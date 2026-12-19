"""Edge cases for the AVICA input editor (verification pass): API level and service level."""
import hashlib

import pytest

from alfrd import input_files as api


@pytest.fixture
def root(tmp_path):
    (tmp_path / "alfrd.yaml").write_text("template: avica\n")
    return tmp_path


def body(root, **over):
    f = api.representation(root)
    data = dict(file=f["file"], exists=f["exists"], base_hash=f["base_hash"], format="key_value",
                changes=[dict(key="k", value="v")])
    data.update(over)
    return data


# ---- service level --------------------------------------------------------------------------

def test_existing_key_is_updated_in_place_not_appended(root):
    p = root / "avica.inp"
    p.write_text("a = 1\nb = 2\n")
    api.save(root, body(root, changes=[dict(key="a", value="9")]))
    assert p.read_text() == "a = 9\nb = 2\n"


def test_same_key_twice_in_one_save_rejected(root):
    p = root / "avica.inp"
    p.write_text("a = 1\n")
    with pytest.raises(api.InputError):
        api.save(root, body(root, changes=[dict(key="a", value="2"), dict(key="a", value="3")]))
    assert p.read_text() == "a = 1\n"


@pytest.mark.parametrize("key", ["", "1a", "a b", "a=b", "a\nb", "a\rb", " a", "a#", "a.é", None, 5])
def test_invalid_key_names_rejected_without_write(root, key):
    p = root / "avica.inp"
    p.write_text("a = 1\n")
    with pytest.raises(api.InputError) as err:
        api.save(root, body(root, changes=[dict(key=key, value="v")]))
    assert err.value.status == 400
    assert p.read_text() == "a = 1\n" and not (root / "avica.inp.bak").exists()


@pytest.mark.parametrize("value", ["a\nb = 2", "a\r\nb", "x\ry", 5, None])
def test_value_with_newline_or_non_string_rejected(root, value):
    p = root / "avica.inp"
    p.write_text("a = 1\n")
    with pytest.raises(api.InputError):
        api.save(root, body(root, changes=[dict(key="a", value=value)]))
    assert p.read_text() == "a = 1\n"


def test_stale_hash_conflict_reports_current_state(root):
    p = root / "avica.inp"
    p.write_text("a = 1\n")
    data = body(root)
    p.write_text("a = external\n")  # external editor wins
    with pytest.raises(api.InputError) as err:
        api.save(root, data)
    assert err.value.status == 409
    assert err.value.extra["current_hash"] == hashlib.sha256(b"a = external\n").hexdigest()
    assert p.read_text() == "a = external\n"


@pytest.mark.parametrize("bad", ["", "abc", "G" * 64, "A" * 64, None, 5])
def test_malformed_hash_rejected(root, bad):
    with pytest.raises(api.InputError) as err:
        api.save(root, body(root, base_hash=bad))
    assert err.value.status == 400


def test_stale_exists_flag_conflict(root):
    data = body(root)  # exists False
    (root / "avica.inp").write_text("")  # empty file has the same hash, different existence
    with pytest.raises(api.InputError) as err:
        api.save(root, data)
    assert err.value.status == 409


def test_outside_root_via_symlinks_and_paths(root, tmp_path_factory):
    outside = tmp_path_factory.mktemp("outside")
    (outside / "avica.inp").write_text("secret = 1\n")
    (root / "avica.inp").symlink_to(outside / "avica.inp")
    for call in (lambda: api.representation(root), lambda: api.save(root, dict(base_hash="0" * 64, exists=True))):
        with pytest.raises(api.InputError) as err:
            call()
        assert err.value.status == 403
    assert (outside / "avica.inp").read_text() == "secret = 1\n"


def test_symlinked_parent_dir_and_absolute_path_refused(root, tmp_path_factory):
    outside = tmp_path_factory.mktemp("outside2")
    (outside / "array.inp").write_text("x = 1\n")
    (root / "reductions").symlink_to(outside, target_is_directory=True)
    for rel in ("reductions/array.inp", str(outside / "array.inp"), "../" + outside.name + "/array.inp"):
        with pytest.raises(api.InputError) as err:
            api.representation(root, rel)
        assert err.value.status == 403


def test_undiscovered_file_inside_root_refused(root):
    (root / "other.inp").write_text("x = 1\n")
    with pytest.raises(api.InputError) as err:
        api.representation(root, "other.inp")
    assert err.value.status == 404


# ---- HTTP level -----------------------------------------------------------------------------

def make_client(tmp_path, template):
    from alfrd.gui import create_app
    from alfrd.gui.services import RuntimeCatalogReader
    from alfrd.project_creation import create_project
    from alfrd.runtime import RuntimeService, RuntimeStore
    store = RuntimeStore(tmp_path / "runtime.sqlite")
    store.initialize()
    service = RuntimeService(store)
    root = tmp_path / "project"
    create_project(service, root, template=template)
    app = create_app({"TESTING": True, "SECRET_KEY": "k", "RUNTIME_SERVICE": service,
                      "CATALOG_READER": RuntimeCatalogReader(service),
                      "SQLALCHEMY_DATABASE_URI": f"sqlite:///{tmp_path / 'c.sqlite'}"})
    client = app.test_client()
    headers = {"X-CSRF-Token": client.get("/api/studio/session").get_json()["csrf_token"]}
    url = f"/api/studio/projects/{service.list_projects()[0].identifier}/input-file"
    return client, headers, url, root


def test_http_read_only_session_refuses_post_and_get_reports_unwritable(tmp_path, monkeypatch):
    from alfrd import superuser
    client, headers, url, root = make_client(tmp_path, "avica")
    original = superuser.load

    def locked():
        data = original()
        data["lockdown"]["read_only"] = True
        return data
    monkeypatch.setattr(superuser, "load", locked)
    data = body(root)
    resp = client.post(url, json=data, headers=headers)
    assert resp.status_code == 403 and resp.get_json()["error"]["reason"] == "superuser"
    assert not (root / "avica.inp").exists()
    got = client.get(url)
    assert got.status_code == 200
    assert got.get_json()["writable"] is False
    assert "read-only" in got.get_json()["read_only_reason"]


def test_http_file_edits_lockdown_refuses_post(tmp_path, monkeypatch):
    from alfrd import superuser
    client, headers, url, root = make_client(tmp_path, "avica")
    original = superuser.load

    def locked():
        data = original()
        data["lockdown"]["file_edits"] = False
        return data
    monkeypatch.setattr(superuser, "load", locked)
    assert client.post(url, json=body(root), headers=headers).status_code == 403
    assert not (root / "avica.inp").exists()
    got = client.get(url).get_json()
    assert got["writable"] is False
    assert "file_edits" in got["read_only_reason"]


def test_http_error_statuses(tmp_path):
    client, headers, url, root = make_client(tmp_path, "avica")
    assert client.post(url, json=body(root, changes=[dict(key="a b", value="1")]), headers=headers).status_code == 400
    assert client.post(url, json=body(root, changes=[dict(key="a", value="1\n2")]), headers=headers).status_code == 400
    assert client.post(url, data="not json", headers=headers).status_code == 400
    assert client.post(url, json=body(root, base_hash="0" * 64), headers=headers).status_code == 409
    assert client.get(url + "?path=/etc/passwd").status_code == 403
    assert client.get(url + "?path=other.inp").status_code == 404
    assert not (root / "avica.inp").exists()


def test_http_non_avica_project_has_no_editable_input(tmp_path):
    """A non-AVICA project must not expose or create avica.inp through this endpoint."""
    client, headers, url, root = make_client(tmp_path, "basic")
    assert not (root / "avica.inp").exists()
    assert client.get(url).status_code in (403, 404)
    resp = client.post(url, json=dict(file="avica.inp", exists=False, base_hash=hashlib.sha256(b"").hexdigest(),
                                      format="key_value", changes=[dict(key="a", value="1")]), headers=headers)
    assert resp.status_code in (403, 404)
    assert not (root / "avica.inp").exists()
