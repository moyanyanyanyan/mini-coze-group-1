import asyncio
import copy
import json

import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.runtime import ModelError, ModelResult
from app.workflow import runtime_adapter
from app.workflow.validation import validate, validate_input
from app.workflow.execution import execute
from app.workflow.runtime_adapter import RuntimeAdapter


@pytest.fixture
def definition(load_example):
    return load_example()


def test_valid(definition):
    assert validate(definition) == {"valid": True, "errors": []}


@pytest.mark.parametrize(
    "mutation,code",
    [
        (lambda d: d.update(version=1), "DEFINITION_VERSION_INVALID"),
        (
            lambda d: d["nodes"].append(copy.deepcopy(d["nodes"][0])),
            "NODE_ID_DUPLICATE",
        ),
        (lambda d: d["edges"][0].update(target="missing"), "EDGE_NODE_NOT_FOUND"),
        (lambda d: d["edges"][0].update(target="node-start-1"), "EDGE_SELF_LOOP"),
        (
            lambda d: d["edges"].append(dict(d["edges"][0], id="extra")),
            "EDGE_DUPLICATE",
        ),
        (
            lambda d: d["edges"].append(
                dict(id="cycle", source="node-end-1", target="node-start-1")
            ),
            "GRAPH_CYCLE",
        ),
        (lambda d: d.update(edges=[]), "ISOLATED_NODE"),
        (
            lambda d: d["nodes"][1]["data"].update(
                userPromptTemplate="{{node-end-1.result}}"
            ),
            "INVALID_REFERENCE",
        ),
        (
            lambda d: d["nodes"][1]["data"].update(userPromptTemplate="{{broken"),
            "INVALID_REFERENCE",
        ),
        (
            lambda d: d["nodes"][2]["data"]["outputs"][0].update(
                valueFrom="{{node-llm-1.text}}"
            ),
            "INVALID_REFERENCE",
        ),
        (
            lambda d: d["nodes"][1]["data"].update(maxTokens=True),
            "LLM_PARAM_OUT_OF_RANGE",
        ),
        (
            lambda d: d["nodes"][1]["data"].update(temperature=3),
            "LLM_PARAM_OUT_OF_RANGE",
        ),
        (
            lambda d: d["nodes"][0]["data"]["inputs"][0].update(type=[]),
            "FIELD_TYPE_INVALID",
        ),
        (lambda d: d["nodes"][0].update(type=[]), "NODE_TYPE_INVALID"),
    ],
)
def test_invalid(definition, mutation, code):
    mutation(definition)
    assert code in [e["code"] for e in validate(definition)["errors"]]


def test_inputs(definition):
    assert validate_input(definition, {})
    assert validate_input(definition, {"query": 123})
    assert not validate_input(definition, {"query": ""})
    entry = definition["nodes"][0]["data"]["inputs"][0]
    entry["type"] = "number"
    assert not validate_input(definition, {"query": 0})
    assert validate_input(definition, {"query": False})
    entry["type"] = "boolean"
    assert not validate_input(definition, {"query": False})


def test_execution(definition):
    async def complete(**kwargs):
        assert kwargs["user_prompt"] == "你好"
        return {"text": "真实接口形状的测试结果", "usage": {"totalTokens": 3}}

    result = asyncio.run(
        execute(definition, {"query": "你好"}, RuntimeAdapter(complete))
    )
    assert result["status"] == "SUCCEEDED"
    assert result["output"] == {"result": "真实接口形状的测试结果"}
    assert len(result["nodeResults"]) == 3


