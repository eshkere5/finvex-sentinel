# Finvex Sentinel: fallback launch and local checks without Docker.
VENV ?= .venv
ifeq ($(OS),Windows_NT)
VENV_PY := $(VENV)/Scripts/python.exe
else
VENV_PY := $(VENV)/bin/python
endif
DEMO_PORT ?= 8780
DEMO_PAUSE ?= 4

.PHONY: venv venv-dev demo demo-readonly test lint ui-build

$(VENV_PY):
	python -m venv $(VENV)
	$(VENV_PY) -m pip install --upgrade pip
	$(VENV_PY) -m pip install -e .

venv: $(VENV_PY)

venv-dev: $(VENV_PY)
	$(VENV_PY) -m pip install -e ".[dev]"

demo: $(VENV_PY)
	$(VENV_PY) scripts/demo_live.py --port $(DEMO_PORT) --pause $(DEMO_PAUSE)

demo-readonly: $(VENV_PY)
	FINVEX_DEMO_READ_ONLY=1 $(VENV_PY) scripts/demo_live.py --port $(DEMO_PORT) --pause $(DEMO_PAUSE)

test: venv-dev
	cd backend && $(abspath $(VENV_PY)) -m pytest -q -m "not requires_data" -W error::pytest.PytestUnhandledThreadExceptionWarning
	PYTHONPATH=backend $(dir $(abspath $(VENV_PY)))lint-imports --no-cache --no-logo

lint: venv-dev
	PYTHONPATH=backend $(dir $(abspath $(VENV_PY)))lint-imports --no-cache --no-logo
	$(VENV_PY) scripts/check_markdown_links.py
	gitleaks git . --config .gitleaks.toml --redact --no-banner

ui-build:
	cd ui && npm ci && npm run build
