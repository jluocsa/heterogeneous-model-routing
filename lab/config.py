"""Validated, shared configuration for APIM policy generation and offline simulation."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = ROOT / "config" / "routes.json"
OPERATIONS = ("chat/completions", "responses")
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}\Z")
Mode = Literal["direct", "deployment", "pool"]


class ConfigurationError(ValueError):
    pass


def object_value(value: object, label: str) -> dict[str, object]:
    if not isinstance(value, dict) or not all(isinstance(key, str) for key in value):
        raise ConfigurationError(f"{label} must be a JSON object")
    return dict(value)


def text(value: object, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ConfigurationError(f"{label} must be a non-empty string")
    return value


def identifier(value: object, label: str) -> str:
    result = text(value, label)
    if not IDENTIFIER.fullmatch(result):
        raise ConfigurationError(f"{label} must be a safe model/deployment identifier")
    return result


def array(value: object, label: str) -> list[object]:
    if not isinstance(value, list) or not value:
        raise ConfigurationError(f"{label} must be a non-empty array")
    return value


@dataclass(frozen=True)
class Resource:
    id: str
    region: str
    kind: str
    serving: bool
    discovers: str | None


@dataclass(frozen=True)
class Member:
    backend: str
    priority: int


@dataclass(frozen=True)
class Route:
    model: str
    tier: str
    mode: Mode
    backend: str
    deployment: str
    fallback_deployment: str | None
    strip_primary_cache_controls: bool
    operations: tuple[str, ...]


@dataclass(frozen=True)
class Config:
    api_id: str
    api_path: str
    max_request_bytes: int
    resources: tuple[Resource, ...]
    pool_id: str
    trip_seconds: int
    members: tuple[Member, ...]
    routes: tuple[Route, ...]

    @property
    def serving_resources(self) -> tuple[Resource, ...]:
        return tuple(resource for resource in self.resources if resource.serving)

    def required_deployments(self, backend: str) -> tuple[str, ...]:
        names: set[str] = set()
        for route in self.routes:
            targets = (
                tuple(member.backend for member in self.members)
                if route.mode == "pool"
                else (route.backend,)
            )
            if backend in targets:
                names.add(route.deployment)
                if route.fallback_deployment:
                    names.add(route.fallback_deployment)
        return tuple(sorted(names))


def load_config(path: Path = CONFIG_PATH) -> Config:
    return parse_config(json.loads(path.read_text(encoding="utf-8")))


def parse_config(raw: object) -> Config:
    data = object_value(raw, "configuration")
    api = object_value(data.get("api"), "api")
    api_path = text(api.get("path"), "api.path")
    if any(not IDENTIFIER.fullmatch(part) for part in api_path.split("/")):
        raise ConfigurationError("api.path must contain safe, relative path segments")
    max_bytes = api.get("max_request_bytes")
    if type(max_bytes) is not int or not 1 <= max_bytes <= 102400:
        raise ConfigurationError("api.max_request_bytes must be 1..102400")

    resources: list[Resource] = []
    for item in array(data.get("resources"), "resources"):
        row = object_value(item, "resource")
        serving = row.get("serving")
        if type(serving) is not bool:
            raise ConfigurationError("resource.serving must be a boolean")
        kind = text(row.get("kind"), "resource.kind")
        if kind not in ("AIServices", "OpenAI"):
            raise ConfigurationError(f"Unsupported account kind: {kind}")
        discovers = row.get("discovers")
        resources.append(Resource(
            identifier(row.get("id"), "resource.id"),
            identifier(row.get("region"), "resource.region"),
            kind,
            serving,
            identifier(discovers, "resource.discovers") if discovers is not None else None,
        ))
    ids = {resource.id for resource in resources}
    if len(ids) != len(resources):
        raise ConfigurationError("Resource IDs must be unique")
    serving_ids = {resource.id for resource in resources if resource.serving}
    for resource in resources:
        if resource.discovers and (resource.serving or resource.discovers not in serving_ids):
            raise ConfigurationError("Discovery-only resources must reference a serving account")

    pool = object_value(data.get("pool"), "pool")
    pool_id = identifier(pool.get("id"), "pool.id")
    if pool_id in ids:
        raise ConfigurationError("Pool ID must differ from all resource IDs")
    trip = pool.get("trip_seconds")
    if type(trip) is not int or not 1 <= trip <= 86400:
        raise ConfigurationError("pool.trip_seconds must be 1..86400")
    members: list[Member] = []
    for item in array(pool.get("members"), "pool.members"):
        row = object_value(item, "pool member")
        backend = identifier(row.get("backend"), "pool member.backend")
        priority = row.get("priority")
        if backend not in serving_ids:
            raise ConfigurationError(f"Pool member is not a serving account: {backend}")
        if type(priority) is not int or priority < 1:
            raise ConfigurationError("Pool member priority must be a positive integer")
        members.append(Member(backend, priority))
    if len(members) != 2 or len({member.backend for member in members}) != 2:
        raise ConfigurationError("This two-attempt gateway requires two distinct pool members")
    if len({member.priority for member in members}) != 2:
        raise ConfigurationError("This gateway models one backend per priority, not weighted balancing")

    routes: list[Route] = []
    pool_members = {member.backend for member in members}
    for item in array(data.get("routes"), "routes"):
        row = object_value(item, "route")
        mode = row.get("mode")
        if mode not in ("direct", "deployment", "pool"):
            raise ConfigurationError(f"Unsupported routing mode: {mode}")
        backend = identifier(row.get("backend"), "route.backend")
        if (mode == "pool" and backend != pool_id) or (
            mode != "pool" and backend not in serving_ids
        ):
            raise ConfigurationError(f"Invalid backend for {mode} routing: {backend}")
        if mode != "pool" and backend in pool_members:
            raise ConfigurationError("Circuit-protected pool members cannot also be direct targets")
        fallback = row.get("fallback_deployment")
        if (mode == "deployment") != (fallback is not None):
            raise ConfigurationError("Only deployment mode requires a fallback_deployment")
        deployment = identifier(row.get("deployment"), "route.deployment")
        fallback_name = identifier(fallback, "route.fallback_deployment") if fallback is not None else None
        if fallback_name == deployment:
            raise ConfigurationError("Primary and fallback deployments must differ")
        strip_cache = row.get("strip_primary_cache_controls", False)
        if type(strip_cache) is not bool:
            raise ConfigurationError("route.strip_primary_cache_controls must be a boolean")
        tier = identifier(row.get("tier", "general"), "route.tier")
        operations = tuple(text(op, "route operation") for op in array(row.get("operations"), "route.operations"))
        if len(set(operations)) != len(operations) or any(op not in OPERATIONS for op in operations):
            raise ConfigurationError("Route operations must be unique supported operations")
        routes.append(Route(
            identifier(row.get("model"), "route.model"),
            tier,
            mode,
            backend,
            deployment,
            fallback_name,
            strip_cache,
            operations,
        ))
    if len({route.model for route in routes}) != len(routes):
        raise ConfigurationError("Public model aliases must be unique")
    return Config(
        identifier(api.get("id"), "api.id"), api_path, max_bytes,
        tuple(resources), pool_id, trip,
        tuple(sorted(members, key=lambda member: member.priority)), tuple(routes),
    )