def test_knowledge_node_execution():
    definition = {
        "version": "1.0",
        "nodes": [
            {
                "id": "start",
                "type": "start",
                "position": {"x": 0, "y": 0},
                "data": {"inputs": [{"name": "query", "type": "string", "required": True}]},
            },
            {
                "id": "knowledge",
                "type": "knowledge",
                "position": {"x": 100, "y": 0},
                "data": {
                    "query": "start.query",
                    "queryMode": "reference",
                    "knowledgeBaseIds": ["mock-kb"],
                    "topK": 5,
                    "minScore": 0.3,
                },
            },
            {
                "id": "end",
                "type": "end",
                "position": {"x": 200, "y": 0},
                "data": {
                    "outputs": [
                        {"name": "context", "type": "string", "valueFrom": ["knowledge.context"]},
                        {"name": "hasHit", "type": "boolean", "valueFrom": ["knowledge.hasHit"]},
                    ]
                },
            },
        ],
        "edges": [
            {"id": "e1", "source": "start", "target": "knowledge"},
            {"id": "e2", "source": "knowledge", "target": "end"},
        ],
    }

    async def retrieve(**kwargs):
        assert kwargs["query"] == "退款条件"
        return {
            "status": "HIT",
            "hits": [{
                "knowledgeBaseId": "mock-kb",
                "documentId": "doc",
                "chunkId": "chunk",
                "documentTitle": "退款规则",
                "content": "满足条件即可退款",
                "score": 0.86,
            }],
        }

    assert validate(definition)["valid"]
    result = asyncio.run(
        execute(definition, {"query": "退款条件"}, RuntimeAdapter(retrieve=retrieve))
    )
    assert result["status"] == "SUCCEEDED"
    assert result["output"] == {"context": "[退款规则] 满足条件即可退款", "hasHit": True}
    assert result["nodeResults"][1]["output"]["hitCount"] == 1


def test_knowledge_node_no_hit_is_success():
    definition = {
        "version": "1.0",
        "nodes": [
            {"id": "start", "type": "start", "position": {"x": 0, "y": 0},
             "data": {"inputs": [{"name": "query", "type": "string", "required": True}]}},
            {"id": "knowledge", "type": "knowledge", "position": {"x": 100, "y": 0},
             "data": {"query": "start.query", "knowledgeBaseIds": ["mock-kb"]}},
            {"id": "end", "type": "end", "position": {"x": 200, "y": 0},
             "data": {"outputs": [{"name": "hit", "type": "boolean", "valueFrom": ["knowledge.hasHit"]}]}},
        ],
        "edges": [
            {"id": "e1", "source": "start", "target": "knowledge"},
            {"id": "e2", "source": "knowledge", "target": "end"},
        ],
    }

    async def retrieve(**kwargs):
        return {"status": "NO_HIT", "hits": []}

    result = asyncio.run(
        execute(definition, {"query": "无命中"}, RuntimeAdapter(retrieve=retrieve))
    )
    assert result["status"] == "SUCCEEDED"
    assert result["output"] == {"hit": False}


def test_knowledge_node_failure_is_explicit():
    definition = {
        "version": "1.0",
        "nodes": [
            {"id": "start", "type": "start", "position": {"x": 0, "y": 0},
             "data": {"inputs": [{"name": "query", "type": "string", "required": True}]}},
            {"id": "knowledge", "type": "knowledge", "position": {"x": 100, "y": 0},
             "data": {"query": "start.query", "knowledgeBaseIds": ["mock-kb"]}},
            {"id": "end", "type": "end", "position": {"x": 200, "y": 0},
             "data": {"outputs": [{"name": "hit", "type": "boolean", "valueFrom": ["knowledge.hasHit"]}]}},
        ],
        "edges": [
            {"id": "e1", "source": "start", "target": "knowledge"},
            {"id": "e2", "source": "knowledge", "target": "end"},
        ],
    }

    async def retrieve(**kwargs):
        raise RuntimeError("provider down")

    result = asyncio.run(
        execute(definition, {"query": "hello"}, RuntimeAdapter(retrieve=retrieve))
    )
    assert result["status"] == "FAILED"
    assert result["nodeResults"][1]["error"]["code"] == "KNOWLEDGE_UNAVAILABLE"


