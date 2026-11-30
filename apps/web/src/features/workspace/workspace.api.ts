import type { RecentResourceView } from '@minicoze/ui/workspace';
import { listAgents, listKnowledgeBases } from '../agent-builder/agent.api';
import { agentBuilderManifest } from '../agent-builder/agent-builder.manifest';
import { agentChatManifest } from '../agent-chat/agent-chat.manifest';
import { knowledgeManifest } from '../knowledge/knowledge.manifest';
import { workflowManifest } from '../workflow-editor/workflow-editor.manifest';
import { listWorkflows } from '../workflow-editor/services/workflow';

export async function loadWorkspaceRecent(): Promise<RecentResourceView[]> {
  const [agents, workflows, bases] = await Promise.all([
    listAgents(new URLSearchParams({ page: '1', pageSize: '5' })),
    listWorkflows({ page: 1, size: 5 }),
    listKnowledgeBases(),
  ]);
  return [
    ...agents.items.map(item => ({
      key: `agent-${item.id}`, name: item.name, updatedAt: item.updatedAt, kind: '智能体' as const,
      editRoute: `${agentBuilderManifest.route}?id=${encodeURIComponent(item.id)}`,
      chatRoute: `${agentChatManifest.route}?agentId=${encodeURIComponent(item.id)}`,
    })),
    ...workflows.items.map(item => ({
      key: `workflow-${item.id}`, name: item.name, updatedAt: item.updatedAt, kind: '工作流' as const,
      editRoute: `${workflowManifest.route}/${encodeURIComponent(item.id)}`,
    })),
    ...bases.map(item => ({
      key: `knowledge-${item.id}`, name: item.name, updatedAt: item.updatedAt, kind: '知识库' as const,
      editRoute: `${knowledgeManifest.route}/${encodeURIComponent(item.id)}`,
    })),
  ].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 5);
}
