// 工作流画布与运行结果的展示契约；应用 API 类型独立维护。

export type NodeType = 'start' | 'llm' | 'knowledge' | 'plugin' | 'end' | 'condition' | 'loop';

export type FieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'array<string>'
  | 'array<number>'
  | 'array<boolean>';

// ---------- Start ----------
export interface StartInput {
  name: string;
  type: FieldType;
  required: boolean;
  description?: string;
  defaultValue?: unknown;
}

export interface StartNodeData {
  label?: string;
  inputs: StartInput[];
}

// ---------- LLM ----------
export interface LlmNodeData {
  label?: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
  userPromptTemplate: string;
  outputs?: Array<{ name: 'text'; type: 'string' }>;
}

export interface KnowledgeNodeData {
  label?: string;
  query: string;
  queryMode?: 'reference' | 'literal';
  knowledgeBaseIds: string[];
  topK?: number;
  minScore?: number;
  outputs?: Array<{ name: string; type: FieldType }>;
}

/** 面板可选的知识库。 */
export interface KnowledgeBaseOption {
  id: string;
  name: string;
}

// ---------- Plugin ----------
export type PluginInput =
  | { mode: 'reference'; value: string }
  | { mode: 'literal'; value: string | number | boolean };

export interface PluginNodeData {
  label?: string;
  pluginId: string;
  toolName: string;
  inputs: Record<string, PluginInput>;
  outputs?: Array<{ name: 'text'; type: 'string' }>;
}

/** 插件目录中的一个工具，parameters 为 JSON Schema。 */
export interface PluginToolOption {
  pluginId: string;
  pluginTitle: string;
  name: string;
  description: string;
  parameters: {
    properties?: Record<string, { type?: string; description?: string }>;
    required?: string[];
  };
}

// ---------- End ----------
export interface EndOutput {
  name: string;
  type: FieldType;
  valueFrom: string[];
}

export interface EndNodeData {
  label?: string;
  outputs: EndOutput[];
}

// ---------- Condition ----------
export type ConditionLogic = 'and' | 'or';

export type ConditionOperator =
  | 'eq'
  | 'ne'
  | 'contains'
  | 'not_contains'
  | 'empty'
  | 'not_empty'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte';

export type ConditionRight =
  | { type: 'literal'; value: string | number | boolean }
  | { type: 'ref'; value: string };

export interface ConditionItem {
  left: string;
  op: ConditionOperator;
  right?: ConditionRight;
}

export interface ConditionBranch {
  id: string;
  logic: ConditionLogic;
  conditions: ConditionItem[];
}

export interface ConditionNodeData {
  label?: string;
  branches: ConditionBranch[];
}

// ---------- Loop ----------
export interface LoopBody {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export type LoopMode = 'array' | 'count';

export interface LoopOutput {
  name: string;
  type: FieldType;
  valueFrom: string[];
}

export interface LoopNodeData {
  label?: string;
  mode: LoopMode;
  items?: string;
  count?: number | null;
  body: LoopBody;
  outputs: LoopOutput[];
}

// ---------- 节点 / 边 ----------
export type NodeData =
  | StartNodeData
  | LlmNodeData
  | KnowledgeNodeData
  | PluginNodeData
  | EndNodeData
  | ConditionNodeData
  | LoopNodeData;

export interface WorkflowNode {
  id: string;
  type: NodeType;
  position: { x: number; y: number };
  data: NodeData;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
}

// ---------- 列表展示 ----------
export interface Workflow {
  id: string;
  name: string;
  description?: string;
  status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  nodeCount?: number;
  updatedAt: string;
}

// ---------- 运行时 ----------
export interface NodeResult {
  nodeId: string;
  type: NodeType;
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SKIPPED';
  input?: unknown;
  output?: unknown;
  error?: { code: string; message: string } | null;
  durationMs?: number;
  parentId?: string;
  iteration?: number;
}

export interface WorkflowRunResult {
  runId: string;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';
  output: Record<string, unknown> | null;
  nodeResults: NodeResult[];
  error: { code: string; message: string; nodeId?: string } | null;
}