@pytest.mark.parametrize(
    "failure,code",
    [(TimeoutError(), "LLM_TIMEOUT"), (RuntimeError("secret-key"), "LLM_UNAVAILABLE")],
)
def test_failure(definition, failure, code):
    async def complete(**kwargs):
        raise failure

    result = asyncio.run(execute(definition, {"query": "hi"}, RuntimeAdapter(complete)))
    assert result["status"] == "FAILED"
    assert [n["status"] for n in result["nodeResults"]] == [
        "SUCCEEDED",
        "FAILED",
        "SKIPPED",
    ]
    assert result["nodeResults"][1]["error"]["code"] == code
    assert "secret-key" not in json.dumps(result)


def test_http(definition, monkeypatch):
    async def unavailable(**kwargs):
        raise RuntimeError("provider down")

    monkeypatch.setattr("app.readiness.embed_texts", lambda texts: {"vectors": [[0.1] * 512]})
    # Never reach the real model from tests.
    monkeypatch.setattr(app.state, "workflow_complete", unavailable)
    with TestClient(app) as client:
        assert client.post(
            "/internal/workflow/validate", json={"definition": definition}
        ).json()["valid"]
        assert (
            client.post(
                "/internal/workflow/run", json={"definition": definition, "input": {}}
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/internal/workflow/run", json={"definition": None, "input": {}}
            ).status_code
            == 422
        )
        result = client.post(
            "/internal/workflow/run",
            json={"definition": definition, "input": {"query": "hi"}},
        )
        assert result.status_code == 200
        assert result.json()["status"] == "FAILED"  # No silent mock fallback.


def test_main_installs_runtime_provider():
    assert app.state.workflow_complete is runtime_adapter.runtime_complete


def test_runtime_complete_maps_call_model(monkeypatch):
    calls = []

    async def fake_call_model(**kwargs):
        calls.append(kwargs)
        return ModelResult(
            content="答",
            finishReason="length",
            usage=dict(promptTokens=1, completionTokens=2, totalTokens=3),
        )

    monkeypatch.setattr(runtime_adapter, "call_model", fake_call_model)
    result = asyncio.run(
        runtime_adapter.runtime_complete(
            model="m", system_prompt="", user_prompt="问", temperature=0.5, max_tokens=8
        )
    )
    # Empty system prompt is omitted: Runtime rejects empty message content.
    assert calls[0]["messages"] == [{"role": "user", "content": "问"}]
    assert result == {
        "text": "答",
        "finishReason": "length",
        "usage": {"promptTokens": 1, "completionTokens": 2, "totalTokens": 3},
    }
    asyncio.run(
        runtime_adapter.runtime_complete(
            model="m", system_prompt="S", user_prompt="问", temperature=0.5, max_tokens=8
        )
    )
    assert calls[1]["messages"][0] == {"role": "system", "content": "S"}


@pytest.mark.parametrize(
    "error,code",
    [
        (ModelError("MODEL_TIMEOUT", "模型生成超时", 504, True), "LLM_TIMEOUT"),
        (ModelError("MODEL_QUOTA_EXCEEDED", "余额不足", 503), "LLM_UNAVAILABLE"),
        (ModelError("INVALID_REQUEST", "模型不在允许列表", 400), "LLM_UNAVAILABLE"),
    ],
)
def test_runtime_errors_map_to_node_codes(definition, monkeypatch, error, code):
    async def fake_call_model(**kwargs):
        raise error

    monkeypatch.setattr(runtime_adapter, "call_model", fake_call_model)
    result = asyncio.run(
        execute(
            definition,
            {"query": "hi"},
            RuntimeAdapter(runtime_adapter.runtime_complete),
        )
    )
    assert result["nodeResults"][1]["error"]["code"] == code


