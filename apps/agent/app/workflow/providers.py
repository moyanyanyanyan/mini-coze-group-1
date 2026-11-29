"""工作流节点依赖的外部能力 Provider，由 main.py 安装到 app.state。

只通过 NestJS 内部接口调用知识库、插件模块，不读它们的表。
"""

import uuid

from app.config import Settings
from app.runtime.errors import ModelError
from app.runtime.http_providers import HttpPluginProvider, RetrievalResult, backend_request
from app.runtime.schemas import ToolRequest

# 知识库模块提供的工作流专用检索接口，按运行者 workspace 授权。
WORKFLOW_RETRIEVAL_PATH = "/internal/knowledge/workflow-retrieval"


def http_retrieve(settings: Settings):
    """按工作流检索契约调用 NestJS 知识库模块。"""

    async def retrieve(*, query, knowledge_base_ids, top_k, min_score, node_id=None, context):
        token = settings.internal_service_token.get_secret_value()
        if not token.strip():
            raise ModelError("KNOWLEDGE_NOT_CONFIGURED", "知识库服务凭证未配置", 503)
        payload = {
            "actorId": context.get("actorId"),
            "workspaceId": context.get("workspaceId"),
            "workflowId": context.get("workflowId"),
            "runId": context.get("runId"),
            "nodeId": node_id,
            "knowledgeBaseIds": knowledge_base_ids,
            "query": query,
            "topK": top_k,
            "minScore": min_score,
        }
        data = await backend_request(settings, None, "KNOWLEDGE", "POST", WORKFLOW_RETRIEVAL_PATH,
                                     {"Authorization": "Bearer " + token}, json=payload)
        try:
            return RetrievalResult.model_validate(data).model_dump(exclude_none=True)
        except (ValueError, TypeError) as exc:
            raise ModelError("KNOWLEDGE_PROTOCOL_ERROR", "知识库检索结果格式错误", 502) from exc

    return retrieve


def http_call_tool(settings: Settings):
    """复用 Runtime 的插件 Provider 调用 POST /api/tools/execute。

    插件接口要求 agentId 且只用于审计，工作流传 workflow:<workflowId>。
    """
    provider = HttpPluginProvider(settings)

    async def call_tool(*, plugin_id, tool_name, arguments, node_id=None, context):
        run_id = str(context.get("runId") or "")
        request = ToolRequest(
            runId=run_id,
            actorId=str(context.get("actorId") or ""),
            agentId=f"workflow:{context.get('workflowId') or ''}",
            toolCallId=f"{run_id}:{node_id}:{uuid.uuid4().hex[:8]}",
            toolName=tool_name,
            arguments=arguments,
        )
        result = await provider.execute(request)
        return result.model_dump()

    return call_tool
