import asyncio
import json
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.runtime.errors import ModelError
from app.runtime.token_budget import context_tokens
from app.runtime.schemas import (
    ChatMessage,
    ModelConnection,
    ModelInput,
    ModelResult,
    ModelTestResult,
    Usage,
    ModelToolCall,
    ToolCallBatch,
    ToolDefinition,
)


def resolve_endpoint(settings: Settings, connection: ModelConnection | None = None) -> tuple[str, str, str]:
    """返回 (base_url, api_key, provider)。显式连接优先于服务端环境配置。"""
    if connection is not None:
        return connection.baseUrl.rstrip("/"), connection.apiKey, connection.protocol
    return (
        settings.deepseek_base_url.rstrip("/"),
        settings.deepseek_api_key.get_secret_value(),
        settings.effective_model_provider,
    )


def validate_model(value: ModelInput, settings: Settings, connection: ModelConnection | None = None) -> None:
    if connection is not None:
        # 连接来自模型管理，模型标识由服务端配置决定，不再套用环境变量允许列表。
        if value.model != connection.model:
            raise ModelError("INVALID_REQUEST", "模型与连接配置不一致", 400)
        if not connection.apiKey.strip():
            raise ModelError("MODEL_NOT_CONFIGURED", "模型服务未配置", 503)
        return
    allowed = {settings.deepseek_model} | {
        name.strip() for name in settings.deepseek_allowed_models.split(",") if name.strip()
    }
    if value.model not in allowed:
        raise ModelError("INVALID_REQUEST", "模型不在服务端允许列表内", 400)
    if not settings.deepseek_api_key.get_secret_value().strip():
        raise ModelError("MODEL_NOT_CONFIGURED", "模型服务未配置", 503)


def estimate_input(messages: list[ChatMessage], model: str = "") -> int:
    return context_tokens([m.model_dump() for m in messages], model=model)


def check_budget(messages: list[ChatMessage], max_tokens: int, settings: Settings, model: str = "") -> None:
    if estimate_input(messages, model) + max_tokens > settings.context_token_limit:
        raise ModelError("INVALID_REQUEST", "上下文需要整理后再发送（预算不足）", 400)


@asynccontextmanager
async def model_client(client: httpx.AsyncClient | None, *, trust_env: bool = True):
    if client is not None:
        yield client
    else:
        # 强制走 IPv4：本机到 api.siliconflow.cn 的 IPv6 链路在 TLS 握手阶段会被对端重置，
        # 而 async 客户端（anyio）只在 TCP 建连时选路，一旦落到 IPv6 就整条请求失败，
        # 不会像同步客户端那样回落到 IPv4。绑定 0.0.0.0 让 socket 只能是 IPv4。
        transport = httpx.AsyncHTTPTransport(local_address="0.0.0.0", trust_env=trust_env)
        async with httpx.AsyncClient(follow_redirects=False, transport=transport) as owned:
            yield owned


def check_status(response: httpx.Response) -> None:
    if response.status_code == 402:
        raise ModelError("MODEL_QUOTA_EXCEEDED", "模型账号余额不足，请联系维护者", 503)
    if response.status_code == 429:
        raise ModelError("MODEL_RATE_LIMITED", "模型服务限流，请稍后重试", 503, True)
    if response.status_code in (401, 403):
        raise ModelError("MODEL_AUTH_FAILED", "模型服务凭证无效，请联系维护者", 502)
    if response.status_code >= 400:
        raise ModelError("MODEL_UNAVAILABLE", "模型服务请求失败", 502, response.status_code >= 500)


def usage_from(data: dict) -> Usage | None:
    value = data.get("usage")
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError("invalid usage")
    return Usage(promptTokens=value["prompt_tokens"], completionTokens=value["completion_tokens"], totalTokens=value["total_tokens"])


def check_finish(reason: str) -> None:
    if reason == "content_filter":
        raise ModelError("MODEL_OUTPUT_REJECTED", "模型拒绝了本次输出", 502)
    if reason not in ("stop", "length"):
        raise ModelError("MODEL_UNAVAILABLE", "模型未正常完成；当前请求未授权工具调用", 502)


def payload(value: ModelInput, stream: bool, settings: Settings, provider: str | None = None) -> dict:
    active_provider = provider or settings.effective_model_provider
    body = value.model_dump()
    body["messages"] = [m.model_dump() for m in value.messages]
    # 本周固定为非思考文本模式，temperature 生效且不暴露 reasoning_content。
    body["stream"] = stream
    if active_provider == "siliconflow":
        body["enable_thinking"] = False
    elif active_provider == "deepseek":
        body["thinking"] = {"type": "disabled"}
    if stream:
        body["stream_options"] = {"include_usage": True}
    return body