def plugin_definition(inputs=None, body=False):
    """start(query, amount) → plugin → end；body=True 时把插件节点放进循环体。"""
    plugin = {
        "id": "plugin",
        "type": "plugin",
        "position": {"x": 100, "y": 0},
        "data": {
            "pluginId": "plugin_calculator",
            "toolName": "calculate_percentage",
            "inputs": inputs if inputs is not None else {
                "value": {"mode": "reference", "value": "start.amount"},
                "percentage": {"mode": "literal", "value": 85},
            },
        },
    }
    start = {
        "id": "start", "type": "start", "position": {"x": 0, "y": 0},
        "data": {"inputs": [
            {"name": "query", "type": "string", "required": True},
            {"name": "amount", "type": "number", "required": False},
        ]},
    }
    if not body:
        return {
            "version": "1.0",
            "nodes": [start, plugin, {
                "id": "end", "type": "end", "position": {"x": 200, "y": 0},
                "data": {"outputs": [{"name": "text", "type": "string", "valueFrom": "plugin.text"}]},
            }],
            "edges": [
                {"id": "e1", "source": "start", "target": "plugin"},
                {"id": "e2", "source": "plugin", "target": "end"},
            ],
        }
    loop = {
        "id": "loop", "type": "loop", "position": {"x": 100, "y": 0},
        "data": {
            "mode": "count", "count": 2,
            "body": {"nodes": [plugin], "edges": []},
            "outputs": [{"name": "texts", "type": "array<string>", "valueFrom": "plugin.text"}],
        },
    }
    return {
        "version": "1.0",
        "nodes": [start, loop, {
            "id": "end", "type": "end", "position": {"x": 200, "y": 0},
            "data": {"outputs": [{"name": "texts", "type": "array<string>", "valueFrom": "loop.texts"}]},
        }],
        "edges": [
            {"id": "e1", "source": "start", "target": "loop"},
            {"id": "e2", "source": "loop", "target": "end"},
        ],
    }


def test_plugin_node_execution():
    calls = []

    async def call_tool(**kwargs):
        calls.append(kwargs)
        return {"status": "succeeded", "output": {"result": 108.8}}

    definition = plugin_definition()
    assert validate(definition) == {"valid": True, "errors": []}
    context = {"actorId": "u1", "workflowId": "w1", "runId": "r1"}
    result = asyncio.run(execute(
        definition, {"query": "折扣", "amount": 128},
        RuntimeAdapter(context=context, call_tool=call_tool),
    ))
    assert result["status"] == "SUCCEEDED"
    assert result["output"] == {"text": '{"result": 108.8}'}
    # 引用值保留数字类型，原样传给插件服务。
    assert calls[0]["arguments"] == {"value": 128, "percentage": 85}
    assert calls[0]["tool_name"] == "calculate_percentage"
    assert calls[0]["node_id"] == "plugin"
    assert calls[0]["context"] == context
    record = result["nodeResults"][1]
    assert record["input"]["arguments"] == {"value": 128, "percentage": 85}
    assert record["output"]["result"] == {"result": 108.8}


def test_plugin_optional_reference_is_omitted():
    async def call_tool(**kwargs):
        return {"status": "succeeded", "output": kwargs["arguments"]}

    result = asyncio.run(execute(
        plugin_definition(), {"query": "q"}, RuntimeAdapter(call_tool=call_tool)
    ))
    assert result["nodeResults"][1]["output"]["result"] == {"percentage": 85}


@pytest.mark.parametrize(
    "inputs,code",
    [
        ({"value": {"mode": "reference", "value": "missing.field"}}, "INVALID_REFERENCE"),
        ({"value": {"mode": "reference", "value": "broken"}}, "INVALID_REFERENCE"),
        ({"value": {"mode": "literal", "value": [1]}}, "PLUGIN_INPUT_INVALID"),
        ({"value": {"mode": "other", "value": 1}}, "PLUGIN_INPUT_INVALID"),
        ({"bad-name": {"mode": "literal", "value": 1}}, "PLUGIN_INPUT_INVALID"),
        ([], "PLUGIN_INPUT_INVALID"),
    ],
)
def test_plugin_input_validation(inputs, code):
    assert code in [e["code"] for e in validate(plugin_definition(inputs))["errors"]]


