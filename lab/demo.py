"""Run deterministic routing, SKU-aware cache-control rewriting, and 429 failover scenarios offline."""

from __future__ import annotations

import json
from dataclasses import asdict

from .config import load_config
from .mock import MockTransport
from .routing import Gateway, Outcome, RequestError


def request(model: str, responses: bool = False) -> dict[str, object]:
    if responses:
        return {"model": model, "input": "Explain the routing path."}
    return {"model": model, "messages": [{"role": "user", "content": "Explain the routing path."}]}


def report(name: str, outcome: Outcome, status: int, backends: list[str]) -> None:
    actual = [attempt.backend for attempt in outcome.attempts]
    if outcome.response.status != status or actual != backends:
        raise AssertionError(f"{name}: expected {status}/{backends}, got {outcome.response.status}/{actual}")
    print(json.dumps({
        "scenario": name, "status": outcome.response.status,
        "attempts": [asdict(attempt) for attempt in outcome.attempts], "passed": True,
    }))


def main() -> None:
    config = load_config()
    now = [1000.0]
    transport = MockTransport()
    gateway = Gateway(config, transport, clock=lambda: now[0])
    print("OFFLINE SIMULATION: no Azure resources, credentials, quota, or model calls.")
    for route in config.routes:
        operation = route.operations[0]
        outcome = gateway.handle(operation, request(route.model, operation == "responses"))
        expected = config.members[0].backend if route.mode == "pool" else route.backend
        report(f"route/{route.model}", outcome, 200, [expected])

    # GPT-5.6 PTU -> Standard spillover with SKU-aware prompt_cache_breakpoint stripping & restoration
    transport.calls.clear()
    transport.fail_once("foundry3", "gpt-5.6-terra-ptu")
    gpt56_req = {
        "model": "gpt-5.6-terra",
        "prompt_cache_key": "app:evaluator:v1:shard-0",
        "prompt_cache_options": {"mode": "explicit", "ttl": "30m"},
        "input": [{
            "role": "developer",
            "content": [{"type": "input_text", "text": "Static T0 prefix", "prompt_cache_breakpoint": {"mode": "explicit"}}],
        }],
    }
    outcome = gateway.handle("responses", gpt56_req)
    report("deployment/gpt56-ptu-strip-and-std-restore", outcome, 200, ["foundry3", "foundry3"])
    assert "prompt_cache_options" not in transport.calls[0].body
    assert "prompt_cache_options" in transport.calls[1].body
    assert transport.calls[0].body["prompt_cache_key"] == transport.calls[1].body["prompt_cache_key"]

    transport.fail_once("foundry2", "gpt-5-mini-ptu")
    outcome = gateway.handle("chat/completions", request("gpt-5-mini"))
    report("deployment/429-spillover", outcome, 200, ["foundry2", "foundry2"])
    if [attempt.deployment for attempt in outcome.attempts] != ["gpt-5-mini-ptu", "gpt-5-mini-tpm"]:
        raise AssertionError("Deployment fallback did not rewrite the deployment name.")
    report("deployment/next-request-primary", gateway.handle("chat/completions", request("gpt-5-mini")), 200, ["foundry2"])

    transport.fail_once("foundry6")
    report("pool/429-spillover", gateway.handle("chat/completions", request("gpt-5.4-mini")), 200, ["foundry6", "foundry7"])
    report("pool/open-circuit-bypass", gateway.handle("chat/completions", request("gpt-5.4-mini")), 200, ["foundry7"])
    now[0] += config.trip_seconds
    report("pool/primary-recovery", gateway.handle("chat/completions", request("gpt-5.4-mini")), 200, ["foundry6"])
    transport.fail_once("foundry6")
    transport.fail_once("foundry7")
    report("pool/both-throttled", gateway.handle("chat/completions", request("gpt-5.4-mini")), 429, ["foundry6", "foundry7"])
    report("pool/all-circuits-open", gateway.handle("chat/completions", request("gpt-5.4-mini")), 503, [])

    transport.fail_once("foundry2", "gpt-5-mini-ptu", status=500)
    report("deployment/no-5xx-replay", gateway.handle("chat/completions", request("gpt-5-mini")), 500, ["foundry2"])
    for responses_only in ("gpt-6.2-sol", "gpt-5-pro"):
        try:
            gateway.handle("chat/completions", request(responses_only))
        except RequestError as error:
            if error.code != "unsupported_operation":
                raise
            print(json.dumps({"scenario": f"responses-only/{responses_only}", "status": error.status, "passed": True}))
        else:
            raise AssertionError(f"Responses-only model {responses_only} accepted chat completions.")


if __name__ == "__main__":
    main()
