"""Loopback-only HTTP demonstration with synthetic JSON/SSE, never real inference."""

from __future__ import annotations

import argparse
import json
import logging
import socket
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlsplit

from .config import Config, load_config
from .mock import MockTransport
from .routing import Gateway, Outcome, RequestError

LOGGER = logging.getLogger(__name__)


def reject_constant(value: str) -> object:
    raise RequestError(f"Non-finite JSON number is not allowed: {value}")


def sse_bytes(operation: str, outcome: Outcome) -> bytes:
    final = outcome.attempts[-1]
    text = f"SIMULATED response from {final.backend}, deployment {final.deployment}. No Azure/model call was made."
    if operation == "responses":
        events = [
            ("response.created", {"type": "response.created", "sequence_number": 0, "response": {**outcome.response.body, "status": "in_progress", "output": []}}),
            ("response.output_text.delta", {"type": "response.output_text.delta", "sequence_number": 1, "item_id": "msg_local_stream", "output_index": 0, "content_index": 0, "delta": text}),
            ("response.completed", {"type": "response.completed", "sequence_number": 2, "response": outcome.response.body}),
        ]
        return "".join(f"event: {name}\ndata: {json.dumps(body)}\n\n" for name, body in events).encode("utf-8")
    common = {
        "id": outcome.response.body["id"], "object": "chat.completion.chunk",
        "created": outcome.response.body["created"], "model": final.deployment,
    }
    chunks = [
        {**common, "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}]},
        {**common, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
    ]
    return ("".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n").encode("utf-8")


def create_server(port: int = 8080, config: Config | None = None, transport: MockTransport | None = None) -> HTTPServer:
    settings = config if config is not None else load_config()
    mock = transport if transport is not None else MockTransport()
    gateway = Gateway(settings, mock)
    prefix = f"/{settings.api_path}/"

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "HeterogeneousModelRoutingLab/1.0"

        def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
            LOGGER.info("Local HTTP request completed: status=%s", code)

        def send_bytes(self, status: int, body: bytes, content_type: str, headers: dict[str, str] | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            self.send_header("x-lab-simulation", "true")
            for key, value in (headers or {}).items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(body)
            self.wfile.flush()
            try:
                self.connection.shutdown(socket.SHUT_WR)
            except OSError:
                pass
            self.close_connection = True

        def send_json(self, status: int, body: dict[str, object], headers: dict[str, str] | None = None) -> None:
            self.send_bytes(status, json.dumps(body).encode("utf-8"), "application/json", headers)

        def do_GET(self) -> None:
            if self.path == "/healthz":
                self.send_json(200, {"status": "ok", "mode": "offline-simulation"})
            else:
                self.send_json(404, {"error": {"code": "not_found", "message": "Only /healthz and the POST inference operations are exposed."}})

        def do_POST(self) -> None:
            body_read = False
            try:
                path = urlsplit(self.path).path
                if not path.startswith(prefix):
                    raise RequestError("Unknown API path.", 404, "not_found")
                operation = path[len(prefix):]
                if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
                    raise RequestError("Content-Type must be application/json.", 415, "unsupported_media_type")
                if self.headers.get("Transfer-Encoding") is not None:
                    raise RequestError("The offline server requires Content-Length, not chunked request bodies.")
                raw_length = self.headers.get("Content-Length", "")
                if not raw_length.isdigit():
                    raise RequestError("A valid Content-Length header is required.")
                length = int(raw_length)
                if length < 1 or length > settings.max_request_bytes:
                    raise RequestError("Request body is empty or exceeds the configured byte limit.")
                raw = self.rfile.read(length)
                body_read = True
                if len(raw) != length:
                    raise RequestError("Request body ended before Content-Length.")
                try:
                    body = json.loads(raw.decode("utf-8"), parse_constant=reject_constant)
                except (UnicodeDecodeError, json.JSONDecodeError) as error:
                    raise RequestError("Request body is not valid UTF-8 JSON.") from error
                outcome = gateway.handle(operation, body)
                headers = {
                    **outcome.response.headers,
                    "x-lab-attempts": str(len(outcome.attempts)),
                    "x-lab-backend": outcome.attempts[-1].backend if outcome.attempts else "none",
                    "x-lab-deployment": outcome.attempts[-1].deployment if outcome.attempts else "none",
                }
                if isinstance(body, dict) and body.get("stream") is True and outcome.response.status == 200:
                    self.send_bytes(200, sse_bytes(operation, outcome), "text/event-stream", headers)
                else:
                    self.send_json(outcome.response.status, outcome.response.body, headers)
            except RequestError as error:
                if not body_read:
                    raw_len = self.headers.get("Content-Length", "")
                    if raw_len.isdigit() and 0 < int(raw_len) <= settings.max_request_bytes + 4096:
                        try:
                            self.rfile.read(int(raw_len))
                        except OSError:
                            pass
                LOGGER.warning("Rejected local request: %s", error.code)
                self.send_json(error.status, error.body())

    return HTTPServer(("127.0.0.1", port), Handler)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument(
        "--fail-once", action="append", default=[], metavar="BACKEND[/DEPLOYMENT]:STATUS",
        help="Inject one synthetic failure, e.g. foundry6:429 or foundry3/gpt-5.6-terra-ptu:429.",
    )
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("--port must be 0..65535")
    config = load_config()
    mock = MockTransport()
    for fault in args.fail_once:
        target, separator, code = fault.rpartition(":")
        backend, _, deployment = target.partition("/")
        if not separator or not code.isdigit() or not 400 <= int(code) <= 599:
            parser.error(f"Invalid fault syntax: {fault}")
        if backend not in {resource.id for resource in config.serving_resources}:
            parser.error(f"Unknown serving backend: {backend}")
        if deployment and deployment not in config.required_deployments(backend):
            parser.error(f"Unknown deployment on {backend}: {deployment}")
        mock.fail_once(backend, deployment or None, int(code))
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    with create_server(args.port, config, mock) as server:
        print(f"OFFLINE ONLY: http://127.0.0.1:{server.server_port}/{config.api_path}/", flush=True)
        print("No authentication or Azure calls. Synthetic responses only. Press Ctrl+C to stop.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped the local demonstration.")


if __name__ == "__main__":
    main()