@pytest.mark.parametrize("field,code", [("pluginId", "PLUGIN_REQUIRED"), ("toolName", "PLUGIN_TOOL_REQUIRED")])
def test_plugin_tool_required(field, code):
    definition = plugin_definition()
    definition["nodes"][1]["data"][field] = " "
    assert code in [e["code"] for e in validate(definition)["errors"]]


@pytest.mark.parametrize(
    "behaviour,code",
    [
        ({"status": "failed", "error": {"code": "TOOL_NOT_FOUND", "message": "x"}}, "PLUGIN_TOOL_NOT_FOUND"),
        ({"status": "failed", "error": {"code": "INVALID_ARGUMENTS", "message": "x"}}, "PLUGIN_INVALID_ARGUMENTS"),
        ({"status": "failed", "error": {"code": "TOOL_EXEC_ERROR", "message": "x"}}, "PLUGIN_EXECUTION_FAILED"),
        ({"status": "failed", "error": {"code": "TIMEOUT", "message": "x"}}, "PLUGIN_TIMEOUT"),
        ({"status": "weird"}, "PLUGIN_UNAVAILABLE"),
        ({"status": "succeeded", "output": "x" * 20000}, "PLUGIN_RESULT_TOO_LARGE"),
        (RuntimeError("secret-token"), "PLUGIN_UNAVAILABLE"),
        (ModelError("TOOL_AUTH_FAILED", "secret-token", 502), "PLUGIN_UNAVAILABLE"),
        (ModelError("TOOL_TIMEOUT", "slow", 504), "PLUGIN_TIMEOUT"),
        (TimeoutError(), "PLUGIN_TIMEOUT"),
    ],
)
def test_plugin_failures_map_to_node_codes(behaviour, code):
    async def call_tool(**kwargs):
        if isinstance(behaviour, Exception):
            raise behaviour
        return behaviour

    result = asyncio.run(execute(
        plugin_definition(), {"query": "q", "amount": 1}, RuntimeAdapter(call_tool=call_tool)
    ))
    assert result["status"] == "FAILED"
    assert [n["status"] for n in result["nodeResults"]] == ["SUCCEEDED", "FAILED", "SKIPPED"]
    assert result["nodeResults"][1]["error"]["code"] == code
    assert result["error"]["code"] == code
    assert result["error"]["nodeId"] == "plugin"
    assert "secret-token" not in json.dumps(result)


def test_plugin_provider_missing_is_explicit():
    result = asyncio.run(execute(plugin_definition(), {"query": "q"}, RuntimeAdapter()))
    assert result["nodeResults"][1]["error"]["code"] == "PLUGIN_UNAVAILABLE"


def test_plugin_in_loop_body_and_failure_code_propagates():
    async def ok(**kwargs):
        return {"status": "succeeded", "output": "done"}

    definition = plugin_definition(body=True)
    assert validate(definition)["valid"]
    result = asyncio.run(execute(definition, {"query": "q", "amount": 2}, RuntimeAdapter(call_tool=ok)))
    assert result["output"] == {"texts": ["done", "done"]}

    async def broken(**kwargs):
        raise RuntimeError("down")

    result = asyncio.run(execute(definition, {"query": "q"}, RuntimeAdapter(call_tool=broken)))
    loop = next(r for r in result["nodeResults"] if r["nodeId"] == "loop")
    assert loop["error"]["code"] == "PLUGIN_UNAVAILABLE"
    assert result["error"] == {**loop["error"], "nodeId": "loop"}


