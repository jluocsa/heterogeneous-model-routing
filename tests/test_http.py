from __future__ import annotations

import json
import threading
import unittest
from http.client import HTTPConnection

from lab.config import load_config
from lab.demo import request
from lab.mock import MockTransport
from lab.server import create_server


class HttpTests(unittest.TestCase):
    def setUp(self) -> None:
        self.config = load_config()
        self.transport = MockTransport()
        self.server = create_server(0, self.config, self.transport)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.assertFalse(self.thread.is_alive())

    def exchange(self, method: str, path: str, body: bytes | None = None, content_type: str = "application/json"):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            connection.request(method, path, body=body, headers={"Content-Type": content_type})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def post(self, operation: str, body: object):
        return self.exchange("POST", f"/{self.config.api_path}/{operation}", json.dumps(body).encode("utf-8"))

    def test_server_is_loopback_only_and_healthy(self) -> None:
        self.assertEqual("127.0.0.1", self.server.server_address[0])
        status, headers, body = self.exchange("GET", "/healthz")
        self.assertEqual(200, status)
        self.assertEqual("offline-simulation", json.loads(body)["mode"])
        self.assertEqual("true", headers["x-lab-simulation"])

    def test_json_response_and_real_http_failover(self) -> None:
        self.transport.fail_once("foundry6")
        status, headers, body = self.post("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(200, status)
        self.assertEqual("2", headers["x-lab-attempts"])
        self.assertEqual("foundry7", headers["x-lab-backend"])
        self.assertIn("SIMULATED", json.loads(body)["choices"][0]["message"]["content"])
        status, headers, _ = self.post("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(200, status)
        self.assertEqual("1", headers["x-lab-attempts"])
        self.assertEqual("foundry7", headers["x-lab-backend"])

    def test_chat_sse_after_deployment_failover(self) -> None:
        self.transport.fail_once("foundry2", "gpt-5-mini-ptu")
        status, headers, body = self.post("chat/completions", {**request("gpt-5-mini"), "stream": True})
        self.assertEqual(200, status)
        self.assertEqual("text/event-stream", headers["Content-Type"])
        self.assertIn(b'"model": "gpt-5-mini-tpm"', body)
        self.assertTrue(body.endswith(b"data: [DONE]\n\n"))
        self.assertEqual("2", headers["x-lab-attempts"])
        self.assertEqual("gpt-5-mini-tpm", headers["x-lab-deployment"])

    def test_gpt56_http_spillover_rewrites_cache_controls_per_sku(self) -> None:
        self.transport.fail_once("foundry3", "gpt-5.6-terra-ptu")
        payload = {
            "model": "gpt-5.6-terra",
            "prompt_cache_key": "app:doc:v1:shard-0",
            "prompt_cache_options": {"mode": "explicit", "ttl": "30m"},
            "input": [{
                "role": "developer",
                "content": [{"type": "input_text", "text": "T0 prefix", "prompt_cache_breakpoint": {"mode": "explicit"}}],
            }],
        }
        status, headers, _ = self.post("responses", payload)
        self.assertEqual(200, status)
        self.assertEqual("2", headers["x-lab-attempts"])
        self.assertEqual("gpt-5.6-terra-std", headers["x-lab-deployment"])
        self.assertNotIn("prompt_cache_options", self.transport.calls[0].body)
        self.assertIn("prompt_cache_options", self.transport.calls[1].body)

    def test_responses_json_and_sse_for_gpt62_sol_and_gpt5_pro(self) -> None:
        for model in ("gpt-6.2-sol", "gpt-5-pro"):
            with self.subTest(model=model):
                status, _, body = self.post("responses", request(model, True))
                self.assertEqual(200, status)
                self.assertEqual("response", json.loads(body)["object"])
                status, headers, body = self.post("responses", {**request(model, True), "stream": True})
                self.assertEqual(200, status)
                self.assertEqual("text/event-stream", headers["Content-Type"])
                self.assertIn(b"event: response.output_text.delta", body)
                self.assertIn(b"event: response.completed", body)
                self.assertNotIn(b"[DONE]", body)

    def test_validation_failures_do_not_reach_backends(self) -> None:
        cases = [
            ("chat/completions", request("gpt-6.2-sol")),
            ("chat/completions", request("gpt-5-pro")),
            ("chat/completions", request("not-a-model")),
            ("responses", {**request("gpt-6.2-sol", True), "previous_response_id": "resp_old"}),
            ("responses", {**request("gpt-5-pro", True), "input": 123}),
            ("chat/completions", []),
        ]
        for operation, body in cases:
            with self.subTest(operation=operation, body=body):
                status, _, response = self.post(operation, body)
                self.assertEqual(400, status)
                self.assertIn("error", json.loads(response))
        self.assertEqual([], self.transport.calls)

    def test_invalid_json_content_type_and_non_finite_numbers(self) -> None:
        path = f"/{self.config.api_path}/chat/completions"
        for body in (b"{", b"\xff", b'{"model":"gpt-5-nano","extra":NaN}'):
            with self.subTest(body=body):
                status, _, _ = self.exchange("POST", path, body)
                self.assertEqual(400, status)
        status, _, _ = self.exchange("POST", path, b"hello", "text/plain")
        self.assertEqual(415, status)
        self.assertEqual([], self.transport.calls)

    def test_exact_request_byte_limit(self) -> None:
        path = f"/{self.config.api_path}/chat/completions"
        body = request("gpt-5-nano")
        body["padding"] = ""
        encoded = json.dumps(body).encode("utf-8")
        body["padding"] = "a" * (self.config.max_request_bytes - len(encoded))
        at_limit = json.dumps(body).encode("utf-8")
        self.assertEqual(self.config.max_request_bytes, len(at_limit))
        self.assertEqual(200, self.exchange("POST", path, at_limit)[0])
        body["padding"] += "a"
        above_limit = json.dumps(body).encode("utf-8")
        self.assertEqual(self.config.max_request_bytes + 1, len(above_limit))
        self.assertEqual(400, self.exchange("POST", path, above_limit)[0])
        self.assertEqual(1, len(self.transport.calls))

    def test_unknown_path_and_operation(self) -> None:
        self.assertEqual(404, self.exchange("GET", "/not-here")[0])
        self.assertEqual(404, self.exchange("POST", "/not-here", b"{}")[0])
        self.assertEqual(404, self.post("embeddings", request("gpt-5-nano"))[0])

    def test_final_streaming_error_is_json_not_a_successful_stream(self) -> None:
        self.transport.fail_once("foundry6")
        self.transport.fail_once("foundry7")
        status, headers, body = self.post("chat/completions", {**request("gpt-5.4-mini"), "stream": True})
        self.assertEqual(429, status)
        self.assertEqual("application/json", headers["Content-Type"])
        self.assertEqual("60", headers["Retry-After"])
        self.assertIn("error", json.loads(body))
        status, headers, body = self.post("chat/completions", request("gpt-5.4-mini"))
        self.assertEqual(503, status)
        self.assertEqual("0", headers["x-lab-attempts"])
        self.assertEqual("none", headers["x-lab-backend"])


if __name__ == "__main__":
    unittest.main()