async def stream_model(value: ModelInput, *, settings: Settings, client: httpx.AsyncClient | None = None,
                       tools: list[ToolDefinition] | None = None, messages: list[dict] | None = None,
                       connection: ModelConnection | None = None, tool_choice=None) -> AsyncIterator[str | ModelResult | ToolCallBatch]:
    validate_model(value, settings, connection)
    if context_tokens(messages if messages is not None else [m.model_dump() for m in value.messages], tools or (), value.model) + value.max_tokens > settings.context_token_limit:
        raise ModelError("INVALID_REQUEST", "上下文需要整理后再发送（预算不足）", 400)
    base_url, api_key, provider = resolve_endpoint(settings, connection)
    content: list[str] = []
    reasoning_chars = 0
    reason = None
    usage = None
    done = False
    calls: dict[int, dict] = {}
    body = payload(value, True, settings, provider)
    if tools:
        body["tools"] = [{"type": "function", "function": {
            "name": tool.name, "description": tool.description, "parameters": tool.parameters,
        }} for tool in tools]
        body["tool_choice"] = tool_choice or "auto"
    if messages is not None:
        body["messages"] = messages
    try:
        async with asyncio.timeout(settings.model_timeout):
            async with model_client(client, trust_env=settings.model_trust_env) as http_client:
                async with http_client.stream(
                    "POST", base_url + "/chat/completions",
                    headers={"Authorization": "Bearer " + api_key},
                    json=body, timeout=settings.model_timeout,
                ) as response:
                    check_status(response)
                    if "text/event-stream" not in response.headers.get("content-type", ""):
                        raise ModelError("MODEL_PROTOCOL_ERROR", "模型未返回事件流", 502)
                    lines: list[str] = []
                    async for line in response.aiter_lines():
                        if line.startswith(":"):
                            continue
                        if line:
                            if line.startswith("data:"):
                                lines.append(line[5:].lstrip(" "))
                            if sum(map(len, lines)) > 1_000_000:
                                raise ModelError("MODEL_PROTOCOL_ERROR", "模型事件过大", 502)
                            continue
                        if not lines:
                            continue
                        event = "\n".join(lines)
                        lines = []
                        if event == "[DONE]":
                            done = True
                            break
                        chunk = json.loads(event)
                        if not isinstance(chunk, dict):
                            raise ValueError("invalid event")
                        if chunk.get("error"):
                            raise ModelError("MODEL_UNAVAILABLE", "模型返回错误事件", 502)
                        if chunk.get("usage") is not None:
                            usage = usage_from(chunk)
                        choices = chunk["choices"]
                        if not isinstance(choices, list):
                            raise ValueError("invalid choices")
                        if not choices:
                            continue
                        choice = choices[0]
                        if not isinstance(choice, dict):
                            raise ValueError("invalid choice")
                        delta = choice["delta"]
                        if not isinstance(delta, dict):
                            raise ValueError("invalid delta")
                        # 允许结束后的独立统计帧，但不接受新的文字或工具调用。
                        if reason is not None:
                            if delta.get("content") or delta.get("tool_calls") or choice.get("finish_reason") not in (None, reason):
                                raise ModelError("MODEL_PROTOCOL_ERROR", "模型结束后仍返回内容", 502)
                            continue
                        if delta.get("tool_calls"):
                            if not tools:
                                raise ModelError("TOOL_NOT_SUPPORTED", "未授权模型调用工具", 502)
                            for part in delta["tool_calls"]:
                                index = part["index"]
                                if type(index) is not int or not 0 <= index < 8:
                                    raise ValueError("invalid tool index")
                                call = calls.setdefault(index, {"id": "", "name": "", "arguments": ""})
                                if part.get("type") not in (None, "function"):
                                    raise ValueError("invalid tool type")
                                if part.get("id"):
                                    if call["id"] and call["id"] != part["id"]:
                                        raise ValueError("changed tool id")
                                    call["id"] = part["id"]
                                function = part.get("function") or {}
                                for key in ("name", "arguments"):
                                    fragment = function.get(key, "")
                                    if not isinstance(fragment, str):
                                        raise ValueError("invalid tool fragment")
                                    call[key] += fragment
                                if len(call["arguments"]) > 16000 or len(call["name"]) > 200:
                                    raise ValueError("tool call too large")
                        text = delta.get("content")
                        if isinstance(delta.get("reasoning_content"), str):
                            reasoning_chars += len(delta["reasoning_content"])
                        if text is not None and not isinstance(text, str):
                            raise ValueError("invalid content")
                        if text:
                            content.append(text)
                            yield text
                        if choice.get("finish_reason") is not None:
                            reason = choice["finish_reason"]
                            if reason != "tool_calls" or not tools:
                                check_finish(reason)
        if not done or reason is None:
            raise ModelError("MODEL_STREAM_INTERRUPTED", "模型连接中断，未收到完整结束标记", 502, True)
        if reason == "tool_calls":
            if sorted(calls) != list(range(len(calls))):
                raise ValueError("non-contiguous tool indices")
            yield ToolCallBatch(content="".join(content), calls=[ModelToolCall.model_validate(call) for _, call in sorted(calls.items())], usage=usage)
        else:
            if calls:
                raise ValueError("tool calls without tool finish")
            if not "".join(content).strip():
                message = "模型只返回了推理信息，没有回答正文" if reasoning_chars else "模型未返回有效正文"
                raise ModelError("MODEL_EMPTY_RESPONSE", message, 502, True, usage=usage)
            yield ModelResult(content="".join(content), finishReason=reason, usage=usage)
    except (TimeoutError, httpx.TimeoutException) as exc:
        raise ModelError("MODEL_TIMEOUT", "模型生成超时", 504, True) from exc
    except httpx.HTTPError as exc:
        raise ModelError("MODEL_UNAVAILABLE", "模型连接失败", 502, True) from exc
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, ValidationError) as exc:
        raise ModelError("MODEL_PROTOCOL_ERROR", "模型返回格式不合法", 502) from exc


