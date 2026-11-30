import asyncio
import json

import httpx
import pytest

from app.runtime.schemas import KnowledgeResult, RuntimeRequest
from app.runtime.service import RuntimeService
from app.runtime.token_budget import context_tokens
from test_runtime import settings, body, collect, knowledge_stream
from test_tool_loop import Plugins, answer, tool_stream
from test_knowledge_image_answers import IMAGE


def plan(names):
    return tool_stream([('plan', 'plan_task', json.dumps({'goal': '根据用户目的查询', 'requiredTools': names, 'missingCapabilities': [], 'readyToAnswer': not bool(names)}))])


def test_model_plans_authorized_tools_and_runtime_enforces_completion(settings, body):
    body.update(planTools=True, reportContextUsage=True)
    body['agentConfig']['pluginIds'] = ['plugin_echo']
    plugins = Plugins()
    requests = []
    reviewed = tool_stream([('review', 'review_answer', json.dumps({'action': 'accept', 'reason': '符合要求', 'nextTools': [], 'identityMatches': True, 'factsSupported': True, 'unsupportedClaims': []}))])
    responses = [plan(['echo_text']), tool_stream(), answer(), answer(), reviewed]
    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, content=responses[len(requests)-1], headers={'content-type': 'text/event-stream'})
    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await collect(RuntimeService(settings, plugins=plugins, client=client), body)
    events = asyncio.run(verify())
    assert events[-1]['type'] == 'run.completed'
    assert requests[0]['tool_choice']['function']['name'] == 'plan_task'
    assert requests[1]['tool_choice']['function']['name'] == 'echo_text'
    assert requests[2]['tool_choice'] == 'auto'
    assert 'tools' not in requests[3]
    assert requests[4]['tool_choice']['function']['name'] == 'review_answer'
    assert len(plugins.calls) == 1
    usage = [e['data'] for e in events if e['type'] == 'context.updated']
    assert usage[0]['maxTokens'] == 100000
    assert usage[-1]['source'] == 'actual' and usage[-1]['usedTokens'] == 20
    assert events[-1]['data']['usage']['totalTokens'] == 89


def test_planner_cannot_invent_unbound_search_tool(settings, body):
    body.update(planTools=True)
    body['agentConfig']['pluginIds'] = ['plugin_echo']
    plugins = Plugins()
    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, content=plan(['search_web']), headers={'content-type': 'text/event-stream'}))) as client:
            return await collect(RuntimeService(settings, plugins=plugins, client=client), body)
    events = asyncio.run(verify())
    assert events[-1]['type'] == 'run.failed'
    assert events[-1]['data']['code'] == 'MODEL_PROTOCOL_ERROR'
    assert plugins.calls == []


def test_over_100k_history_is_summarized_before_answer_without_losing_current_question(settings, body):
    body['history'] = [{'id': f'{role}{i}', 'role': role, 'content': ('已确认事实。' if role == 'assistant' else '用户旧需求。') * 600}
                       for i in range(20) for role in ('user', 'assistant')]
    body['message'] = '请继续当前任务，保留来源'
    body['reportContextUsage'] = True
    calls = []
    def handler(request):
        payload = json.loads(request.content)
        calls.append(payload)
        assert context_tokens(payload['messages'], model=payload['model']) + payload['max_tokens'] <= 100000
        return httpx.Response(200, content=answer(), headers={'content-type': 'text/event-stream'})
    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await collect(RuntimeService(settings, client=client), body)
    events = asyncio.run(verify())
    assert events[-1]['type'] == 'run.completed'
    assert len(calls) > 1
    assert calls[-1]['messages'][-1]['content'] == body['message']
    assert any('历史摘要' in m['content'] for m in calls[-1]['messages'])
    assert any(e['type'] == 'context.updated' and e['data']['compressed'] for e in events)


def test_tool_output_over_remaining_budget_is_compacted_without_reexecution(settings, body):
    settings.context_token_limit = 6000
    body['agentConfig']['pluginIds'] = ['plugin_echo']
    class LongPlugin(Plugins):
        async def execute(self, request):
            result = await super().execute(request)
            return result.model_copy(update={'output': {'url': 'https://example.com/source', 'content': '正文事实' * 600}})
    plugin = LongPlugin()
    count = 0
    def handler(request):
        nonlocal count
        count += 1
        return httpx.Response(200, content=tool_stream() if count == 1 else answer(), headers={'content-type': 'text/event-stream'})
    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await collect(RuntimeService(settings, plugins=plugin, client=client), body)
    events = asyncio.run(verify())
    assert events[-1]['type'] == 'run.completed'
    assert len(plugin.calls) == 1
    assert count > 2


