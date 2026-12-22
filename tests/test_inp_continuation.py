"""Regression coverage for all-key AVICA input continuations."""

import pytest

from alfrd.avica_layout import read_key_values


def test_exact_flagfile_extensions(tmp_path):
    text = (
        "flagfile_extensions =\n"
        ".fg;.FG;.uvflag;.UVFLAG;.uvflg;.UVFLG;.uvfg;.UVFG;.flag;.FLAG;.flg;.FLG;\\\n"
        "                      .uvflags;.uvflgs;.uvfgs;.flags;.flgs\n"
        "next = kept\n"
    )
    path = tmp_path / "avica.inp"
    path.write_text(text)
    expected = (
        ".fg;.FG;.uvflag;.UVFLAG;.uvflg;.UVFLG;.uvfg;.UVFG;.flag;.FLAG;.flg;.FLG;"
        ".uvflags;.uvflgs;.uvfgs;.flags;.flgs"
    )
    assert len(expected.split(";")) == 17
    assert read_key_values(path) == {"flagfile_extensions": expected, "next": "kept"}


@pytest.mark.parametrize("text, expected", [
    ("some_list = a;b;\\\n  c;d\n", "a;b;c;d"),
    ("key =\\\n  value\n", "value"),
    ("key = a;\\\r\n  b;c\r\n", "a;b;c"),
    ("key = a;\\   \n  b;c\n", "a;b;c"),
    ("key = a;\\\n  b;\\\n  c\n", "a;b;c"),
])
def test_continuation_variants(tmp_path, text, expected):
    path = tmp_path / "avica.inp"
    path.write_bytes((text + "next = kept\n").encode())
    key = "some_list" if text.startswith("some_list") else "key"
    assert read_key_values(path) == {key: expected, "next": "kept"}


@pytest.mark.parametrize("following, expected", [
    ("\nnext = kept\n", {"key": "", "next": "kept"}),
    ("# comment\nnext = kept\n", {"key": "", "next": "kept"}),
    ("next = kept\n", {"key": "", "next": "kept"}),
    ("", {"key": ""}),
    ("value\nnext = kept\n", {"key": "value", "next": "kept"}),
    ("\\\nvalue\nnext = kept\n", {"key": "value", "next": "kept"}),
])
def test_empty_assignment(tmp_path, following, expected):
    path = tmp_path / "avica.inp"
    path.write_text("key =\n" + following)
    assert read_key_values(path) == expected
