export interface OperationsPageResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  asOf: string;
}

export interface ConversationMemory {
  summary?: string;
  compressionPending?: boolean;
  conversationId: string;
  systemPrompt: string;
  configuredTurns: number;
  effectiveTurns: number;
  retainedTurns: number;
  availableTurns: number;
  tokenLimit: number;
  estimatedInputTokens: number;
  reservedOutputTokens: number;
  remainingTokens: number;
  droppedTurns: number;
  history: { id: string; role: 'user' | 'assistant'; content: string }[];
  asOf: string;
}

export interface OperationsResources {
  plugins: { bound: number; enabled: number; connectionErrors: number };
  workflows: { total: number; runs: number; failedRuns: number };
  apiKeys: { active: number; revoked: number; lastUsedAt: string | null };
  models: { total: number; enabled: number };
  asOf: string;
}

export interface OperationsRuntimeRun {
  hasWarnings?: boolean;
  source?: string;
  apiKeyId?: string | null;
  question?: string;
  answer?: string;
  conversationTitle?: string;
  id: string;
  agentId: string;
  conversationId: string;
  assistantMessageId: string;
  mode: string;
  model: string;
  status: string;
  messageStatus: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  firstTokenMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  errorCode: string | null;
  truncated: boolean;
}

export interface OperationsRuntimeDetail extends OperationsRuntimeRun {
  events: { type: string; observedAt: string; data: unknown }[];
  asOf: string;
}

export interface OperationsRuntimeStats {
  total: number;
  running: number;
  reported: number;
  missingUsage: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  peakTokens: number | null;
  averageDurationMs: number | null;
  asOf: string;
}

export interface OperationsOverview {
  agents: number;
  conversations: number;
  knowledgeBases: number;
  documents: number;
  processingDocuments: number;
  failedDocuments: number;
  asOf: string;
}

export interface OperationsAgent {
  id: string;
  name: string;
  description: string | null;
  status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  updatedAt: string;
  conversationCount: number;
}

export interface OperationsConversation {
  id: string;
  agentId: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface OperationsMessage {
  id: string;
  role: string;
  status: string;
  seq: number;
  content: string;
  createdAt: string;
}

export interface OperationsBase {
  createdAt?: string;
  id: string;
  name: string;
  description: string;
  status: 'ACTIVE' | 'DISABLED';
  updatedAt: string;
  documentCount: number;
  availableChunkCount: number;
  processingDocuments: number;
  failedDocuments: number;
}

export interface OperationsDocument {
  latestAttempt?: OperationsDocumentAttempt | null;
  attempts?: { recordedCount: number; latestSource: string; latestStatus: string };
  sourceSize?: number | null;
  id: string;
  knowledgeBaseId: string;
  title: string;
  sourceType: string;
  originalFileName: string | null;
  status: 'PROCESSING' | 'READY' | 'FAILED';
  stage: string;
  chunkCount: number;
  error: { code: string; message: string | null } | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperationsChunk {
  id: string;
  position: number;
  content: string;
  startOffset: number;
  endOffset: number;
  enabled: boolean;
}

export type OperationsConversations = OperationsPageResult<OperationsConversation> & {
  agent: Pick<OperationsAgent, 'id' | 'name'>;
};
export type OperationsMessages = OperationsPageResult<OperationsMessage> & {
  conversation: OperationsConversation;
};
export type OperationsDocuments = OperationsPageResult<OperationsDocument> & {
  base: Pick<OperationsBase, 'id' | 'name' | 'status'>;
};

export interface OperationsDocumentText { id: string; knowledgeBaseId: string; rawText: string | null; }

export interface OperationsDocumentAttempt {
  id: string;
  ordinal: number;
  source: string;
  status: string;
  stage: string;
  startedAt: string | null;
  finishedAt: string | null;
  capturedAt: string;
  errorCode: string | null;
  errorMessage: string | null;
  events: { stage: string; status: string; at: string; snapshot?: boolean }[];
}

export interface OperationsKnowledgeActivity {
  daily: { date: string; inputTokens: number; indexingTokens: number; retrievalTokens: number; requests: number; missingUsage: number }[];
  retrievals: OperationsPageResult<OperationsRetrievalRecord>;
  asOf: string;
}

export interface OperationsRetrievalRecord {
  id: string; runId: string | null; conversationId: string | null; agentId: string | null; source: string;
  query: string; startedAt: string; durationMs: number; status: 'HIT' | 'NO_HIT' | 'FAILED';
  hits: { chunkId: string; documentId: string; documentTitle: string; content: string; score: number; used: boolean | null }[];
}

export interface OperationsIntegrationActivity {
  api: { total: number; failed: number; cancelled: number; averageDurationMs: number | null; byKey: { apiKeyId: string | null; name: string; total: number; failed: number; averageDurationMs: number | null }[] };
  requests: OperationsPageResult<{ id: string; apiKeyId: string | null; agentId: string | null; conversationId: string | null; runId: string | null; startedAt: string; durationMs: number; status: string; httpStatus: number | null; path: string }>;
  tools: OperationsPageResult<{ id: string; runId: string | null; conversationId: string | null; agentId: string | null; toolName: string; status: string; durationMs: number | null; startedAt: string; input: unknown; output: unknown; error: unknown }>;
  workflows: OperationsPageResult<{ id: string; workflowId: string; name: string; status: string; startedAt: string; durationMs: number | null; input: unknown; output: unknown; nodeResults: unknown; error: unknown }>;
  asOf: string;
}

export interface OperationsPluginSummary {
  id: string;
  name: string;
  kind: string | null;
  enabled: boolean | null;
  connectionStatus: string | null;
  tools: string[];
  total: number;
  succeeded: number;
  failed: number;
  averageDurationMs: number | null;
  lastCalledAt: string | null;
}

export interface OperationsPluginCall {
  id: string;
  pluginId: string | null;
  pluginName: string;
  pluginKind: string | null;
  toolName: string;
  agentId: string | null;
  conversationId: string | null;
  runId: string | null;
  source: string;
  startedAt: string;
  durationMs: number | null;
  status: string;
  input: unknown;
  output: unknown;
  error: unknown;
}

export interface OperationsPluginActivity {
  plugins: OperationsPluginSummary[];
  calls: OperationsPageResult<OperationsPluginCall>;
  asOf: string;
}

export interface OperationsApiRequest {
  id: string;
  method: string;
  path: string;
  apiKeyId: string | null;
  keyName: string | null;
  agentId: string | null;
  runId: string | null;
  startedAt: string;
  durationMs: number;
  status: string;
  httpStatus: number | null;
  runtimeStatus: string | null;
  businessStatus: string | null;
}

export interface OperationsApiActivity {
  endpoints: { method: string; path: string; total: number; completed: number; failed: number; cancelled: number; averageDurationMs: number | null; lastCalledAt: string | null }[];
  byKey: { id: string | null; name: string; total: number; failed: number; cancelled: number }[];
  requests: OperationsPageResult<OperationsApiRequest>;
  asOf: string;
}

export interface OperationsApiRequestDetail {
  request: OperationsApiRequest;
  runtime: OperationsRuntimeDetail | null;
  question: string | null;
  answer: string | null;
}