async def call_model(*, model: str, messages: list[dict[str, str]], temperature: float = 0.7,
                     max_tokens: int = 1024, settings: Settings | None = None,
                     client: httpx.AsyncClient | None = None) -> ModelResult:
    """工作流公共入口：成功返回结果；预期依赖失败抛 ModelError，取消继续传播。"""
    value = ModelInput(model=model, messages=messages, temperature=temperature, max_tokens=max_tokens)
    active = settings or get_settings()
    validate_model(value, active)
    check_budget(value.messages, value.max_tokens, active)
    try:
        async with asyncio.timeout(active.model_timeout):
            async with model_client(client, trust_env=active.model_trust_env) as connection:
                response = await connection.post(
                    active.deepseek_base_url.rstrip("/") + "/chat/completions",
                    headers={"Authorization": "Bearer " + active.deepseek_api_key.get_secret_value()},
                    json=payload(value, False, active), timeout=active.model_timeout,
                )
                check_status(response)
                data = response.json()
                if not isinstance(data, dict):
                    raise ValueError("invalid completion")
                choice = data["choices"][0]
                if not isinstance(choice, dict) or not isinstance(choice.get("message"), dict):
                    raise ValueError("invalid completion message")
                check_finish(choice["finish_reason"])
                if choice["message"].get("tool_calls"):
                    raise ModelError("TOOL_NOT_SUPPORTED", "工作流单次调用不执行工具", 502)
                text = choice["message"].get("content")
                if not isinstance(text, str) or not text.strip():
                    raise ModelError("MODEL_EMPTY_RESPONSE", "模型未返回有效正文", 502, True, usage=usage_from(data))
                return ModelResult(content=text, finishReason=choice["finish_reason"], usage=usage_from(data))
    except (TimeoutError, httpx.TimeoutException) as exc:
        raise ModelError("MODEL_TIMEOUT", "模型生成超时", 504, True) from exc
    except httpx.HTTPError as exc:
        raise ModelError("MODEL_UNAVAILABLE", "模型连接失败", 502, True) from exc
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, ValidationError) as exc:
        raise ModelError("MODEL_PROTOCOL_ERROR", "模型返回格式不合法", 502) from exc


async def test_model_connection(
    connection: ModelConnection,
    kind: str,
    *,
    settings: Settings | None = None,
    client: httpx.AsyncClient | None = None,
) -> ModelTestResult:
    """内部排查用最小请求，复用同一套地址、鉴权与错误映射；不记录 Key。"""
    active = settings or get_settings()
    timeout_seconds = min(active.model_timeout, 30)
    base_url, api_key, _ = resolve_endpoint(active, connection)
    headers = {"Authorization": "Bearer " + api_key}
    started = time.monotonic()

    def elapsed() -> int:
        return int((time.monotonic() - started) * 1000)

    try:
        async with asyncio.timeout(timeout_seconds):
            async with model_client(client, trust_env=active.model_trust_env) as http_client:
                if kind == "embedding":
                    response = await http_client.post(
                        base_url + "/embeddings",
                        headers=headers,
                        json={"model": connection.model, "input": ["ping"]},
                        timeout=timeout_seconds,
                    )
                    check_status(response)
                    data = response.json()
                    vector = data["data"][0]["embedding"]
                    if not isinstance(vector, list) or not vector:
                        raise ValueError("invalid embedding")
                    return ModelTestResult(ok=True, latencyMs=elapsed(), dimension=len(vector))

                response = await http_client.post(
                    base_url + "/chat/completions",
                    headers=headers,
                    json={
                        "model": connection.model,
                        "messages": [{"role": "user", "content": "ping"}],
                        "max_tokens": 1,
                        "stream": False,
                    },
                    timeout=timeout_seconds,
                )
                check_status(response)
                data = response.json()
                if not isinstance(data, dict) or not data.get("choices"):
                    raise ValueError("invalid completion")
                return ModelTestResult(ok=True, latencyMs=elapsed(), dimension=None)
    except ModelError as exc:
        return ModelTestResult(ok=False, latencyMs=elapsed(), errorType=exc.code)
    except (TimeoutError, httpx.TimeoutException):
        return ModelTestResult(ok=False, latencyMs=elapsed(), errorType="MODEL_TIMEOUT")
    except httpx.HTTPError:
        return ModelTestResult(ok=False, latencyMs=elapsed(), errorType="MODEL_UNAVAILABLE")
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, ValidationError):
        return ModelTestResult(ok=False, latencyMs=elapsed(), errorType="MODEL_PROTOCOL_ERROR")
