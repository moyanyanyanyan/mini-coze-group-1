import type { Node, Edge } from '@xyflow/react';
import { PropertyPanel, type KnowledgeBaseOption, type PluginToolOption } from '@minicoze/ui/workflow-editor';
import type { NodeData, ConditionNodeData, EndNodeData, LoopNodeData } from '../types/workflow';
import { getNodeOutputs, getUpstreamFields, type LoopContext } from '../utils/upstream';
import { ConditionPanelController } from './ConditionPanelController';

/** 知识库、插件节点面板的下拉数据，由编辑器加载一次后传入。 */
export interface PanelResources {
  knowledgeBases: KnowledgeBaseOption[];
  knowledgeBasesError?: string;
  pluginTools: PluginToolOption[];
  pluginToolsError?: string;
}

interface Props {
  node: Node | null;
  nodes: Node[];
  edges: Edge[];
  loopContext?: LoopContext;
  resources: PanelResources;
  onChange: (id: string, data: NodeData) => void;
  onDelete: (id: string) => void;
  onClose?: () => void;
  onEditLoopBody?: (id: string) => void;
}

export function PropertyPanelController({ node, nodes, edges, loopContext, resources, ...actions }: Props) {
  const upstream = node ? getUpstreamFields(nodes, edges, node.id, loopContext) : [];
  const outputCandidates = node?.type === 'end'
    ? ((node.data as unknown as EndNodeData).outputs || []).map(output =>
      getUpstreamFields(nodes, edges, node.id).filter(field => field.type === output.type))
    : [];
  const bodyCandidates = node?.type === 'loop'
    ? ((node.data as unknown as LoopNodeData).body?.nodes || []).flatMap(bodyNode =>
      getNodeOutputs(bodyNode as unknown as Node).map((output) => ({
        ref: `${bodyNode.id}.${output.name}`,
        type: output.type,
      })),
    ) : [];
  return <PropertyPanel node={node} upstream={upstream} outputCandidates={outputCandidates}
    bodyCandidates={bodyCandidates} {...resources} {...actions}
    conditionPanel={node?.type === 'condition' && <ConditionPanelController
      data={node.data as unknown as ConditionNodeData} upstream={upstream}
      onChange={data => actions.onChange(node.id, data)}
    />}
  />;
}
