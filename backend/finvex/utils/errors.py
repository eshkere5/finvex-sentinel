"""Общие доменные ошибки, доступные storage и core без циклов зависимостей."""


class DuplicateError(Exception):
    """Нарушение уникальности/первичного ключа; бизнес-код не должен знать про sqlite3."""


class DataIntegrityError(Exception):
    """Прочее нарушение целостности (NOT NULL, CHECK, внешний ключ), не уникальность."""


class RepositoryError(OSError):
    """Ошибка адаптера репозитория."""
