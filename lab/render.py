"""Generate the APIM policy XML and OpenAPI 3.0.3 contract from config/routes.json."""

from __future__ import annotations

import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path

from .config import ROOT, Config, load_config


def element(parent: ET.Element, tag: str, **attributes: str) -> ET.Element:
    return ET.SubElement(parent, tag, {key.replace("_", "-"): value for key, value in attributes.items()})


def reject(parent: ET.Element, condition: str, message: str, code: str, status: int = 400) -> None:
    branch = element(element(parent, "choose"), "when", condition=condition)
    error_response(branch, message, code, status)


def error_response(parent: ET.Element, message: str, code: str, status: int = 400) -> None:
    response = element(parent, "return-response")
    element(response, "set-status", code=str(status), reason="Request rejected")
    element(element(response, "set-header", name="Content-Type", exists_action="override"), "value").text = "application/json"
    element(response, "set-body").text = json.dumps({"error": {"code": code, "message": message}})


def policy_xml(config: Config) -> str:
    root = ET.Element("policies")
    inbound = element(root, "inbound")
    element(inbound, "base")
    reject(
        inbound,
        '@(context.Request.Headers.GetValueOrDefault("Content-Type", "").Split(\';\')[0].Trim().ToLowerInvariant() != "application/json")',
        "Content-Type must be application/json.", "unsupported_media_type", 415,
    )
    validation = element(
        inbound, "validate-content", unspecified_content_type_action="prevent",
        max_size=str(config.max_request_bytes), size_exceeded_action="prevent",
        errors_variable_name="request-validation-errors",
    )
    element(validation, "content", type="application/json", validate_as="json", action="prevent")
    element(inbound, "set-variable", name="original-body", value="@(context.Request.Body.As<string>(preserveContent: true))")
    element(inbound, "set-variable", name="requested-model", value='@(context.Request.Body.As<JObject>(preserveContent: true).Value<string>("model"))')
    element(
        inbound, "set-variable", name="operation",
        value='@(context.Operation.Id == "responses" ? "responses" : "chat/completions")',
    )
    reject(
        inbound,
        '''@{
    if ((string)context.Variables["operation"] != "responses") { return false; }
    var body = JObject.Parse((string)context.Variables["original-body"]);
    return body.Property("previous_response_id") != null
        || body.Property("conversation") != null
        || (body.Property("store") != null && body.Value<bool>("store"))
        || (body.Property("background") != null && body.Value<bool>("background"));
}''',
        "Responses must be stateless: no conversation/previous_response_id; store and background must be false.",
        "stateless_requests_only",
    )
    routes = element(inbound, "choose")
    for route in config.routes:
        branch = element(routes, "when", condition=f'@((string)context.Variables["requested-model"] == "{route.model}")')
        if len(route.operations) != 2:
            supported = " || ".join(f'(string)context.Variables["operation"] == "{op}"' for op in route.operations)
            reject(
                branch,
                f"@(!({supported}))",
                f"{route.model} supports only {', '.join(route.operations)} in this gateway.",
                "unsupported_operation",
            )
        for name, value in (
            ("route-mode", route.mode),
            ("backend-id", route.backend),
            ("primary-deployment", route.deployment),
            ("fallback-deployment", route.fallback_deployment or route.deployment),
            ("strip-primary-cache-controls", "true" if route.strip_primary_cache_controls else "false"),
        ):
            element(branch, "set-variable", name=name, value=value)
    error_response(element(routes, "otherwise"), "Unknown model alias.", "unknown_model")
    for header in ("api-key", "Ocp-Apim-Subscription-Key"):
        element(inbound, "set-header", name=header, exists_action="delete")
    element(inbound, "set-query-parameter", name="subscription-key", exists_action="delete")
    element(inbound, "authentication-managed-identity", resource="https://cognitiveservices.azure.com", ignore_error="false")
    element(
        inbound, "rewrite-uri",
        template='@("/" + (string)context.Variables["operation"])',
        copy_unmatched_params="false",
    )

    backend = element(root, "backend")
    retry = element(
        backend, "retry",
        condition='@((string)context.Variables["route-mode"] != "direct" && context.Response != null && context.Response.StatusCode == 429)',
        count="1", interval="1", first_fast_retry="true",
    )
    element(retry, "set-variable", name="attempt", value='@(context.Variables.GetValueOrDefault<int>("attempt", 0) + 1)')
    element(retry, "set-backend-service", backend_id='@((string)context.Variables["backend-id"])')
    element(retry, "set-body").text = '''@{
    var body = JObject.Parse((string)context.Variables["original-body"]);
    var fallback = (string)context.Variables["route-mode"] == "deployment"
        && (int)context.Variables["attempt"] == 2;
    body["model"] = (string)context.Variables[fallback ? "fallback-deployment" : "primary-deployment"];
    if ((string)context.Variables["operation"] == "responses") { body["store"] = false; }
    if ((string)context.Variables["strip-primary-cache-controls"] == "true" && !fallback) {
        body.Remove("prompt_cache_options");
        var container = (body["input"] ?? body["messages"]) as JArray;
        if (container != null) {
            foreach (var msg in container) {
                var content = (msg as JObject)?["content"] as JArray;
                if (content != null) {
                    foreach (var part in content) {
                        (part as JObject)?.Remove("prompt_cache_breakpoint");
                    }
                }
            }
        }
    }
    return body.ToString(Newtonsoft.Json.Formatting.None);
}'''
    element(
        retry, "forward-request", timeout="240", buffer_request_body="true",
        buffer_response="false", fail_on_error_status_code="false",
    )
    for section in ("outbound", "on-error"):
        parent = element(root, section)
        element(parent, "base")
        element(element(parent, "set-header", name="x-request-id", exists_action="override"), "value").text = "@(context.RequestId.ToString())"
    ET.indent(root, space="  ")
    return (
        '<!-- Generated by python -m lab.render; edit config/routes.json or lab/render.py. -->\n'
        + ET.tostring(root, encoding="unicode") + "\n"
    )


