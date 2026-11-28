// src/features/workflow-editor/utils/frontend-validate.ts
import type { Node, Edge } from '@xyflow/react';
import type { StartNodeData, LlmNodeData, EndNodeData, KnowledgeNodeData, PluginNodeData } from '../types/workflow';
import type { PluginToolOption, ValidationError } from '@minicoze/ui/workflow-editor';

const REF = /^[A-Za-z0-9_-]+\.[A-Za-z_][A-Za-z0-9_]*$/;

export function frontendValidate(
  nodes: Node[],
  edges: Edge[],
  pluginTools: PluginToolOption[] = [],
): ValidationError[] {
  const errors: ValidationError[] = [];

  const starts = nodes.filter((n) => n.type === 'start');
  const ends = nodes.filter((n) => n.type === 'end');
  const llms = nodes.filter((n) => n.type === 'llm');
  const knowledgeNodes = nodes.filter((n) => n.type === 'knowledge');
  const pluginNodes = nodes.filter((n) => n.type === 'plugin');

  if (starts.length === 0) {
    errors.push({
      code: 'START_COUNT_INVALID',
      message: '必须有且仅有一个 Start 节点',
    });
  } else if (starts.length > 1) {
    errors.push({
      code: 'START_COUNT_INVALID',
      message: `Start 节点数量为 ${starts.length}，只允许 1 个`,
      nodeId: starts[1].id,
    });
  }

  if (ends.length === 0) {
    errors.push({
      code: 'END_COUNT_INVALID',
      message: '必须有且仅有一个 End 节点',
    });
  } else if (ends.length > 1) {
    errors.push({
      code: 'END_COUNT_INVALID',
      message: `End 节点数量为 ${ends.length}，只允许 1 个`,
      nodeId: ends[1].id,
    });
  }

  // Start 节点输入
  starts.forEach((n) => {
    const data = n.data as unknown as StartNodeData;
    if (!data.inputs || data.inputs.length === 0) {
      errors.push({
        code: 'START_INPUT_REQUIRED',
        message: 'Start 节点至少需要 1 个输入参数',
        nodeId: n.id,
        field: 'data.inputs',
      });
    }
  });

  // LLM 节点必填
  llms.forEach((n) => {
    const data = n.data as unknown as LlmNodeData;
    if (!data.model || !data.model.trim()) {
      errors.push({
        code: 'LLM_MODEL_REQUIRED',
        message: 'LLM 节点模型不能为空',
        nodeId: n.id,
        field: 'data.model',
      });
    }
    if (!data.userPromptTemplate || !data.userPromptTemplate.trim()) {
      errors.push({
        code: 'LLM_PROMPT_REQUIRED',
        message: 'LLM 节点 Prompt 模板不能为空',
        nodeId: n.id,
        field: 'data.userPromptTemplate',
      });
    }
  });

  knowledgeNodes.forEach((n) => {
    const data = n.data as unknown as KnowledgeNodeData;
    if (!data.query || !data.query.trim()) {
      errors.push({
        code: 'KNOWLEDGE_QUERY_REQUIRED',
        message: '知识库节点查询内容不能为空',
        nodeId: n.id,
        field: 'data.query',
      });
    } else if (
      (data.queryMode || 'reference') === 'reference'
      && !REF.test(data.query)
    ) {
      errors.push({
        code: 'INVALID_REFERENCE',
        message: '知识库节点查询必须引用合法的上游变量',
        nodeId: n.id,
        field: 'data.query',
      });
    }
    if (!data.knowledgeBaseIds || data.knowledgeBaseIds.length === 0) {
      errors.push({
        code: 'KNOWLEDGE_BASES_REQUIRED',
        message: '知识库节点至少选择一个知识库',
        nodeId: n.id,
        field: 'data.knowledgeBaseIds',
      });
    }
    if (data.topK !== undefined && !(Number.isInteger(data.topK) && data.topK >= 1 && data.topK <= 5)) {
      errors.push({
        code: 'KNOWLEDGE_TOP_K_OUT_OF_RANGE',
        message: '最大召回数必须是 1～5 的整数',
        nodeId: n.id,
        field: 'data.topK',
      });
    }
    if (data.minScore !== undefined && !(data.minScore >= 0 && data.minScore <= 1)) {
      errors.push({
        code: 'KNOWLEDGE_MIN_SCORE_OUT_OF_RANGE',
        message: '最小匹配度必须在 0～1 之间',
        nodeId: n.id,
        field: 'data.minScore',
      });
    }
  });

  pluginNodes.forEach((n) => {
    const data = n.data as unknown as PluginNodeData;
    const tool = pluginTools.find((item) => item.name === data.toolName);
    if (!data.toolName) {
      errors.push({
        code: 'PLUGIN_TOOL_REQUIRED',
        message: '插件节点需要选择工具',
        nodeId: n.id,
        field: 'data.toolName',
      });
      return;
    }
    // 目录未加载成功时不报“工具不存在”，交给后端执行时判断。
    if (!tool) {
      if (pluginTools.length > 0) {
        errors.push({
          code: 'PLUGIN_TOOL_NOT_FOUND',
          message: `插件工具「${data.toolName}」不存在或已停用`,
          nodeId: n.id,
          field: 'data.toolName',
        });
      }
      return;
    }
    (tool.parameters.required ?? []).forEach((name) => {
      if (!data.inputs?.[name]) {
        errors.push({
          code: 'PLUGIN_INPUT_REQUIRED',
          message: `插件参数「${name}」为必填`,
          nodeId: n.id,
          field: `data.inputs.${name}`,
        });
      }
    });
  });

  // End 节点输出
  ends.forEach((n) => {
    const data = n.data as unknown as EndNodeData;
    if (!data.outputs || data.outputs.length === 0) {
      errors.push({
        code: 'END_OUTPUT_REQUIRED',
        message: 'End 节点至少需要 1 个输出参数',
        nodeId: n.id,
        field: 'data.outputs',
      });
    }
    (data.outputs || []).forEach((o, idx) => {
      const raw = o.valueFrom as unknown;
      const arr: string[] = Array.isArray(raw)
        ? raw
        : typeof raw === 'string' && raw.trim()
          ? [raw.trim()]
          : [];

      if (arr.length === 0) {
        errors.push({
          code: 'INVALID_REFERENCE',
          message: `输出「${o.name}」至少需要勾选一个来源`,
          nodeId: n.id,
          field: `data.outputs[${idx}].valueFrom`,
        });
      }
    });
  });

  // 孤立节点（MVP 简化：每个节点至少有一条连线）
  nodes.forEach((n) => {
    const hasEdge = edges.some(
      (e) => e.source === n.id || e.target === n.id,
    );
    if (!hasEdge && nodes.length > 1) {
      errors.push({
        code: 'ISOLATED_NODE',
        message: `节点「${n.id}」没有连接任何连线`,
        nodeId: n.id,
      });
    }
  });

  return errors;
}
