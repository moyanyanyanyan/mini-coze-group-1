"""模型生成简短任务约束，执行器只验证工具权限，不按问题关键词分派。"""
import json
from contextlib import aclosing

from app.runtime.deepseek import stream_model
from app.runtime.errors import ModelError
from app.runtime.schemas import ToolDefinition, ToolCallBatch

PLAN_TOOL = ToolDefinition(pluginId='__planner__', name='plan_task', description='确认本轮目标和必须实际执行的工具。', parameters={
    'type': 'object', 'properties': {
        'goal': {'type': 'string'},
        'requiredTools': {'type': 'array', 'items': {'type': 'string'}},
        'missingCapabilities': {'type': 'array', 'items': {'type': 'string'}},
        'readyToAnswer': {'type': 'boolean'},
    }, 'required': ['goal', 'requiredTools', 'missingCapabilities', 'readyToAnswer'], 'additionalProperties': False,
})


async def plan_task(value, tools, messages, settings, client, connection, trace):
    available = [{'name': t.name, 'description': t.description, 'parameters': t.parameters} for t in tools]
    instruction = ('先理解当前用户的目的、信息来源要求及历史指代，然后调用 plan_task。只输出简短目标和约束，不输出内部推理。'
                   'requiredTools 只列出满足本轮明确要求必须实际执行的现有工具，不列可能需要的后续工具。'
                   '明确要求联网搜索时选择实际支持关键词搜索的工具，不得用知识库替代；问当前时间则选择时间工具。'
                   '知识库用于需要私有资料或档案依据的问题，不因涉及人名或上一轮查过就强制检索。'
                   '具体角色的身份、外观、性格事实若缺少可靠依据且有相关知识库，应先核实，不要把角色本人误解成其下属或其他同名人物。'
                   '如果 Agent 只给出人物名字，而用户在问角色本人的身份或外貌，优先查询已绑定的同名人物档案以消除歧义；已有可靠资料则不重复查询，一般寒暄无需检索。'
                   '特别注意：仅有人物名字、没有可靠身份与外貌资料且绑定了同名人物档案时，自我外貌评价也需要先消除同名角色歧义，'
                   '此时 readyToAnswer 必须为 false，并选择知识库工具核实，不能凭名字自行补全性别或世界观；这不是一般寒暄。用户明确指定联网时仍以联网来源为准。'
                   '不需要外部信息可返回空列表。缺少能力时写入 missingCapabilities，不能编造工具或搜索结果。'
                   'readyToAnswer 仅在现有信息足够直接回答（例如普通角色闲聊），或缺少能力只能如实说明时为 true；需要执行任何查询或操作时为 false。'
                   '若任务要求先搜索再阅读原文，目标必须保留这两个步骤；在搜索得到相关链接后继续调用网页阅读工具，不能把摘要冒充已阅读的正文。'
                   '\n本轮已授权能力：' + json.dumps(available, ensure_ascii=False))
    plan_messages = [*messages, {'role': 'system', 'content': instruction}]
    batch = None
    planned = value.model_copy(update={'max_tokens': max(512, value.max_tokens)})
    async with aclosing(trace.model(stream_model(planned, settings=settings, client=client, tools=[PLAN_TOOL],
            messages=plan_messages, connection=connection, tool_choice={'type': 'function', 'function': {'name': PLAN_TOOL.name}}), value.model, 0, purpose='planning')) as events:
        async for item in events:
            if isinstance(item, ToolCallBatch):
                batch = item
    if batch is None or len(batch.calls) != 1 or batch.calls[0].name != PLAN_TOOL.name:
        raise ModelError('MODEL_PROTOCOL_ERROR', '模型未生成有效任务计划', 502)
    try:
        plan = json.loads(batch.calls[0].arguments)
        names = {t.name for t in tools}
        if (set(plan) != {'goal', 'requiredTools', 'missingCapabilities', 'readyToAnswer'} or not isinstance(plan['goal'], str)
            or not isinstance(plan['readyToAnswer'], bool) or (plan['readyToAnswer'] and plan['requiredTools'])
            or not isinstance(plan['requiredTools'], list) or len(plan['requiredTools']) > 8
            or any(not isinstance(n, str) or n not in names for n in plan['requiredTools'])
            or not isinstance(plan['missingCapabilities'], list) or any(not isinstance(n, str) for n in plan['missingCapabilities'])):
            raise ValueError('invalid plan')
    except (ValueError, TypeError) as exc:
        raise ModelError('MODEL_PROTOCOL_ERROR', '任务计划请求了不可用能力', 502) from exc
    return plan, batch.usage
