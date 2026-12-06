"""Synthetic model responses and explicit fault injection; never makes external HTTP calls."""

from __future__ import annotations

import time
from collections import deque
from copy import deepcopy
from dataclasses import dataclass

from .routing import Response


@dataclass(frozen=True)
class Call:
    backend: str
    deployment: str
    operation: str
    body: dict[str, object]


class MockTransport:
    def __init__(self) -> None:
        self.calls: list[Call] = []
        self.faults: dict[tuple[str, str | None], deque[Response]] = {}

    def fail_once(
        self, backend: str, deployment: str | None = None, status: int = 429, retry_after: str = "60"
    ) -> None:
        fault = Response(
            status,
            {"error": {"code": "simulated_failure", "message": f"Injected HTTP {status}; no model was called."}},
            {"Retry-After": retry_after} if status == 429 else {},
        )
        self.faults.setdefault((backend, deployment), deque()).append(fault)

    def __call__(self, backend: str, deployment: str, operation: str, body: dict[str, object]) -> Response:
        self.calls.append(Call(backend, deployment, operation, deepcopy(body)))
        for key in ((backend, deployment), (backend, None)):
            queue = self.faults.get(key)
            if queue:
                return queue.popleft()
        message = f"SIMULATED response from {backend}, deployment {deployment}. No Azure/model call was made."
        if operation == "responses":
            return Response(200, {
                "id": f"resp_local_{len(self.calls)}",
                "object": "response",
                "created_at": int(time.time()),
                "model": deployment,
                "status": "completed",
                "output": [{
                    "id": f"msg_local_{len(self.calls)}",
                    "type": "message",
                    "role": "assistant",
                    "status": "completed",
                    "content": [{"type": "output_text", "text": message, "annotations": []}],
                }],
            })
        return Response(200, {
            "id": f"chatcmpl_local_{len(self.calls)}",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": deployment,
            "choices": [{"index": 0, "message": {"role": "assistant", "content": message}, "finish_reason": "stop"}],
        })