def knowledge_definition(**data):
    definition = {
        "version": "1.0",
        "nodes": [
            {"id": "start", "type": "start", "position": {"x": 0, "y": 0},
             "data": {"inputs": [{"name": "query", "type": "string", "required": True},
                                 {"name": "n", "type": "number", "required": False}]}},
            {"id": "knowledge", "type": "knowledge", "position": {"x": 100, "y": 0},
             "data": {"query": "start.query", "knowledgeBaseIds": ["kb"], **data}},
            {"id": "end", "type": "end", "position": {"x": 200, "y": 0},
             "data": {"outputs": [{"name": "hit", "type": "boolean", "valueFrom": "knowledge.hasHit"}]}},
        ],
        "edges": [
            {"id": "e1", "source": "start", "target": "knowledge"},
            {"id": "e2", "source": "knowledge", "target": "end"},
        ],
    }
    return definition


@pytest.mark.parametrize(
    "data,code",
    [
        ({"query": ""}, "KNOWLEDGE_QUERY_REQUIRED"),
        ({"query": "start.n"}, "OUTPUT_TYPE_MISMATCH"),
        ({"query": "x", "queryMode": "other"}, "KNOWLEDGE_QUERY_MODE_INVALID"),
        ({"knowledgeBaseIds": []}, "KNOWLEDGE_BASES_REQUIRED"),
        ({"topK": 0}, "KNOWLEDGE_TOP_K_OUT_OF_RANGE"),
        ({"topK": 6}, "KNOWLEDGE_TOP_K_OUT_OF_RANGE"),
        ({"minScore": 1.5}, "KNOWLEDGE_MIN_SCORE_OUT_OF_RANGE"),
    ],
)
def test_knowledge_validation(data, code):
    assert code in [e["code"] for e in validate(knowledge_definition(**data))["errors"]]


def test_knowledge_literal_query_and_failure_skips_downstream():
    seen = []

    async def retrieve(**kwargs):
        seen.append(kwargs["query"])
        raise TimeoutError()

    definition = knowledge_definition(query="  固定问题 ", queryMode="literal")
    assert validate(definition)["valid"]
    result = asyncio.run(execute(definition, {"query": "q"}, RuntimeAdapter(retrieve=retrieve)))
    assert seen == ["固定问题"]
    assert [n["status"] for n in result["nodeResults"]] == ["SUCCEEDED", "FAILED", "SKIPPED"]
    assert result["error"]["code"] == "KNOWLEDGE_TIMEOUT"


def test_main_installs_http_providers():
    # 工作流节点没有进程内模拟实现，始终调用 NestJS 内部接口。
    assert app.state.workflow_retrieve.__qualname__.startswith("http_retrieve")
    assert app.state.workflow_call_tool.__qualname__.startswith("http_call_tool")


def test_http_call_tool_uses_plugin_execute_contract(monkeypatch):
    from app.config import Settings
    from app.runtime.schemas import ToolSuccess
    from app.workflow import providers

    sent = []

    async def fake_execute(self, request):
        sent.append(request)
        return ToolSuccess(toolCallId=request.toolCallId, toolName=request.toolName,
                           status="succeeded", output={"ok": True})

    monkeypatch.setattr(providers.HttpPluginProvider, "execute", fake_execute)
    call_tool = providers.http_call_tool(Settings(_env_file=None, PLUGINS_SERVICE_TOKEN="t"))
    result = asyncio.run(call_tool(
        plugin_id="plugin_time", tool_name="current_time", arguments={"timezone": "Asia/Shanghai"},
        node_id="n1", context={"actorId": "u1", "workflowId": "w1", "runId": "r1"},
    ))
    assert result["status"] == "succeeded" and result["output"] == {"ok": True}
    assert sent[0].agentId == "workflow:w1"
    assert sent[0].actorId == "u1" and sent[0].runId == "r1"
    assert sent[0].toolCallId.startswith("r1:n1:")


