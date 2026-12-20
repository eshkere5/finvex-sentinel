"""Шлюз контроля ИИ-агентов: намерение, контекст, правила, вердикт, журнал."""
from .agents import AgentStore
from .gateway import Gateway, GatewayError
from .models import Intent, Verdict
from .prices import HubPriceSource, StaticPriceSource
from .composition import compose_gateway

Gateway._compose_hook = compose_gateway

__all__ = ["Gateway", "GatewayError", "Intent", "Verdict", "AgentStore", "HubPriceSource", "StaticPriceSource"]
