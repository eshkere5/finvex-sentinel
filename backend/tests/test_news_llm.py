import sys
import types

import pytest

from finvex.web.news_llm import chat_json


class _Settings:
    def __init__(self, key="sk-12345678", base="https://api.example.com/v1"):
        self._k, self._b = key, base

    def public(self):
        return {"base_url": self._b, "model": "default-model"}

    def api_key(self):
        return self._k


def _fake_openai(calls, fail_json_mode=False):
    m = types.ModuleType("openai")

    class BadRequestError(Exception):
        pass

    class _Completions:
        def create(self, **kw):
            calls.append(kw)
            if fail_json_mode and "response_format" in kw:
                raise BadRequestError("unsupported")
            return types.SimpleNamespace(choices=[types.SimpleNamespace(message=types.SimpleNamespace(content='{"ok":1}'))])

    class OpenAI:
        def __init__(self, **kw):
            calls.append(kw)
            self.chat = types.SimpleNamespace(completions=_Completions())

    m.OpenAI, m.BadRequestError = OpenAI, BadRequestError
    return m


def test_uses_role_model_and_json_mode(monkeypatch):
    calls = []
    monkeypatch.setitem(sys.modules, "openai", _fake_openai(calls))
    assert chat_json(_Settings(), "small-x", "sys", "usr") == '{"ok":1}'
    assert calls[0]["base_url"] == "https://api.example.com/v1" and calls[1]["model"] == "small-x" and calls[1]["response_format"] == {"type": "json_object"}
    chat_json(_Settings(), "", "sys", "usr")
    assert calls[-1]["model"] == "default-model"


def test_falls_back_when_provider_has_no_json_mode(monkeypatch):
    calls = []
    monkeypatch.setitem(sys.modules, "openai", _fake_openai(calls, fail_json_mode=True))
    assert chat_json(_Settings(), "m", "s", "u") == '{"ok":1}' and "response_format" not in calls[-1]


def test_missing_key_is_a_clear_error_but_local_model_needs_none(monkeypatch):
    monkeypatch.setitem(sys.modules, "openai", _fake_openai([]))
    with pytest.raises(RuntimeError, match="ключ"):
        chat_json(_Settings(key=""), "m", "s", "u")
    assert chat_json(_Settings(key="", base="http://localhost:11434/v1"), "m", "s", "u")