def test_http_retrieve_sends_workflow_contract(monkeypatch):
    from app.config import Settings
    from app.workflow import providers

    sent = []

    async def fake_request(settings, client, kind, method, path, headers, **kwargs):
        sent.append((settings.effective_backend_service_url, path, headers, kwargs["json"]))
        return {"status": "NO_HIT", "hits": []}

    monkeypatch.setattr(providers, "backend_request", fake_request)
    settings = Settings(_env_file=None, INTERNAL_SERVICE_TOKEN="secret",
                        BACKEND_SERVICE_URL="http://backend:3000")
    retrieve = providers.http_retrieve(settings)
    result = asyncio.run(retrieve(
        query="q", knowledge_base_ids=["kb"], top_k=3, min_score=0.4, node_id="k1",
        context={"actorId": "u1", "workspaceId": "u1", "workflowId": "w1", "runId": "r1"},
    ))
    assert result == {"status": "NO_HIT", "hits": []}
    url, path, headers, payload = sent[0]
    assert url == "http://backend:3000" and path == "/internal/knowledge/workflow-retrieval"
    assert headers == {"Authorization": "Bearer secret"}
    assert payload == {"actorId": "u1", "workspaceId": "u1", "workflowId": "w1", "runId": "r1",
                       "nodeId": "k1", "knowledgeBaseIds": ["kb"], "query": "q", "topK": 3, "minScore": 0.4}

    no_token = providers.http_retrieve(Settings(_env_file=None))
    with pytest.raises(ModelError) as exc:
        asyncio.run(no_token(query="q", knowledge_base_ids=["kb"], top_k=3, min_score=0.4, context={}))
    assert exc.value.code == "KNOWLEDGE_NOT_CONFIGURED"


@pytest.mark.parametrize("query,branch_node", [("黄金会员有折扣吗", "node-llm-answer"), ("无命中", "node-llm-fallback")])
def test_knowledge_plugin_example(load_example, query, branch_node):
    definition = load_example("example.knowledge-plugin.workflow.json")
    assert validate(definition) == {"valid": True, "errors": []}
    tools = []

    async def call_tool(**kwargs):
        tools.append(kwargs["tool_name"])
        return {"status": "succeeded", "output": {"ok": kwargs["arguments"]}}

    async def complete(**kwargs):
        return {"text": "回答"}

    async def retrieve(**kwargs):
        if query == "无命中":
            return {"status": "NO_HIT", "hits": []}
        return {"status": "HIT", "hits": [{
            "knowledgeBaseId": kwargs["knowledge_base_ids"][0], "documentId": "d", "chunkId": "c",
            "documentTitle": "会员权益说明", "content": "黄金会员享受 85 折", "score": 0.8,
        }]}

    result = asyncio.run(execute(
        definition, {"query": query, "amount": 128},
        RuntimeAdapter(complete, retrieve, call_tool=call_tool),
    ))
    assert result["status"] == "SUCCEEDED"
    statuses = {r["nodeId"]: r["status"] for r in result["nodeResults"]}
    assert statuses[branch_node] == "SUCCEEDED"
    assert result["output"]["answer"] == "回答"
    assert tools[0] == "current_time"
    assert ("calculate_percentage" in tools) == (branch_node == "node-llm-answer")


@pytest.mark.parametrize("kind", ["llm", "knowledge", "plugin"])
def test_expired_workflow_guard_keeps_timeout_source(monkeypatch, kind):
    from app.workflow import execution

    class ExpiredGuard:
        async def __aenter__(self):
            raise TimeoutError()

        async def __aexit__(self, *args):
            return False

        def expired(self):
            return True

    monkeypatch.setattr(execution.asyncio, "timeout", lambda seconds: ExpiredGuard())
    node = (
        knowledge_definition()["nodes"][1] if kind == "knowledge"
        else plugin_definition()["nodes"][1] if kind == "plugin"
        else {"id": "llm", "type": "llm", "data": {}}
    )
    run = execution.Run({"query": "q"}, RuntimeAdapter(), timeout=60)
    with pytest.raises(execution.Stop) as caught:
        asyncio.run(execution.run_node(node, run, {"start": {"query": "q"}}, {}, None, None))
    assert caught.value.error["code"] == "WORKFLOW_TIMEOUT"
    assert run.results[0]["error"]["code"] == "WORKFLOW_TIMEOUT"
