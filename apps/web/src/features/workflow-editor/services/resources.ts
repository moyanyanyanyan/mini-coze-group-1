// src/features/workflow-editor/services/resources.ts
// 节点面板的下拉数据：调用插件、知识库模块的列表接口。

import type { KnowledgeBaseOption, PluginToolOption } from '@minicoze/ui/workflow-editor';
import { fetchPluginCatalog } from '../../plugins/plugins.api';
import { listKnowledgeBases } from '../../knowledge/knowledge.api';

export async function loadPluginTools(): Promise<PluginToolOption[]> {
  const catalog = await fetchPluginCatalog();
  return catalog.flatMap((plugin) =>
    plugin.tools.map((tool) => ({
      pluginId: plugin.pluginId,
      pluginTitle: plugin.title,
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    })),
  );
}

export async function loadKnowledgeBases(workspaceId: string): Promise<KnowledgeBaseOption[]> {
  const bases = await listKnowledgeBases(workspaceId);
  return bases
    .filter((base) => base.status === 'ACTIVE')
    .map((base) => ({ id: base.id, name: base.name }));
}
