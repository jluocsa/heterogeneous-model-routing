"""Offline behavioral model of heterogeneous APIM model routing, capability guards, and 429 spillover."""

from __future__ import annotations

import logging
import math
import time
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import timezone
from email.utils import parsedate_to_datetime
from typing import Callable, Protocol

from .config import Config, Mode, Route

LOGGER = logging.getLogger(__name__)


class RequestError(ValueError):
    def __init__(self, message: str, status: int = 400, code: str = "invalid_request"):
        super().__init__(message)
        self.status = status
        self.code = code

    def body(self) -> dict[str, object]:
        return {"error": {"code": self.code, "message": str(self)}}


@dataclass(frozen=True)
class Response:
    status: int
    body: dict[str, object]
    headers: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Attempt:
    backend: str
    deployment: str
    status: int


@dataclass(frozen=True)
class Outcome:
    model: str
    mode: Mode
    response: Response
    attempts: tuple[Attempt, ...]


class Transport(Protocol):
    def __call__(
        self, backend: str, deployment: str, operation: str, body: dict[str, object]
    ) -> Response: ...


def strip_prompt_cache_controls(payload: dict[str, object]) -> None:
    """Strip unsupported prompt_cache_options and prompt_cache_breakpoint fields (e.g. GPT-5.6 PTU-M).

    Preserves prompt_cache_key so routing affinity remains intact across PTU and Standard spillover legs.
    """
    payload.pop("prompt_cache_options", None)
    container = payload.get("input") if isinstance(payload.get("input"), list) else payload.get("messages")
    if isinstance(container, list):
        for item in container:
            if isinstance(item, dict) and isinstance(item.get("content"), list):
                for part in item["content"]:
                    if isinstance(part, dict):
                        part.pop("prompt_cache_breakpoint", None)


class Gateway:
    def __init__(
        self,
        config: Config,
        transport: Transport,
        clock: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], float] = time.time,
    ):
        self.config = config
        self.transport = transport
        self.clock = clock
        self.wall_clock = wall_clock
        self.blocked_until: dict[str, float] = {}
        self.routes = {route.model: route for route in config.routes}

    def validate(self, operation: str, body: object) -> tuple[Route, dict[str, object]]:
        if operation not in ("chat/completions", "responses"):
            raise RequestError("Only chat/completions and responses are exposed.", 404, "not_found")
        if not isinstance(body, dict) or not all(isinstance(key, str) for key in body):
            raise RequestError("The request body must be a JSON object.")
        payload = dict(body)
        model = payload.get("model")
        if not isinstance(model, str) or not model:
            raise RequestError("model must be a non-empty string.")
        if "stream" in payload and type(payload["stream"]) is not bool:
            raise RequestError("stream must be a boolean.")
        # Same order as the generated policy: body shape, then the stateless guard, then alias and operation.
        if operation == "chat/completions":
            messages = payload.get("messages")
            if not isinstance(messages, list) or not messages or not all(isinstance(item, dict) for item in messages):
                raise RequestError("messages must be a non-empty array of objects.")
        else:
            if not isinstance(payload.get("input"), (str, list)):
                raise RequestError("input must be a string or array.")
            if any(key in payload for key in ("previous_response_id", "conversation")):
                raise RequestError(
                    "Stateless gateway does not expose stored conversation routing.",
                    code="stateless_requests_only",
                )
            for key in ("store", "background"):
                if key in payload and payload[key] is not False:
                    raise RequestError(
                        f"{key} must be false in this stateless gateway.",
                        code="stateless_requests_only",
                    )
        route = self.routes.get(model)
        if route is None:
            raise RequestError(f"Unknown model alias: {model}", code="unknown_model")
        if operation not in route.operations:
            raise RequestError(
                f"{model} supports only {', '.join(route.operations)} in this gateway.",
                code="unsupported_operation",
            )
        return route, payload

    def _retry_delay(self, headers: dict[str, str]) -> float:
        raw = next((value for key, value in headers.items() if key.lower() == "retry-after"), None)
        if raw is None:
            return float(self.config.trip_seconds)
        if raw.strip().isdigit():
            return float(int(raw.strip()))
        try:
            retry_at = parsedate_to_datetime(raw)
            if retry_at.tzinfo is None:
                retry_at = retry_at.replace(tzinfo=timezone.utc)
            return max(0.0, retry_at.timestamp() - self.wall_clock())
        except (ValueError, TypeError, OverflowError):
            LOGGER.warning("Invalid Retry-After received; using the configured circuit trip duration.")
            return float(self.config.trip_seconds)

    def _pool_backend(self) -> str | None:
        return next((
            member.backend
            for member in self.config.members
            if self.blocked_until.get(member.backend, 0.0) <= self.clock()
        ), None)

    def handle(self, operation: str, body: object) -> Outcome:
        route, original = self.validate(operation, body)
        attempts: list[Attempt] = []
        limit = 1 if route.mode == "direct" else 2
        for index in range(limit):
            backend = self._pool_backend() if route.mode == "pool" else route.backend
            if backend is None:
                delay = max(1, math.ceil(min(self.blocked_until.values()) - self.clock()))
                response = Response(
                    503,
                    {"error": {"code": "pool_unavailable", "message": "All pool backends have open circuits."}},
                    {"Retry-After": str(delay)},
                )
                return Outcome(route.model, route.mode, response, tuple(attempts))
            is_fallback = route.mode == "deployment" and index == 1
            deployment = route.deployment
            if is_fallback:
                if route.fallback_deployment is None:
                    raise RuntimeError("Validated deployment route has no fallback.")
                deployment = route.fallback_deployment
            payload = deepcopy(original)
            payload["model"] = deployment
            if operation == "responses":
                payload["store"] = False
            if route.strip_primary_cache_controls and not is_fallback:
                strip_prompt_cache_controls(payload)
            response = self.transport(backend, deployment, operation, payload)
            attempts.append(Attempt(backend, deployment, response.status))
            if route.mode == "pool" and response.status == 429:
                self.blocked_until[backend] = self.clock() + self._retry_delay(response.headers)
            if response.status != 429 or index == limit - 1:
                return Outcome(route.model, route.mode, response, tuple(attempts))
        raise RuntimeError("Unreachable: every attempt must produce an outcome.")
