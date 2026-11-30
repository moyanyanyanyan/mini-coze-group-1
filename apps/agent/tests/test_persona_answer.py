import asyncio
import json

import httpx
import pytest

from app.runtime.service import RuntimeService
from app.runtime.schemas import KnowledgeResult
from test_runtime import settings, body, collect
from test_tool_loop import Plugins, tool_stream, wire
from test_knowledge_image_answers import IMAGE


def text(value):
    return wire([{'choices': [{'delta': {'content': value}, 'finish_reason': 'stop'}],
                  'usage': {'prompt_tokens': 20, 'completion_tokens': 5, 'total_tokens': 25}}])


def plan(required=(), ready=False):
    return tool_stream([('plan', 'plan_task', json.dumps({'goal': '遵照用户的目的完成任务', 'requiredTools': list(required),
                        'missingCapabilities': [], 'readyToAnswer': ready}))])


def review(action='accept', next_tools=()):
    return tool_stream([('review', 'review_answer', json.dumps({'action': action, 'reason': '保持米提亚身份，依据真实结果回答', 'nextTools': list(next_tools), 'identityMatches': action != 'rewrite', 'factsSupported': True, 'unsupportedClaims': []}))])


def run_case(settings, body, responses, *, knowledge=None):
    body['planTools'] = True
    body['agentConfig']['systemPrompt'] = '你是米提亚，用米提亚的口吻和我说话'
    body['agentConfig']['pluginIds'] = ['plugin_echo']
    plugin = Plugins()
    requests = []
    def handler(request):
        requests.append(json.loads(request.content))
        assert len(requests) <= len(responses), '出现了未预期的重复请求'
        if isinstance(responses[len(requests)-1], Exception):
            raise responses[len(requests)-1]
        return httpx.Response(200, content=responses[len(requests)-1], headers={'content-type': 'text/event-stream'})
    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await collect(RuntimeService(settings, knowledge=knowledge, plugins=plugin, client=client), body)
    return asyncio.run(verify()), requests, plugin


def test_persona_review_is_advisory_and_delivers_the_generated_answer(settings, body):
    body['message'] = '你觉得你漂亮吗'
    body['globalPrompt'] = '回复简短'
    events, requests, plugin = run_case(settings, body, [plan(ready=True), text('我是AI助手，没有实体'), review('rewrite')])
    assert events[-1]['type'] == 'run.completed'
    assert events[-1]['data']['content'] == '我是AI助手，没有实体'
    assert plugin.calls == []
    assert ''.join(e['data']['content'] for e in events if e['type'] == 'message.delta') == '我是AI助手，没有实体'
    assert len(requests) == 3
    for payload in (requests[1],):
        assert 'tools' not in payload and 'tool_choice' not in payload
        assert '你是米提亚，用米提亚的口吻和我说话' in payload['messages'][0]['content']
        assert any(m.get('content') == '用户补充偏好：\n回复简短' for m in payload['messages'])
    stages = [s for s in events[-1]['data']['stages'] if s['kind'] == 'model']
    assert [s['purpose'] for s in stages] == ['planning', 'answer', 'review']


def test_persona_rejection_delivers_tool_answer_without_repeating_generation_or_tools(settings, body):
    events, requests, plugin = run_case(settings, body, [plan(['echo_text']), tool_stream(), text('内部执行草稿：我是AI助手'),
        text('我是AI助手，已拿到你好'), review('rewrite')])
    assert events[-1]['type'] == 'run.completed'
    assert len(plugin.calls) == 1
    assert '内部执行草稿' in json.dumps(requests[3], ensure_ascii=False)
    assert '内部执行草稿' not in json.dumps(requests[4], ensure_ascii=False)
    assert events[-1]['data']['content'] == '我是AI助手，已拿到你好'
    assert len(requests) == 5
    assert not any('内部执行草稿' in e['data'].get('content', '') for e in events)
    for payload in (requests[3],):
        assert 'tools' not in payload
        assert not any(m.get('tool_calls') or m['role'] == 'tool' for m in payload['messages'])
        assert any('echoed' in m.get('content', '') and '你好' in m['content'] for m in payload['messages'])


def test_review_suggestion_to_continue_does_not_withhold_answer_or_append_tools(settings, body):
    events, requests, plugin = run_case(settings, body, [plan(['echo_text']), tool_stream(), text('第一次执行草稿'),
        text('信息不足'), review('continue', ['echo_text'])])
    assert events[-1]['type'] == 'run.completed'
    assert [c.toolCallId for c in plugin.calls] == ['call_1']
    assert len(requests) == 5
    assert events[-1]['data']['content'] == '信息不足'


