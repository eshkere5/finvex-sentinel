"""Вызов модели для новостного конвейера: те же адрес и ключ, что в «Настройках», модель выбирается по роли (малая/большая)."""
from __future__ import annotations


def chat_json(settings, model: str, system: str, user: str, timeout: float = 60.0) -> str:
    pub, key = settings.public(), settings.api_key()
    base = pub["base_url"]
    if not key and not str(base).startswith("http://"):
        raise RuntimeError("не задан ключ LLM: добавьте его в разделе «Настройки»")
    import openai
    client = openai.OpenAI(api_key=key or "local", base_url=base, timeout=timeout)
    kw = {"model": model or pub["model"], "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}], "temperature": 0.1, "max_tokens": 900}
    try:
        r = client.chat.completions.create(response_format={"type": "json_object"}, **kw)
    except openai.BadRequestError:        # не все провайдеры поддерживают режим JSON: ответ в любом случае проверяется по схеме
        r = client.chat.completions.create(**kw)
    return r.choices[0].message.content or ""
