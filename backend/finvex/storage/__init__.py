"""Хранилище данных Finvex: один файл SQLite вместо набора JSON-файлов.

Настройки и ключи интеграций (configs/*.yaml) остаются файлами; здесь лежат данные, которые создаёт работа системы.
"""
from .db import Database, Doc, StorageError, open_database

__all__ = ["Database", "Doc", "StorageError", "open_database"]
