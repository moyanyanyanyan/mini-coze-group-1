"""Workflow-owned boundary. Runtime owner supplies the callable via app.state.

Callable: async (*, model, system_prompt, user_prompt, temperature, max_tokens, global_prompt="")
    -> {"text": str, "usage": optional dict, "finishReason": optional str}
Knowledge callable: async (*, query, knowledge_base_ids, top_k, min_score, node_id, context)
    -> {"status": "HIT"|"NO_HIT", "hits": list[dict]}
Tool callable: async (*, plugin_id, tool_name, arguments, node_id, context)
    -> {"status": "succeeded", "output": JSON} | {"status": "failed", "error": {"code", "message"}}
No fallback to a mock or duplicate model client is allowed in production.
"""

import asyncio
import json
import math

from app.runtime import ModelError, call_model
from app.runtime.prompts import prompt_prefix

# Slightly above MODEL_TIMEOUT_SECONDS so Runtime reports its own timeout first.
TIMEOUT_SECONDS = 65
# 插件服务自身超时 15 秒，这里留出网络余量。
TOOL_TIMEOUT_SECONDS = 20
# 与 Runtime Tool Call 循环的单次结果上限一致。
TOOL_RESULT_CHARS = 16000
# 插件服务失败码 → 工作流节点错误码。
TOOL_ERRORS = {
    "TOOL_NOT_FOUND": "PLUGIN_TOOL_NOT_FOUND",
    "INVALID_ARGUMENTS": "PLUGIN_INVALID_ARGUMENTS",
    "TOOL_EXEC_ERROR": "PLUGIN_EXECUTION_FAILED",
    "TIMEOUT": "PLUGIN_TIMEOUT",
}


async def runtime_complete(*, model, system_prompt, user_prompt, temperature, max_tokens, global_prompt=""):
    """把节点参数转换为 Runtime call_model 调用；Runtime 超时转为 TimeoutError。"""
    messages = [message.model_dump() for message in prompt_prefix(system_prompt, global_prompt)]
    messages.append({"role": "user", "content": user_prompt})
    try:
        result = await call_model(
            model=model,
            messages=messages,
            temperature=temperature,
            max_tokens=max_tokens,
        )
    except ModelError as exc:
        if exc.code == "MODEL_TIMEOUT":
            raise TimeoutError from exc
        raise
    return {
        "text": result.content,
        "finishReason": result.finishReason,
        "usage": result.usage.model_dump() if result.usage else None,
    }


class RuntimeAdapter:
    def __init__(self, complete=None, retrieve=None, context=None, call_tool=None, *, global_prompt=""):
        self.complete = complete
        self.retrieve = retrieve
        self.context = context or {}
        self.tool = call_tool
        # 每轮独立保存快照，循环节点复用，不能写入共享 app.state。
        self.global_prompt = global_prompt

    async def invoke(self, **kwargs):
        if self.complete is None:
            raise RuntimeError("Runtime completion provider is not installed")
        if self.global_prompt.strip():
            kwargs["global_prompt"] = self.global_prompt
        result = await asyncio.wait_for(
            self.complete(**kwargs), timeout=TIMEOUT_SECONDS
        )
        if not isinstance(result, dict) or not isinstance(result.get("text"), str):
            raise RuntimeError("Invalid Runtime result")
        return {
            "text": result["text"],
            **(
                {"finishReason": result["finishReason"]}
                if isinstance(result.get("finishReason"), str)
                else {}
            ),
            **(
                {"usage": result["usage"]}
                if isinstance(result.get("usage"), dict)
                else {}
            ),
        }

    async def search_knowledge(self, **kwargs):
        if self.retrieve is None:
            raise RuntimeError("Knowledge retrieval provider is not installed")
        result = await asyncio.wait_for(
            self.retrieve(**kwargs, context=self.context), timeout=10
        )
        if not isinstance(result, dict) or result.get("status") not in ("HIT", "NO_HIT"):
            raise ModelError("KNOWLEDGE_PROTOCOL_ERROR", "知识库检索结果格式错误", 502)
        if not isinstance(result.get("hits"), list):
            raise ModelError("KNOWLEDGE_PROTOCOL_ERROR", "知识库检索结果格式错误", 502)
        for hit in result["hits"]:
            if (
                not isinstance(hit, dict)
                or not all(
                    isinstance(hit.get(key), str) and hit[key].strip()
                    for key in (
                        "knowledgeBaseId",
                        "documentId",
                        "chunkId",
                        "documentTitle",
                        "content",
                    )
                )
                or not isinstance(hit.get("score"), (int, float))
                or not math.isfinite(hit["score"])
            ):
                raise ModelError("KNOWLEDGE_PROTOCOL_ERROR", "知识库命中结果格式错误", 502)
        if (result["status"] == "HIT") != bool(result["hits"]):
            raise ModelError("KNOWLEDGE_PROTOCOL_ERROR", "知识库检索状态与结果不一致", 502)
        if len(result["hits"]) > kwargs.get("top_k", 5):
            raise ModelError("KNOWLEDGE_PROTOCOL_ERROR", "知识库命中数量超过请求上限", 502)
        total_chars = 0
        for hit in result["hits"]:
            if len(hit["content"]) > 6000:
                raise ModelError("KNOWLEDGE_PROTOCOL_ERROR", "单条知识片段超过长度限制", 502)
            total_chars += len(hit["content"])
        if total_chars > 12000:
            raise ModelError("KNOWLEDGE_PROTOCOL_ERROR", "知识库上下文超过长度限制", 502)
        return result

    async def call_tool(self, **kwargs):
        """执行插件工具并返回其输出；失败一律抛出带 PLUGIN_* 错误码的 ModelError。"""
        if self.tool is None:
            raise ModelError("PLUGIN_UNAVAILABLE", "插件 Provider 未安装", 503)
        try:
            result = await asyncio.wait_for(
                self.tool(**kwargs, context=self.context), timeout=TOOL_TIMEOUT_SECONDS
            )
        except ModelError as exc:
            if exc.code == "TOOL_TIMEOUT":
                raise ModelError("PLUGIN_TIMEOUT", "插件工具执行超时", 504) from exc
            raise ModelError("PLUGIN_UNAVAILABLE", "插件服务不可用", 502) from exc
        status = result.get("status") if isinstance(result, dict) else None
        if status == "failed":
            code = (result.get("error") or {}).get("code") if isinstance(result.get("error"), dict) else None
            raise ModelError(TOOL_ERRORS.get(code, "PLUGIN_EXECUTION_FAILED"), "插件工具执行失败", 502)
        if status != "succeeded" or "output" not in result:
            raise ModelError("PLUGIN_UNAVAILABLE", "插件结果格式错误", 502)
        if len(json.dumps(result["output"], ensure_ascii=False)) > TOOL_RESULT_CHARS:
            raise ModelError("PLUGIN_RESULT_TOO_LARGE", "插件工具返回结果超过长度限制", 502)
        return result["output"]