def openapi_document(config: Config) -> dict[str, object]:
    common: dict[str, object] = {
        "model": {"type": "string", "minLength": 1, "description": "Public routing alias, not a resource URL."},
        "stream": {"type": "boolean", "default": False},
    }
    schemas = {
        "ChatRequest": {
            "type": "object", "required": ["model", "messages"], "additionalProperties": True,
            "properties": {
                **common,
                "messages": {"type": "array", "minItems": 1, "items": {"type": "object", "additionalProperties": True}},
            },
        },
        "ResponsesRequest": {
            "type": "object", "required": ["model", "input"], "additionalProperties": True,
            "properties": {
                **common,
                "input": {"oneOf": [{"type": "string"}, {"type": "array", "items": {}}]},
                "store": {"type": "boolean", "enum": [False], "default": False},
                "background": {"type": "boolean", "enum": [False], "default": False},
            },
        },
    }
    paths: dict[str, object] = {}
    for operation, schema in (("chat/completions", "ChatRequest"), ("responses", "ResponsesRequest")):
        paths[f"/{operation}"] = {
            "post": {
                "operationId": "responses" if operation == "responses" else "chat-completions",
                "summary": f"Route stateless {operation} by public model alias",
                "description": "Enabled aliases: " + ", ".join(route.model for route in config.routes if operation in route.operations),
                "requestBody": {
                    "required": True,
                    "content": {"application/json": {"schema": {"$ref": f"#/components/schemas/{schema}"}}},
                },
                "responses": {
                    "200": {"description": "Backend JSON or unbuffered SSE response.", "content": {
                        "application/json": {"schema": {"type": "object"}},
                        "text/event-stream": {"schema": {"type": "string"}},
                    }},
                    "400": {"description": "Invalid, oversized, unsupported, or stateful request."},
                    "401": {"description": "APIM subscription authorization failed."},
                    "415": {"description": "Unsupported content type."},
                    "429": {"description": "Backend throttled after the bounded attempt budget."},
                    "503": {"description": "All members of the backend pool are unavailable."},
                    "default": {"description": "Other backend or gateway errors; no automatic 5xx replay."},
                },
            },
        }
    return {
        "openapi": "3.0.3",
        "info": {
            "title": "Heterogeneous Multi-Model Routing Gateway",
            "version": "1.0.0",
            "description": "Declarative Azure API Management inference contract for heterogeneous Microsoft Foundry & classic Azure OpenAI models.",
        },
        "paths": paths,
        "security": [{"apimSubscription": []}],
        "components": {
            "securitySchemes": {"apimSubscription": {"type": "apiKey", "in": "header", "name": "Ocp-Apim-Subscription-Key"}},
            "schemas": schemas,
        },
    }


def generated_files(config: Config) -> dict[Path, str]:
    return {
        ROOT / "policies" / "policy.xml": policy_xml(config),
        ROOT / "openapi.json": json.dumps(openapi_document(config), indent=2) + "\n",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Fail if generated files are missing or stale; do not write.")
    args = parser.parse_args()
    stale: list[str] = []
    for path, content in generated_files(load_config()).items():
        if args.check:
            if not path.exists() or path.read_text(encoding="utf-8") != content:
                stale.append(str(path.relative_to(ROOT)))
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8", newline="\n")
            print(f"Generated {path.relative_to(ROOT)}")
    if stale:
        parser.exit(1, "Stale generated files: " + ", ".join(stale) + ". Run python -m lab.render.\n")
    if args.check:
        print("APIM policy and OpenAPI contract match the route catalog.")


if __name__ == "__main__":
    main()