def test_review_cannot_request_an_unbound_tool(settings, body):
    events, _, plugin = run_case(settings, body, [plan(ready=True), text('没有资料'), review('continue', ['unbound_search'])])
    assert events[-1]['type'] == 'run.failed'
    assert events[-1]['data']['code'] == 'MODEL_PROTOCOL_ERROR'
    assert plugin.calls == []


def test_transient_review_timeout_retries_only_review_without_repeating_tools(settings, body):
    events, requests, plugin = run_case(settings, body, [plan(['echo_text']), tool_stream(), text('事实已收集'),
        text('米提亚收到了：你好。'), httpx.ReadTimeout('transient'), review()])
    assert events[-1]['type'] == 'run.completed'
    assert len(plugin.calls) == 1
    assert len([r for r in requests if r.get('tool_choice') == {'type': 'function', 'function': {'name': 'review_answer'}}]) == 2


def test_empty_answer_still_fails_instead_of_becoming_success(settings, body):
    events, _, plugin = run_case(settings, body, [plan(ready=True), text(''), text('')])
    assert events[-1]['type'] == 'run.failed'
    assert events[-1]['data']['code'] == 'MODEL_EMPTY_RESPONSE'
    assert not any(e['type'] in ('run.completed', 'message.delta') for e in events)
    assert plugin.calls == []


def test_negative_identity_and_fact_flags_do_not_block_nonempty_answer(settings, body):
    invalid_accept = tool_stream([('review', 'review_answer', json.dumps({'action': 'accept', 'reason': '出现无依据身份', 'nextTools': [],
        'identityMatches': False, 'factsSupported': False, 'unsupportedClaims': ['人物的祭司']}))])
    events, requests, _ = run_case(settings, body, [plan(ready=True), text('我是米提亚的祭司'), invalid_accept])
    assert events[-1]['type'] == 'run.completed'
    assert events[-1]['data']['content'] == '我是米提亚的祭司'
    assert len(requests) == 3


def test_old_default_ai_reply_does_not_replace_current_persona(settings, body):
    body['history'] = [{'id': 'u1', 'role': 'user', 'content': '你是谁'}, {'id': 'a1', 'role': 'assistant', 'content': '我是AI助手，没有实体。'}]
    events, requests, _ = run_case(settings, body, [plan(ready=True), text('我是米提亚。'), review()])
    assert events[-1]['data']['content'] == '我是米提亚。'
    assert '你是米提亚' in requests[1]['messages'][0]['content']
    assert '历史中与当前人设冲突' in requests[1]['messages'][0]['content']
    assert requests[1]['messages'][-2] == {'role': 'assistant', 'content': '我是AI助手，没有实体。'}


@pytest.mark.parametrize('lookup', [False, True], ids=['accept-recommendation', 'quote-source'])
def test_final_answer_keeps_sources_above_conversation(settings, body, lookup):
    question = '书里的原句是什么？' if lookup else '那就这个吧'
    body.update(message=question, referenceContext='[old] 红楼梦旧资料', historySummary='之前聊到了药方', globalPrompt='回答简短')
    body['agentConfig']['knowledgeBaseIds'] = ['kb']
    history = [
        {'role': 'user', 'content': '刚才说到什么？'},
        {'role': 'assistant', 'content': '说到了黛玉服药。'},
        {'role': 'user', 'content': '累累'},
        {'role': 'assistant', 'content': '来份红枣窝窝头？'},
    ]
    body['history'] = [dict(message, id=str(i)) for i, message in enumerate(history)]
    current = {'role': 'user', 'content': question}
    class Knowledge:
        async def get_context(self, request):
            assert lookup and request.knowledgeBaseIds == ['kb']
            return KnowledgeResult(status='matched', chunks=[{'citation': {'knowledgeBaseId': 'kb', 'documentId': 'd',
                'chunkId': 'new', 'title': '红楼梦', 'position': {'page': 3}}, 'content': '如今还是吃人参养荣丸。', 'score': .9}])

    if lookup:
        responses = [plan(['search_bound_knowledge']), tool_stream([('lookup', 'search_bound_knowledge', '{}')]),
                     text('内部查询草稿'), text('如今还是吃人参养荣丸。'), review()]
    else:
        responses = [plan(ready=True), text('红枣窝窝头一份。'), review()]
    events, requests, plugin = run_case(settings, body, responses, knowledge=Knowledge())
    assert events[-1]['type'] == 'run.completed' and plugin.calls == []
    messages = requests[-2]['messages']
    assert messages[-5:] == [*history, current]
    assert json.dumps(messages, ensure_ascii=False).count(question) == 1
    prefix = [message['content'] for message in messages[:-5]]
    assert '回答简短' in prefix[1] and '之前聊到了药方' in prefix[2] and '[old]' in prefix[3]
    if lookup:
        assert '[new]' in prefix[4] and '如今还是吃人参养荣丸。' in prefix[4] and "'page': 3" in prefix[4]
        assert '工具返回' in prefix[5] and '内部查询草稿' in prefix[6]
        assert events[-1]['data']['citations'][0]['chunkId'] == 'new'
    else:
        assert len(prefix) == 4
    review_payload = json.loads(requests[-1]['messages'][1]['content'])
    assert review_payload['context'][-5:] == [*history, current]
    assert '内部查询草稿' not in str(review_payload['context'])


