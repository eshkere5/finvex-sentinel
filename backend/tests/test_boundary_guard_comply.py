"""C4/C5: границы guard/comply, явный root композиции и двусторонняя проверка манифеста."""
import ast
from pathlib import Path

from finvex.modules.registry import GATEWAY_ROOT_FILES, MODULES, PORT_OWNERS

ROOT = Path(__file__).resolve().parent.parent
# Ни одного исключения: guard не импортирует чужие модули, comply использует ledger по requires.
EXCEPTIONS: set[tuple[str, str, str]] = set()


def _owned() -> dict[str, str]:
    return {f: m["id"] for m in MODULES for f in m["owns"]}


def _target(path: Path, module: str | None) -> str | None:
    if not module:
        return None
    p = path.parent / (module.replace(".", "/") + ".py")
    try:
        return p.resolve().relative_to(ROOT).as_posix()
    except (ValueError, OSError):
        return None


def _imports(path: Path) -> set[str]:
    out = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.ImportFrom) and node.level == 1 and node.module:
            t = _target(path, node.module)
            if t:
                out.add(t)
    return out


def _module_imports() -> dict[str, set[str]]:
    owner, out = _owned(), {}
    for rel, mid in owner.items():
        p = ROOT / rel
        if p.is_file():
            for t in _imports(p):
                if t in owner:
                    out.setdefault(mid, set()).add(owner[t])
    return out


def _root_wiring(owner: dict[str, str]) -> dict[str, set[str]]:
    wiring: dict[str, set[str]] = {}
    for rel in GATEWAY_ROOT_FILES:
        p = ROOT / rel
        if p.is_file():
            for t in _imports(p):
                if t in owner:
                    wiring.setdefault(owner[t], set()).add(rel)
    return wiring


def test_every_gateway_file_has_owner_or_root_marker():
    names = {"finvex/gateway/" + p.name for p in (ROOT / "finvex" / "gateway").glob("*.py")}
    unmarked = sorted(names - set(_owned()) - set(GATEWAY_ROOT_FILES))
    assert not unmarked, unmarked


def test_manifest_imports_and_requires_are_consistent():
    owner = _owned()
    imports = _module_imports()
    wiring = _root_wiring(owner)
    require = {m["id"]: set(m.get("requires") or []) for m in MODULES}
    checks = {m["id"]: {owner.get(Path(str(c.get("factory", "")).split(":")[0].replace(".", "/") + ".py").as_posix())
                        for c in (m.get("checks") or [])} for m in MODULES}
    for mid in require:
        # прямое: каждый импорт чужого модуля объявлен в requires
        undeclared = imports.get(mid, set()) - require[mid] - {mid}
        assert not undeclared, (mid, undeclared)
        # обратное: каждый requires подтверждён импортом, check-реестром, портом или композицией
        for dep in require[mid]:
            justified = (dep in imports.get(mid, set()) or dep in wiring.get(mid, set())
                         or dep in wiring or dep in checks.get(mid, set()) or dep == mid
                         or dep in PORT_OWNERS)
            assert justified, (mid, dep)
    # проверки каждого модуля принадлежат ему же
    for mid, owners_of_checks in checks.items():
        assert owners_of_checks <= {mid}, (mid, owners_of_checks)


def test_guard_and_comply_have_no_unlisted_boundary_violations():
    owner = _owned()
    valid = {m["id"]: set(m.get("requires") or []) for m in MODULES}
    found: set[tuple[str, str, str]] = set()
    for rel, mid in owner.items():
        if mid not in ("guard", "comply"):
            continue
        path = ROOT / rel
        if not path.is_file():
            continue
        for target in _imports(path):
            to = owner.get(target)
            if to and to != mid and to not in valid[mid]:
                found.add((mid, rel, to))
    assert found <= EXCEPTIONS, found
    assert not EXCEPTIONS


def test_ports_and_root_are_wired():
    wiring = _root_wiring(_owned())
    for owner_id in PORT_OWNERS.values():
        assert owner_id in wiring, owner_id
    assert "finvex/gateway/composition.py" in GATEWAY_ROOT_FILES