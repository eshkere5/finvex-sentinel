import ast
from pathlib import Path
from finvex.modules import ModuleRegistry

ROOT = Path(__file__).resolve().parent.parent
GW = ROOT / "finvex" / "gateway"
INTRA = {"verify": set(), "monitor": set(), "audit": {"ledger"}, "comply": {"ledger", "report"}, "report": {"rules"}, "ledger": set()}


def _intra(path):
    out = set()
    for n in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(n, ast.ImportFrom) and n.level == 1:
            out.update([n.module.split(".")[0]] if n.module else [a.name for a in n.names])
    return out


def test_imports():
    bad = [n for n, ok in INTRA.items() if _intra(GW / f"{n}.py") - ok]
    assert not bad, bad


def test_manifest_files_and_acyclic():
    items, owner = {m["id"]: m for m in ModuleRegistry().list()}, {}
    for m in items.values():
        for f in m["owns"]:
            assert (ROOT / f).is_file() and f not in owner, f
            owner[f] = m["id"]
        assert set(m["requires"]) <= set(items)
    seen = set()

    def walk(i, path):
        assert i not in path
        if i not in seen:
            for r in items[i]["requires"]:
                walk(r, path + [i])
            seen.add(i)
    for i in items:
        walk(i, [])


def test_actual_import_graph_has_no_cycles():
    """Манифест ацикличен, но проверяем и фактические импорты guard/mandate/comply."""
    items = {m["id"]: m for m in ModuleRegistry().list()}
    owner = {f: m["id"] for m in items.values() for f in m["owns"]}

    def resolve(path, module):
        base = path.parent
        target = base / (module.replace(".", "/") + ".py") if module else None
        if target and target.is_file():
            try:
                return owner[target.relative_to(ROOT).as_posix()]
            except KeyError:
                return None
        return None

    edges = {mid: set() for mid in items}
    for mid, m in items.items():
        for f in m["owns"]:
            path = ROOT / f
            if path.suffix != ".py" or not path.is_file():
                continue
            tree = ast.parse(path.read_text(encoding="utf-8"))
            for n in ast.walk(tree):
                if isinstance(n, ast.ImportFrom) and n.level == 1 and n.module:
                    to = resolve(path, n.module)
                    if to and to != mid:
                        edges[mid].add(to)

    def has_cycle(node, path):
        if node in path:
            return True
        return any(has_cycle(nxt, path + [node]) for nxt in edges.get(node, ()))

    cycles = [mid for mid in edges if has_cycle(mid, [])]
    assert not cycles, cycles