def test_multiple_picture_sources_retain_text_and_citations(settings, body):
    configured = settings.model_copy(update={'vision_enabled': True, 'vision_model': 'test-vl', 'vision_api_key': settings.deepseek_api_key})
    body['agentConfig']['knowledgeBaseIds'] = ['kb']
    class Knowledge:
        async def get_context(self, request):
            return KnowledgeResult(status='matched', chunks=[{'citation': {'knowledgeBaseId': 'kb', 'documentId': f'd{i}', 'chunkId': f'c{i}', 'title': f'来源{i}'}, 'content': '同一原图', 'score': .8,
                'imageDataUrl': IMAGE, 'imageTokens': 1028} for i in range(2)])
    calls = []
    def handler(request):
        payload = json.loads(request.content)
        calls.append(payload)
        if not payload.get('tools'):
            assert IMAGE not in json.dumps(payload)
            assert any('[c0]' in m['content'] and '[c1]' in m['content'] for m in payload['messages'])
        return httpx.Response(200, content=knowledge_stream() if len(calls) == 1 else answer(), headers={'content-type': 'text/event-stream'})
    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await collect(RuntimeService(configured, knowledge=Knowledge(), client=client), body)
    events = asyncio.run(verify())
    assert events[-1]['type'] == 'run.completed'
    assert len(events[-1]['data']['citations']) == 2


def test_retrieval_selects_complete_chunks_using_remaining_context(settings, body):
    settings.context_token_limit = 7000
    body['agentConfig']['knowledgeBaseIds'] = ['kb']
    class Knowledge:
        async def get_context(self, request):
            return KnowledgeResult(status='matched', chunks=[{'citation': {'knowledgeBaseId': 'kb', 'documentId': 'doc', 'chunkId': f'c{i}', 'title': '资料'},
                'content': '完整片段' * 200, 'score': .9 - i * .1} for i in range(5)])
    count = 0
    def handler(request):
        nonlocal count
        count += 1
        assert context_tokens(json.loads(request.content)['messages']) < 7000
        return httpx.Response(200, content=knowledge_stream() if count == 1 else answer(), headers={'content-type': 'text/event-stream'})
    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await collect(RuntimeService(settings, knowledge=Knowledge(), client=client), body)
    events = asyncio.run(verify())
    assert events[-1]['type'] == 'run.completed'
    assert 0 < len(events[-1]['data']['citations']) < 5


@pytest.mark.parametrize('args', [{}, {'query': '菜单、菜名、价格'}, {'knowledgeBaseIds': ['kb1']},
                                  {'knowledgeBaseIds': []}, {'unknown': True}])
def test_menu_search_scope_is_owned_by_runtime(settings, body, args):
    body['message'] = '店里有什么菜？'
    body['agentConfig']['knowledgeBaseIds'] = ['kb1', 'kb2']
    body['agentConfig']['knowledgeBases'] = [{'id': 'kb1', 'name': '原著'}, {'id': 'kb2', 'name': '酒食牌'}]
    lookups = []
    class Knowledge:
        async def get_context(self, request):
            lookups.append((request.knowledgeBaseIds, request.query))
            return KnowledgeResult(status='no_match', chunks=[])

    def handler(request):
        payload = json.loads(request.content)
        if payload.get('tools') and not any(m['role'] == 'tool' for m in payload['messages']):
            definition = payload['tools'][0]['function']
            assert set(definition['parameters']['properties']) == {'query'}
            assert definition['parameters']['additionalProperties'] is False
            assert '酒食牌' in definition['description'] and 'kb2' not in definition['description']
            data = tool_stream([('lookup', 'search_bound_knowledge', json.dumps(args))])
        else:
            data = answer()
        return httpx.Response(200, content=data, headers={'content-type': 'text/event-stream'})

    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await collect(RuntimeService(settings, knowledge=Knowledge(), client=client), body)
    events = asyncio.run(verify())
    if args.keys() - {'query'}:
        assert events[-1]['type'] == 'run.failed'
        assert events[-1]['data']['code'] == 'TOOL_INVALID_ARGUMENTS'
        assert '搜索参数无效' in events[-1]['data']['message']
        assert lookups == []
    else:
        assert events[-1]['type'] == 'run.completed'
        assert lookups == [(['kb1', 'kb2'], args.get('query', body['message']))]


def test_no_bound_base_exposes_no_search_tool(settings, body):
    body['message'] = '店里有什么菜？'
    def handler(request):
        assert not json.loads(request.content).get('tools')
        return httpx.Response(200, content=answer(), headers={'content-type': 'text/event-stream'})
    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await collect(RuntimeService(settings, client=client), body)
    events = asyncio.run(verify())
    assert events[-1]['type'] == 'run.completed'
    assert not any(e['type'].startswith('knowledge.') for e in events)


def test_single_long_retrieval_chunk_is_summarized_instead_of_discarded(settings, body):
    settings.context_token_limit = 7000
    body['agentConfig']['knowledgeBaseIds'] = ['kb']
    class Knowledge:
        async def get_context(self, request):
            return KnowledgeResult(status='matched', chunks=[{'citation': {'knowledgeBaseId': 'kb', 'documentId': 'd', 'chunkId': 'long', 'title': '长资料'},
                'content': '资料事实' * 4000, 'score': .9}])
    count = 0
    def handler(request):
        nonlocal count
        count += 1
        return httpx.Response(200, content=knowledge_stream() if count == 1 else answer(), headers={'content-type': 'text/event-stream'})
    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await collect(RuntimeService(settings, knowledge=Knowledge(), client=client), body)
    events = asyncio.run(verify())
    assert events[-1]['type'] == 'run.completed'
    assert events[-1]['data']['citations'][0]['chunkId'] == 'long'
    assert count > 2
