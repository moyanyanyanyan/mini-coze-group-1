import React from 'react';
import { Icon } from '../../../../components';
import { Handle, Position, type NodeProps } from '@xyflow/react';

const STATUS_TEXT: Record<string, string> = {
  SUCCEEDED: '成功',
  FAILED: '失败',
  SKIPPED: '跳过',
};

export function PluginNode({ id, data }: NodeProps) {
  const d = data as {
    label?: string;
    pluginId?: string;
    toolName?: string;
    inputs?: Record<string, unknown>;
    outputFields?: { name: string; type: string }[];
    runStatus?: string;
    hasError?: boolean;
  };
  const nodeClass = [
    'wf-node',
    'wf-node-plugin',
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
        <span className="wf-node-icon" style={{ background: '#c2410c' }}>
          <Icon name="plug" />
        </span>
        <div>
          <div className="wf-node-title">{d.label || '插件'}</div>
          <div className="wf-node-sub">{d.toolName || '未选择工具'}</div>
        </div>
      </div>
      <div className="wf-node-body">
        {d.pluginId && <span className="wf-node-chip">{d.pluginId}</span>}
        <span className="wf-node-chip">{Object.keys(d.inputs ?? {}).length} 个参数</span>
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