def test_repeated_question_preserves_previous_turn(settings, body):
    body['history'] = [{'id': 'u', 'role': 'user', 'content': body['message']},
                       {'id': 'a', 'role': 'assistant', 'content': '上一次回答'}]
    _, requests, _ = run_case(settings, body, [plan(ready=True), text('再回答一次'), review()])
    assert requests[1]['messages'][-3:] == [
        {'role': 'user', 'content': body['message']}, {'role': 'assistant', 'content': '上一次回答'},
        {'role': 'user', 'content': body['message']}]


def test_final_budget_preserves_original_image_and_latest_exchange(settings, body):
    from app.runtime.context_compaction import fit_tool_context
    from app.runtime.schemas import ModelInput, RuntimeRequest

    request = RuntimeRequest.model_validate(body)
    value = ModelInput(model=request.agentConfig.model, messages=[{'role': 'user', 'content': request.message}], max_tokens=128)
    settings.context_token_limit = 4200
    picture = {'role': 'user', 'content': [{'type': 'text', 'text': '原图来源'},
                                           {'type': 'image_url', 'image_url': {'url': IMAGE}}]}
    latest = [{'role': 'user', 'content': '累累'}, {'role': 'assistant', 'content': '来份红枣窝窝头？'},
              {'role': 'user', 'content': request.message}]
    messages = [{'role': 'system', 'content': '按资料回答'}, picture, {'role': 'user', 'content': '旧话题' * 800},
                {'role': 'assistant', 'content': '旧回复' * 800}, *latest]
    def summarize(request):
        assert IMAGE not in request.content.decode()
        return httpx.Response(200, content=text('早先讨论过旧话题'), headers={'content-type': 'text/event-stream'})

    async def verify():
        async with httpx.AsyncClient(transport=httpx.MockTransport(summarize)) as client:
            assert await fit_tool_context(messages, [], value, request, settings, client, None, history_start=2)
    asyncio.run(verify())
    assert messages[1] == picture and messages[-3:] == latest
    assert '早先讨论过旧话题' in messages[2]['content']


def test_execution_and_final_answer_share_saved_picture_description(settings, body):
    configured = settings.model_copy(update={'vision_enabled': True, 'vision_model': 'test-vl', 'vision_api_key': settings.deepseek_api_key})
    body['agentConfig']['knowledgeBaseIds'] = ['kb']
    class Knowledge:
        async def get_context(self, request):
            return KnowledgeResult(status='matched', chunks=[{'citation': {'knowledgeBaseId': 'kb', 'documentId': 'd', 'chunkId': 'pic', 'title': '原图'},
                'content': '资料原文', 'score': .9, 'imageDataUrl': IMAGE, 'imageTokens': 1028}])
    events, requests, _ = run_case(configured, body, [plan(['search_bound_knowledge']),
        tool_stream([('lookup', 'search_bound_knowledge', '{}')]), text('内部资料已收集'), text('资料里这样描述。'), review()], knowledge=Knowledge())
    assert events[-1]['type'] == 'run.completed'
    assert requests[2]['model'] == body['agentConfig']['model']
    assert IMAGE not in json.dumps(requests[2])
    final = requests[3]
    assert final['model'] == body['agentConfig']['model'] and 'tools' not in final
    assert IMAGE not in json.dumps(final)
    assert any('[pic]' in m['content'] and '资料原文' in m['content'] for m in final['messages'])
    assert requests[4]['model'] == body['agentConfig']['model']
    assert IMAGE not in json.dumps(events)
