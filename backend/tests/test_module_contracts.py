import re

from finvex.modules.registry import MODULES, validate_manifests
from finvex.web.server import API_GATES, GATEWAY_GATES


def _route(api: str) -> tuple[str, str]:
    method, path = api.split(" ", 1)
    route = path.split("?", 1)[0].lstrip("/")
    if route.startswith("api/"):
        route = route[4:]
    if route.startswith("gateway/v1/"):
        route = route[len("gateway/v1/"):]
    return method, route


def test_manifest_schema():
    assert validate_manifests(MODULES) == []


def test_every_module_api_route_has_a_gate():
    missing = []
    for module in MODULES:
        for api in module["api"]:
            method, route = _route(api)
            gate = API_GATES.get(route) or GATEWAY_GATES.get(route)
            if not gate:
                missing.append(f"{module['id']}: {method} /{route}")
    assert not missing, missing


def test_manifest_api_routes_are_well_formed():
    for module in MODULES:
        for api in module["api"]:
            assert re.match(r"^(GET|POST|PUT|PATCH|DELETE) /", api), api


def test_evidence_and_mandate_routes_are_gated():
    assert API_GATES["mandates"] == "mandate"
    assert API_GATES["replay"] == "guard"
    assert API_GATES["contracts"] == "guard"
