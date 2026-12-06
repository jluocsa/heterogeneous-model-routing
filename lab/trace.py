"""Trace request scenarios through the offline gateway and print the reference outcomes as JSON.

Reads a JSON array of {"id", "operation", "body", "fault"} objects on stdin. Each scenario runs
on a fresh Gateway and MockTransport, so outcomes never depend on scenario order. This is the
reference side of scripts/check-simulator-parity.mjs, which holds the browser Route Simulator to
the same outcomes. No network calls are made.
"""

from __future__ import annotations

import json
import sys

from .config import Config, Route, load_config
from .mock import MockTransport
from .routing import Gateway, RequestError

FAULTS = ("healthy", "primary-429", "both-429", "primary-500")
CACHE_FIELDS = ("prompt_cache_options", "prompt_cache_breakpoint")
NOW = 1000.0


def targets(config: Config, route: Route) -> tuple[tuple[str, str], tuple[str, str]]:
    """The (backend, deployment) the gateway tries first, and the one a 429 there spills to."""
    if route.mode == "pool":
        first, second = (member.backend for member in config.members)
        return (first, route.deployment), (second, route.deployment)
    return (route.backend, route.deployment), (route.backend, route.fallback_deployment or route.deployment)


def has_cache_controls(value: object) -> bool:
    if isinstance(value, dict):
        return any(key in CACHE_FIELDS or has_cache_controls(item) for key, item in value.items())
    if isinstance(value, list):
        return any(has_cache_controls(item) for item in value)
    return False


def cache_controls(request: dict[str, object], forwarded: dict[str, object]) -> str:
    """Classify what one backend attempt received, by scanning the whole forwarded payload."""
    if not has_cache_controls(request):
        return "none"
    if forwarded.get("prompt_cache_key") != request.get("prompt_cache_key"):
        return "cache-key-lost"
    if not has_cache_controls(forwarded):
        return "stripped"
    rewritten = ("model", "store")
    same = {k: v for k, v in forwarded.items() if k not in rewritten} == {
        k: v for k, v in request.items() if k not in rewritten
    }
    return "forwarded" if same else "partially-stripped"


def run(config: Config, scenario: dict[str, object]) -> dict[str, object]:
    operation, body, fault = scenario["operation"], scenario["body"], scenario["fault"]
    if not isinstance(operation, str) or not isinstance(body, dict) or fault not in FAULTS:
        raise ValueError(f"Malformed scenario: {scenario.get('id')}")
    transport = MockTransport()
    gateway = Gateway(config, transport, clock=lambda: NOW)
    model = body.get("model")
    route = gateway.routes.get(model) if isinstance(model, str) else None
    if route is not None and fault != "healthy":
        primary, secondary = targets(config, route)
        transport.fail_once(*primary, status=500 if fault == "primary-500" else 429)
        if fault == "both-429":
            transport.fail_once(*secondary)
    result: dict[str, object] = {"id": scenario.get("id")}
    try:
        outcome = gateway.handle(operation, body)
    except RequestError as error:
        return {**result, "status": error.status, "rejection": error.code, "attempts": [], "open_circuits": [], "next_request": None}
    attempts = [
        {
            "backend": attempt.backend, "deployment": attempt.deployment, "status": attempt.status,
            "cache_controls": cache_controls(body, call.body),
        }
        for attempt, call in zip(outcome.attempts, transport.calls, strict=True)
    ]
    open_circuits = [
        {"backend": member.backend, "seconds": gateway.blocked_until[member.backend] - NOW}
        for member in config.members
        if gateway.blocked_until.get(member.backend, 0.0) > NOW
    ]
    # What the next call gets once the injected faults are spent: only an open circuit can still affect it.
    transport.faults.clear()
    follow_up = gateway.handle(operation, body)
    return {
        **result, "status": outcome.response.status, "rejection": None, "attempts": attempts,
        "open_circuits": open_circuits,
        "next_request": {
            "status": follow_up.response.status,
            "backend": follow_up.attempts[-1].backend if follow_up.attempts else None,
        },
    }


def main() -> None:
    try:
        scenarios = json.load(sys.stdin)
        if not isinstance(scenarios, list) or not all(isinstance(item, dict) for item in scenarios):
            raise ValueError("Expected a JSON array of scenario objects on stdin.")
        config = load_config()
        results = [run(config, scenario) for scenario in scenarios]
    except (KeyError, ValueError) as error:
        sys.exit(f"lab.trace: {error}")
    json.dump(results, sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
