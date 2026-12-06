from __future__ import annotations

import json
import unittest
import xml.etree.ElementTree as ET
from copy import deepcopy
from datetime import datetime, timezone
from email.utils import format_datetime

from lab.config import CONFIG_PATH, ConfigurationError, load_config, parse_config
from lab.demo import request
from lab.mock import MockTransport
from lab.render import generated_files, openapi_document, policy_xml
from lab.routing import Gateway, RequestError


class ConfigurationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))

    def test_heterogeneous_catalog_inventory(self) -> None:
        config = load_config()
        self.assertEqual(7, len(config.resources))
        self.assertEqual(6, len(config.serving_resources))
        self.assertEqual(8, len(config.routes))
        # foundry1(1) + foundry2(3) + foundry3(4) + foundry4(1) + foundry6(1) + foundry7(1) = 11 deployment placements
        self.assertEqual(11, sum(len(config.required_deployments(item.id)) for item in config.serving_resources))
        self.assertEqual(("gpt-5-mini-ptu", "gpt-5-mini-tpm", "gpt-5-nano"), config.required_deployments("foundry2"))
        self.assertEqual(
            ("gpt-5-pro", "gpt-5.6-terra-ptu", "gpt-5.6-terra-std", "gpt-6.2-sol"),
            config.required_deployments("foundry3"),
        )
        connector = next(item for item in config.resources if item.id == "foundry5")
        self.assertFalse(connector.serving)
        self.assertEqual("foundry4", connector.discovers)
        self.assertEqual((), config.required_deployments("foundry5"))

    def test_duplicate_alias_is_rejected(self) -> None:
        self.raw["routes"].append(deepcopy(self.raw["routes"][0]))
        with self.assertRaisesRegex(ConfigurationError, "aliases must be unique"):
            parse_config(self.raw)

    def test_unknown_backend_is_rejected(self) -> None:
        self.raw["routes"][0]["backend"] = "not-a-resource"
        with self.assertRaises(ConfigurationError):
            parse_config(self.raw)

    def test_discovery_account_cannot_serve_inference(self) -> None:
        self.raw["routes"][0]["backend"] = "foundry5"
        with self.assertRaises(ConfigurationError):
            parse_config(self.raw)

    def test_circuit_protected_account_cannot_be_deployment_fallback(self) -> None:
        deployment_route = next(r for r in self.raw["routes"] if r["mode"] == "deployment")
        deployment_route["backend"] = "foundry6"
        with self.assertRaisesRegex(ConfigurationError, "cannot also be direct"):
            parse_config(self.raw)

    def test_equal_priorities_are_not_silently_treated_as_weighted_balancing(self) -> None:
        self.raw["pool"]["members"][1]["priority"] = 1
        with self.assertRaisesRegex(ConfigurationError, "one backend per priority"):
            parse_config(self.raw)

    def test_invalid_deployment_names_cannot_enter_policy_expressions(self) -> None:
        self.raw["routes"][0]["deployment"] = 'bad"<value>'
        with self.assertRaises(ConfigurationError):
            parse_config(self.raw)

    def test_missing_fallback_and_non_boolean_flags_are_rejected(self) -> None:
        deployment_route = next(r for r in self.raw["routes"] if r["mode"] == "deployment")
        del deployment_route["fallback_deployment"]
        with self.assertRaises(ConfigurationError):
            parse_config(self.raw)
        self.raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        self.raw["resources"][0]["serving"] = "false"
        with self.assertRaises(ConfigurationError):
            parse_config(self.raw)
        self.raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        self.raw["routes"][1]["strip_primary_cache_controls"] = "true"
        with self.assertRaises(ConfigurationError):
            parse_config(self.raw)


