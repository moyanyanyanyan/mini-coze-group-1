import React from 'react';
import { Icon } from '../../../../components';
import { Handle, Position, type NodeProps } from '@xyflow/react';

const STATUS_TEXT: Record<string, string> = {
  SUCCEEDED: '成功',
  FAILED: '失败',
  SKIPPED: '跳过',
};

export function KnowledgeNode({ id, data }: NodeProps) {
  const d = data as {
    label?: string;
    knowledgeBaseIds?: string[];
    topK?: number;
    minScore?: number;
    outputFields?: { name: string; type: string }[];
    runStatus?: string;
    hasError?: boolean;
  };
  const nodeClass = [
    'wf-node',
    'wf-node-knowledge',
    d.runStatus ? `is-${d.runStatus.toLowerCase()}` : '',
    d.hasError ? 'has-error' : '',
  ].filter(Boolean).join(' ');
  return (
    <div className={nodeClass}>
      <Handle type="target" position={Position.Left} />
      <Handle type="source" position={Position.Right} />
      {d.hasError && <span className="wf-node-error-badge">!</span>}
      {d.runStatus && (
        <span className={`wf-node-status-badge badge-${d.runStatus.toLowerCase()}`}>
          {STATUS_TEXT[d.runStatus] || d.runStatus}
        </span>
      )}
      <div className="wf-node-head">
        <span className="wf-node-icon" style={{ background: '#0f766e' }}>
          <Icon name="workflow" />
        </span>
        <div>
          <div className="wf-node-title">{d.label || '知识库检索'}</div>
          <div className="wf-node-sub">{d.knowledgeBaseIds?.length || 0} 个知识库</div>
        </div>
      </div>
      <div className="wf-node-body">
        <span className="wf-node-chip">最多 {d.topK ?? 5} 条</span>
        <span className="wf-node-chip">匹配度 ≥ {d.minScore ?? 0.3}</span>
      </div>
      {(d.outputFields ?? []).map((field) => (
        <div className="wf-model-output" key={field.name}>
          <div>输出（{field.type}）</div>
          <code>{id}.{field.name}</code>
        </div>
      ))}
    </div>
  );
}
