"""验证真实路由到模型请求的偏好注入，不依赖模型随机遵循指令。"""
import asyncio
import copy
import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.api import runtime as routes
from app.runtime import ModelError, ModelResult, call_model
from app.runtime.schemas import RuntimeRequest, KnowledgeResult, ModelInput
from app.runtime.service import RuntimeService
from app.workflow import runtime_adapter
from app.workflow.execution import execute
from app.workflow.runtime_adapter import RuntimeAdapter
from test_runtime import settings, body, stream_bytes
from test_tool_loop import run, tool_stream, answer

EXAMPLES = Path(__file__).resolve().parents[3] / "docs/workflows"


def test_global_prompt_summary_and_full_history_coexist(settings, body):
    settings.context_token_limit = 100000
    body['globalPrompt'] = '偏好 TypeScript'
    body['historySummary'] = '已确认小说项目约束'
    body['history'] = [{'id': f'{role}-{index}', 'role': role, 'content': '历史'}
                       for index in range(100) for role in ('user', 'assistant')]
    knowledge = KnowledgeResult.model_validate({'status': 'matched', 'chunks': [{
        'citation': {'knowledgeBaseId': 'kb', 'documentId': 'doc', 'chunkId': 'chunk', 'title': '参考资料'},
        'content': '知识库参考', 'score': 0.9,
    }]})
    messages = RuntimeService(settings).context(RuntimeRequest.model_validate(body), knowledge)
    assert len(messages) == 205
    assert messages[1].content == '用户补充偏好：\n偏好 TypeScript'
    assert '已确认小说项目约束' in messages[2].content
    assert messages[-1].content == '你好'
    ModelInput(model=body['agentConfig']['model'], messages=messages)


@pytest.fixture
def load_example():
    """读取 docs/workflows 下工作流样例（本分支没有全局 conftest，就近声明）。"""
    return lambda name="example.workflow.json": json.loads((EXAMPLES / name).read_text(encoding="utf-8"))


@pytest.mark.parametrize('path', ['run', 'stream'])
@pytest.mark.parametrize('prompt', ['', '  ', '请简短回答 {{s.query}}', '偏' * 4000])
def test_chat_http_injection(settings, body, monkeypatch, path, prompt):
    body['globalPrompt'] = prompt
    body['history'] = [{'id': 'u', 'role': 'user', 'content': '旧问题'},
                       {'id': 'a', 'role': 'assistant', 'content': '旧回答'}]
    original = copy.deepcopy(body)
    requests = []
    def handler(request):
        requests.append(json.loads(request.content)['messages'])
        return httpx.Response(200, content=stream_bytes(), headers={'content-type': 'text/event-stream'})
    upstream = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = RuntimeService(settings, client=upstream)
    monkeypatch.setattr(routes, 'get_settings', lambda: settings)
    monkeypatch.setitem(app.dependency_overrides, routes.get_runtime, lambda: service)
    with TestClient(app) as client:
        # 只隔离启动预热；请求仍经过真实就绪检查、校验和模型调用链。
        monkeypatch.setattr(app.state, 'readiness', 'ready', raising=False)
        response = client.post('/internal/runtime/' + path, json=body,
                               headers={'Authorization': 'Bearer test-internal'})
        assert response.status_code == 200
        assert 'completed' in response.text
        client.portal.call(upstream.aclose)
    messages = requests[0]
    assert messages[0]['role'] == 'system'
    assert messages[0]['content'].startswith('只答问题')
    assert messages[-3:] == [{'role': 'user', 'content': '旧问题'},
                            {'role': 'assistant', 'content': '旧回答'},
                            {'role': 'user', 'content': '你好'}]
    if prompt.strip():
        assert messages[1] == {'role': 'user', 'content': '用户补充偏好：\n' + prompt}
        assert prompt not in messages[0]['content']
    else:
        assert messages[0]['content'] == '只答问题'
        assert len(messages) == 4
    assert body == original


