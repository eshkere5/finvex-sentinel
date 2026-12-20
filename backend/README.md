# Backend Finvex Sentinel

Python-пакет `finvex` демо-стенда: gateway/guard, мандаты и согласования, портфель/брокер
порты, сверка, runtime, сценарий, SQLite и UI API.

Запуск делается из корня демо-репозитория:

```powershell
docker compose up
# или
make demo
```

Демо работает на временной БД, только с demo/real-fake адаптерами и синтетическими
данными. Реальное исполнение отключено принудительно, рабочая БД и порты 8765/8771 не
используются. TSFM-модель и веса не загружаются: см. [docs/TSFM.md](../docs/TSFM.md).

Ограничение: runtime-расчёты используют Decimal, но исторические поля SQLite хранятся в
REAL; integer minor units — условие этапа 5b, который не начинался.

Полное описание — [README.md](../README.md) и [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).