class RoutingTests(unittest.TestCase):
    def setUp(self) -> None:
        self.config = load_config()
        self.transport = MockTransport()
        self.now = 1000.0
        self.wall = 1700000000.0
        self.gateway = Gateway(
            self.config, self.transport,
            clock=lambda: self.now, wall_clock=lambda: self.wall,
        )

    def test_every_route_and_allowed_operation(self) -> None:
        for route in self.config.routes:
            for operation in route.operations:
                with self.subTest(model=route.model, operation=operation):
                    result = self.gateway.handle(operation, request(route.model, operation == "responses"))
                    self.assertEqual(200, result.response.status)
                    self.assertEqual(1, len(result.attempts))
                    self.assertEqual(route.deployment, result.attempts[0].deployment)
                    self.assertEqual("foundry6" if route.mode == "pool" else route.backend, result.attempts[0].backend)
                    if operation == "responses":
                        self.assertIs(self.transport.calls[-1].body["store"], False)
        self.assertNotIn("foundry5", [call.backend for call in self.transport.calls])

    def test_gpt56_ptu_strips_cache_breakpoints_and_standard_spillover_restores_them(self) -> None:
        self.transport.fail_once("foundry3", "gpt-5.6-terra-ptu")
        original = {
            "model": "gpt-5.6-terra",
            "prompt_cache_key": "app:evaluator:v1:shard-2",
            "prompt_cache_options": {"mode": "explicit", "ttl": "30m"},
            "input": [{
                "role": "developer",
                "content": [{
                    "type": "input_text",
                    "text": "Static policy prefix",
                    "prompt_cache_breakpoint": {"mode": "explicit"},
                }],
            }],
        }
        before = deepcopy(original)
        result = self.gateway.handle("responses", original)
        self.assertEqual(200, result.response.status)
        self.assertEqual(["gpt-5.6-terra-ptu", "gpt-5.6-terra-std"], [a.deployment for a in result.attempts])
        self.assertEqual(before, original)

        ptu_call, std_call = self.transport.calls
        self.assertEqual("app:evaluator:v1:shard-2", ptu_call.body["prompt_cache_key"])
        self.assertNotIn("prompt_cache_options", ptu_call.body)
        self.assertNotIn("prompt_cache_breakpoint", ptu_call.body["input"][0]["content"][0])

        self.assertEqual("app:evaluator:v1:shard-2", std_call.body["prompt_cache_key"])
        self.assertEqual({"mode": "explicit", "ttl": "30m"}, std_call.body["prompt_cache_options"])
        self.assertEqual({"mode": "explicit"}, std_call.body["input"][0]["content"][0]["prompt_cache_breakpoint"])

    def test_gpt62_sol_preserves_explicit_breakpoints_on_responses_and_blocks_chat(self) -> None:
        payload = {
            "model": "gpt-6.2-sol",
            "prompt_cache_key": "app:planner:v3:shard-0",
            "prompt_cache_options": {"mode": "explicit", "ttl": "12h"},
            "input": [{
                "role": "developer",
                "content": [{"type": "input_text", "text": "Prefix", "prompt_cache_breakpoint": {"mode": "explicit"}}],
            }],
        }
        result = self.gateway.handle("responses", payload)
        self.assertEqual(200, result.response.status)
        self.assertEqual("gpt-6.2-sol", result.attempts[0].deployment)
        self.assertEqual({"mode": "explicit", "ttl": "12h"}, self.transport.calls[-1].body["prompt_cache_options"])
        self.assertEqual({"mode": "explicit"}, self.transport.calls[-1].body["input"][0]["content"][0]["prompt_cache_breakpoint"])
        with self.assertRaisesRegex(RequestError, "supports only responses"):
            self.gateway.handle("chat/completions", request("gpt-6.2-sol"))

    def test_deployment_failover_changes_model_not_resource(self) -> None:
        self.transport.fail_once("foundry2", "gpt-5-mini-ptu")
        original = request("gpt-5-mini")
        original["stream"] = True
        original["max_completion_tokens"] = 128
        original["tools"] = [{"type": "function", "function": {"name": "example"}}]
        before = deepcopy(original)
        result = self.gateway.handle("chat/completions", original)
        self.assertEqual(["foundry2", "foundry2"], [attempt.backend for attempt in result.attempts])
        self.assertEqual(["gpt-5-mini-ptu", "gpt-5-mini-tpm"], [attempt.deployment for attempt in result.attempts])
        self.assertEqual([429, 200], [attempt.status for attempt in result.attempts])
        self.assertEqual(before, original)
        for call in self.transport.calls:
            self.assertEqual(original["messages"], call.body["messages"])
            self.assertEqual(original["tools"], call.body["tools"])
            self.assertIs(call.body["stream"], True)
            self.assertEqual(128, call.body["max_completion_tokens"])
        self.assertEqual({}, self.gateway.blocked_until)

    def test_deployment_failover_has_no_cross_request_account_breaker(self) -> None:
        self.transport.fail_once("foundry2", "gpt-5-mini-ptu")
        self.gateway.handle("chat/completions", request("gpt-5-mini"))
        next_request = self.gateway.handle("chat/completions", request("gpt-5-mini"))
        nano = self.gateway.handle("chat/completions", request("gpt-5-nano"))
        self.assertEqual("gpt-5-mini-ptu", next_request.attempts[0].deployment)
        self.assertEqual(1, len(next_request.attempts))
        self.assertEqual(200, nano.response.status)

    def test_deployment_fallback_is_bounded_and_preserves_final_error(self) -> None:
        self.transport.fail_once("foundry2", "gpt-5-mini-ptu")
        self.transport.fail_once("foundry2", "gpt-5-mini-tpm", retry_after="120")
        result = self.gateway.handle("chat/completions", request("gpt-5-mini"))
        self.assertEqual(2, len(result.attempts))
        self.assertEqual(429, result.response.status)
        self.assertEqual("120", result.response.headers["Retry-After"])
        self.assertIn("error", result.response.body)

    def test_priority_pool_switches_resources_and_remembers_open_circuit(self) -> None:
        self.transport.fail_once("foundry6", retry_after="120")
        first = self.gateway.handle("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(["foundry6", "foundry7"], [attempt.backend for attempt in first.attempts])
        self.assertTrue(all(attempt.deployment == "gpt-5.4-mini" for attempt in first.attempts))
        self.assertEqual(1120.0, self.gateway.blocked_until["foundry6"])
        self.now += 119
        second = self.gateway.handle("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(["foundry7"], [attempt.backend for attempt in second.attempts])
        self.now += 1
        third = self.gateway.handle("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(["foundry6"], [attempt.backend for attempt in third.attempts])

    def test_priority_pool_does_not_round_robin_when_healthy(self) -> None:
        for _ in range(5):
            result = self.gateway.handle("chat/completions", request("gpt-5.4-mini"))
            self.assertEqual(["foundry6"], [attempt.backend for attempt in result.attempts])

    def test_two_open_circuits_return_503_without_a_backend_call(self) -> None:
        self.transport.fail_once("foundry6", retry_after="120")
        self.transport.fail_once("foundry7", retry_after="60")
        first = self.gateway.handle("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(429, first.response.status)
        second = self.gateway.handle("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(503, second.response.status)
        self.assertEqual((), second.attempts)
        self.assertEqual("60", second.response.headers["Retry-After"])
        self.assertEqual(2, len(self.transport.calls))
        self.now += 60
        recovery = self.gateway.handle("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(["foundry7"], [attempt.backend for attempt in recovery.attempts])

    def test_retry_after_http_date(self) -> None:
        when = datetime.fromtimestamp(self.wall + 90, tz=timezone.utc)
        self.transport.fail_once("foundry6", retry_after=format_datetime(when, usegmt=True))
        self.gateway.handle("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(1090.0, self.gateway.blocked_until["foundry6"])

    def test_bad_retry_after_is_reported_and_uses_configured_trip_duration(self) -> None:
        self.transport.fail_once("foundry6", retry_after="not-a-date")
        with self.assertLogs("lab.routing", level="WARNING") as logs:
            self.gateway.handle("chat/completions", request("gpt-5.4-mini"))
        self.assertIn("Invalid Retry-After", logs.output[0])
        self.assertEqual(1060.0, self.gateway.blocked_until["foundry6"])

    def test_no_5xx_or_authentication_error_replay(self) -> None:
        for model, backend, deployment in (
            ("gpt-5-mini", "foundry2", "gpt-5-mini-ptu"),
            ("gpt-5.6-terra", "foundry3", "gpt-5.6-terra-ptu"),
            ("gpt-5.4-mini", "foundry6", "gpt-5.4-mini"),
        ):
            for status in (401, 403, 408, 500, 503):
                with self.subTest(model=model, status=status):
                    self.transport.fail_once(backend, deployment, status=status)
                    result = self.gateway.handle("chat/completions", request(model))
                    self.assertEqual(status, result.response.status)
                    self.assertEqual(1, len(result.attempts))
        self.assertEqual({}, self.gateway.blocked_until)

    def test_direct_route_does_not_retry_429(self) -> None:
        self.transport.fail_once("foundry1")
        result = self.gateway.handle("chat/completions", request("gpt-4.1"))
        self.assertEqual(429, result.response.status)
        self.assertEqual(1, len(result.attempts))

    def test_responses_only_and_unknown_model_are_rejected_before_transport(self) -> None:
        for model in ("gpt-5-pro", "gpt-6.2-sol"):
            with self.assertRaisesRegex(RequestError, "supports only responses"):
                self.gateway.handle("chat/completions", request(model))
        with self.assertRaisesRegex(RequestError, "Unknown model"):
            self.gateway.handle("responses", request("unlisted-model", True))
        self.assertEqual([], self.transport.calls)

    def test_invalid_request_shapes(self) -> None:
        invalid = [
            None, [], "hello", {}, {"model": 123}, {"model": ""},
            {"model": "gpt-5-nano", "messages": []},
            {"model": "gpt-5-nano", "messages": ["not an object"]},
            {**request("gpt-5-nano"), "stream": "true"},
        ]
        for body in invalid:
            with self.subTest(body=body):
                with self.assertRaises(RequestError):
                    self.gateway.handle("chat/completions", body)
        self.assertEqual([], self.transport.calls)

    def test_stateful_responses_are_not_misrouted_across_resources(self) -> None:
        for key, value in (
            ("previous_response_id", "resp_old"), ("conversation", "conv_old"),
            ("previous_response_id", None), ("store", True), ("store", "false"),
            ("background", True),
        ):
            with self.subTest(key=key, value=value):
                with self.assertRaises(RequestError):
                    self.gateway.handle("responses", {**request("gpt-5.4-mini", True), key: value})
        # The policy runs its stateless guard before alias resolution, so that code wins for an unknown alias too.
        with self.assertRaises(RequestError) as rejected:
            self.gateway.handle("responses", {**request("unlisted-model", True), "previous_response_id": "resp_old"})
        self.assertEqual("stateless_requests_only", rejected.exception.code)
        self.assertEqual([], self.transport.calls)

    def test_responses_failover_rewrites_model_and_disables_storage(self) -> None:
        self.transport.fail_once("foundry2", "gpt-5-mini-ptu")
        original = {**request("gpt-5-mini", True), "background": False}
        result = self.gateway.handle("responses", original)
        self.assertEqual(200, result.response.status)
        self.assertEqual(2, len(self.transport.calls))
        self.assertNotIn("store", original)
        for call in self.transport.calls:
            self.assertIs(call.body["store"], False)
            self.assertEqual(original["input"], call.body["input"])


class GeneratedArtifactTests(unittest.TestCase):
    def setUp(self) -> None:
        self.config = load_config()
        self.policy = ET.fromstring(policy_xml(self.config))

    def test_checked_in_generated_files_are_current(self) -> None:
        for path, expected in generated_files(self.config).items():
            with self.subTest(path=path.name):
                self.assertTrue(path.exists(), "Run python -m lab.render")
                self.assertEqual(expected, path.read_text(encoding="utf-8"))

    def test_route_matrix_matches_xml(self) -> None:
        branches = self.policy.findall("./inbound/choose/when")
        for route in self.config.routes:
            branch = next(
                item for item in branches
                if item.get("condition") == f'@((string)context.Variables["requested-model"] == "{route.model}")'
            )
            variables = {item.get("name"): item.get("value") for item in branch.findall("set-variable")}
            self.assertEqual(route.backend, variables["backend-id"])
            self.assertEqual(route.deployment, variables["primary-deployment"])
            self.assertEqual(route.fallback_deployment or route.deployment, variables["fallback-deployment"])
            self.assertEqual(
                "true" if route.strip_primary_cache_controls else "false",
                variables["strip-primary-cache-controls"],
            )
        self.assertNotIn('value="foundry5"', policy_xml(self.config))

    def test_one_bounded_retry_reselects_backend_and_replays_original_body(self) -> None:
        retry = self.policy.find("./backend/retry")
        self.assertIsNotNone(retry)
        self.assertEqual("1", retry.get("count"))
        self.assertEqual("true", retry.get("first-fast-retry"))
        self.assertIn("StatusCode == 429", retry.get("condition"))
        self.assertIn('!= "direct"', retry.get("condition"))
        self.assertIsNone(self.policy.find("./backend/base"))
        self.assertIsNotNone(retry.find("set-backend-service"))
        body_expr = retry.findtext("set-body")
        self.assertIn('Variables["original-body"]', body_expr)
        self.assertIn('"fallback-deployment"', body_expr)
        self.assertIn('"strip-primary-cache-controls"', body_expr)
        self.assertIn('Remove("prompt_cache_options")', body_expr)
        self.assertIn('Remove("prompt_cache_breakpoint")', body_expr)
        forward = retry.find("forward-request")
        self.assertEqual("true", forward.get("buffer-request-body"))
        self.assertEqual("false", forward.get("buffer-response"))
        self.assertEqual("false", forward.get("fail-on-error-status-code"))
        self.assertEqual(1, len(self.policy.findall(".//forward-request")))

    def test_inbound_auth_validation_and_credential_stripping(self) -> None:
        auth = self.policy.find("./inbound/authentication-managed-identity")
        self.assertEqual("https://cognitiveservices.azure.com", auth.get("resource"))
        self.assertEqual("false", auth.get("ignore-error"))
        validation = self.policy.find("./inbound/validate-content")
        self.assertEqual(str(self.config.max_request_bytes), validation.get("max-size"))
        self.assertEqual("prevent", validation.get("size-exceeded-action"))
        removed = {item.get("name") for item in self.policy.findall("./inbound/set-header") if item.get("exists-action") == "delete"}
        self.assertEqual({"api-key", "Ocp-Apim-Subscription-Key"}, removed)
        rewrite = self.policy.find("./inbound/rewrite-uri")
        self.assertEqual("false", rewrite.get("copy-unmatched-params"))
        guards = [item.find("when").get("condition") for item in self.policy.findall("./inbound/choose")]
        stateless = next(index for index, condition in enumerate(guards) if "previous_response_id" in condition)
        routing = next(index for index, condition in enumerate(guards) if "requested-model" in condition)
        self.assertLess(stateless, routing, "lab.routing.Gateway.validate mirrors this inbound guard order")

    def test_openapi_operation_ids_match_policy(self) -> None:
        document = openapi_document(self.config)
        self.assertEqual({"/chat/completions", "/responses"}, set(document["paths"]))
        self.assertEqual("responses", document["paths"]["/responses"]["post"]["operationId"])
        self.assertEqual("chat-completions", document["paths"]["/chat/completions"]["post"]["operationId"])
        self.assertEqual(["model", "messages"], document["components"]["schemas"]["ChatRequest"]["required"])
        self.assertEqual(["model", "input"], document["components"]["schemas"]["ResponsesRequest"]["required"])


if __name__ == "__main__":
    unittest.main()