@pytest.mark.parametrize('prompt', [None, 7, {}, 'x' * 4001])
def test_invalid_prompt_rejected_on_both_routes(settings, body, load_example, monkeypatch, prompt):
    monkeypatch.setattr(routes, 'get_settings', lambda: settings)
    with TestClient(app) as client:
        monkeypatch.setattr(app.state, 'readiness', 'ready', raising=False)
        for path in ['run', 'stream']:
            response = client.post('/internal/runtime/' + path, json={**body, 'globalPrompt': prompt},
                                   headers={'Authorization': 'Bearer test-internal'})
            assert response.status_code == 400
        response = client.post('/internal/workflow/run', json={
            'definition': load_example(), 'input': {'query': 'hi'}, 'globalPrompt': prompt})
        assert response.status_code == 400


def test_tool_rounds_keep_single_prompt(settings, body):
    body['globalPrompt'] = '使用简短中文'
    events, _, requests = run(settings, body, [tool_stream(), answer()])
    assert events[-1]['type'] == 'run.completed'
    assert len(requests) == 3
    assert 'tools' not in requests[-1]
    for request in requests:
        assert sum(m.get('content') == '用户补充偏好：\n使用简短中文' for m in request['messages']) == 1
        assert request['messages'][1]['role'] == 'user'


def test_chat_budget_includes_global_prompt(settings, body):
    settings.context_token_limit = 1024
    body['globalPrompt'] = 'x' * 1100
    messages = RuntimeService(settings).context(RuntimeRequest.model_validate(body), KnowledgeResult(status='no_match', chunks=[]))
    assert any('x' * 1100 in m.content for m in messages)
    from app.runtime.token_budget import context_tokens
    assert context_tokens([m.model_dump() for m in messages]) > settings.context_token_limit


@pytest.mark.parametrize('prompt', ['', '偏好 {{node-start-1.query}}', '偏' * 4000])
def test_workflow_http_injection_and_no_template_expansion(load_example, monkeypatch, prompt):
    calls = []
    async def model(**kwargs):
        calls.append(kwargs['messages'])
        return ModelResult(content='ok', finishReason='stop')
    monkeypatch.setattr(runtime_adapter, 'call_model', model)
    definition = load_example()
    original = copy.deepcopy(definition)
    with TestClient(app) as client:
        response = client.post('/internal/workflow/run', json={
            'definition': definition, 'input': {'query': '本轮问题'},
            'actor': {'id': 'user-a'}, 'globalPrompt': prompt})
    assert response.status_code == 200
    assert response.json()['status'] == 'SUCCEEDED'
    assert calls[0][0]['content'].startswith('你是一个助手')
    assert calls[0][-1] == {'role': 'user', 'content': '本轮问题'}
    if prompt:
        assert calls[0][1] == {'role': 'user', 'content': '用户补充偏好：\n' + prompt}
    else:
        assert len(calls[0]) == 2
    assert definition == original


def test_concurrent_workflow_runs_isolate_snapshots(load_example, monkeypatch):
    """本分支暂无循环节点，用两个并发工作流验证每轮快照互不串味。"""
    calls = []
    async def model(**kwargs):
        await asyncio.sleep(0)
        messages = kwargs['messages']
        calls.append(messages)
        return ModelResult(content=messages[-1]['content'], finishReason='stop')
    monkeypatch.setattr(runtime_adapter, 'call_model', model)
    definition = load_example()

    async def verify():
        return await asyncio.gather(*[
            execute(definition, {'query': name + '的问题'},
                    RuntimeAdapter(runtime_adapter.runtime_complete, global_prompt=name))
            for name in ['用户甲', '用户乙']
        ])
    results = asyncio.run(verify())
    assert all(result['status'] == 'SUCCEEDED' for result in results)
    assert len(calls) == 2
    for messages in calls:
        name = '用户甲' if '用户甲' in messages[-1]['content'] else '用户乙'
        assert messages[1]['content'] == '用户补充偏好：\n' + name


def test_workflow_budget_includes_global_prompt(settings, monkeypatch):
    settings.context_token_limit = 1024
    async def limited_model(**kwargs):
        return await call_model(**kwargs, settings=settings)
    monkeypatch.setattr(runtime_adapter, 'call_model', limited_model)
    with pytest.raises(ModelError, match='预算'):
        asyncio.run(runtime_adapter.runtime_complete(model='deepseek-flash', system_prompt='S',
            user_prompt='hi', temperature=0.7, max_tokens=128, global_prompt='x' * 1100))
