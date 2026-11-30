import asyncio
import json

import httpx
import pytest

from app.runtime.knowledge_images import image_token_budget
from app.runtime.schemas import KnowledgeResult
from app.runtime.service import RuntimeService
from test_runtime import settings, body, collect, stream_bytes, knowledge_stream
from test_tool_loop import Plugins, tool_stream, answer

IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ8sAAAAASUVORK5CYII="


class VisualKnowledge:
    async def get_context(self, request):
        assert request.includeImages is False
        return KnowledgeResult(status="matched", chunks=[{
            "citation": {"knowledgeBaseId": "kb", "documentId": "doc", "chunkId": "picture", "title": "米提亚原图", "position": {"slideNumber": 5}},
            "content": "没有提到颜色和飞鸟的说明", "score": 0.8,
            "imageDataUrl": IMAGE, "imageTokens": image_token_budget(IMAGE),
        }])


@pytest.mark.parametrize("with_tools", [False, True])
def test_image_description_reaches_chat_model_and_survives_tool_round(settings, body, with_tools):
    async def verify():
        configured = settings.model_copy(update={"vision_enabled": True, "vision_model": "test-vl", "vision_base_url": "https://vision.example/v1", "vision_api_key": settings.deepseek_api_key})
        body["agentConfig"]["knowledgeBaseIds"] = ["kb"]
        if with_tools:
            body["agentConfig"]["pluginIds"] = ["plugin_echo"]
        requests = []
        def handler(request):
            payload = json.loads(request.content)
            requests.append(payload)
            if len(requests) == 1:
                assert payload["model"] == body["agentConfig"]["model"]
                return httpx.Response(200, content=knowledge_stream(), headers={"content-type": "text/event-stream"})
            if payload.get('tools'):
                assert payload['model'] == body['agentConfig']['model']
                assert IMAGE not in json.dumps(payload)
                response = tool_stream() if with_tools and len(requests) == 2 else answer()
            else:
                assert payload["model"] == body["agentConfig"]["model"]
                assert IMAGE not in json.dumps(payload)
                assert any("[picture]" in m["content"] and "没有提到颜色和飞鸟的说明" in m["content"] for m in payload["messages"])
                assert not any(m.get('tool_calls') or m['role'] == 'tool' for m in payload['messages'])
                response = answer()
            return httpx.Response(200, content=response, headers={"content-type": "text/event-stream"})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            events = await collect(RuntimeService(configured, knowledge=VisualKnowledge(), plugins=Plugins(), client=client), body)
        assert events[-1]["type"] == "run.completed"
        assert len(requests) == (4 if with_tools else 3)
        assert IMAGE not in json.dumps(events)
        model_stages = [stage for stage in events[-1]["data"]["stages"] if stage["kind"] == "model"]
        assert model_stages
        assert model_stages[-1]["model"] == body["agentConfig"]["model"]
        assert model_stages[-1]["purpose"] == "answer"
        assert all(stage["model"] == body["agentConfig"]["model"] for stage in model_stages[:-1])
    asyncio.run(verify())


def test_saved_description_is_usable_without_visual_answer_model(settings, body):
    async def verify():
        body["agentConfig"]["knowledgeBaseIds"] = ["kb"]
        responses = iter([knowledge_stream(), answer(), answer()])
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(
                200, content=next(responses), headers={"content-type": "text/event-stream"}))) as client:
            events = await collect(RuntimeService(settings, knowledge=VisualKnowledge(), client=client), body)
        assert events[-1]["type"] == "run.completed"
        assert events[-1]["data"]["citations"][0]["position"] == {"slideNumber": 5}
    asyncio.run(verify())


@pytest.mark.parametrize("value", ["https://example.com/a.png", "data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,bad!"])
def test_images_are_inline_supported_files_without_remote_fetch(value):
    with pytest.raises(Exception, match="知识库原图"):
        image_token_budget(value)
