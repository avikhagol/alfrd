from alfrd.avica_layout import read_key_values
from alfrd.studio_defs import update_key_values

def read(path):
    return read_key_values(path)

def write(path, changes):
    update_key_values(path, changes)

import pytest

VALUE = "PV ; ; PB ;; ON ;"

@pytest.mark.parametrize("pieces, expected", [("1\\\n  23", 123), ("Tr\\\n  ue", True), ("", "")])
def test_scalar_parsing_is_key_independent(tmp_path, pieces, expected):
    path = tmp_path / "scalar.inp"
    path.write_text(f"flagfile_extensions = {pieces}\nordinary = {pieces}\n")
    assert read(path) == {"flagfile_extensions": expected, "ordinary": expected}


@pytest.mark.parametrize("key", ["k", "flagfile_extensions", "zz_custom_key"])
@pytest.mark.parametrize("pieces", ["PV ; ; PB ;; ON ;", "PV ; ; \\\n  PB ;; \\\n  ON ;", "PV ; ; \\  \r\n  PB ;; \\ \r\n  ON ;"])
def test_verbatim_read(tmp_path, key, pieces):
    path = tmp_path / "case.inp"
    path.write_bytes(f"{key} = {pieces}\n".encode())
    assert read(path)[key] == VALUE

@pytest.mark.parametrize("key", ["flagfile_extensions", "zz_custom_key"])
def test_verbatim_rewrite(tmp_path, key):
    path = tmp_path / "case.inp"
    original = f"n = 1\r\n{key} = PV ; ; \\  \r\n  PB ;; \\\r\n  ON ;".encode()
    path.write_bytes(original)
    write(path, {})
    assert path.read_bytes() == original
    write(path, {"n": 2})
    assert path.read_bytes() == original.replace(b"n = 1", b"n = 2")
    write(path, {key: VALUE})
    assert read(path)[key] == VALUE
    assert path.read_bytes().count(b"PB") == 1
