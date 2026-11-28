import React from 'react';
import type { KnowledgeBaseOption, KnowledgeNodeData } from '../../types/workflow';
import type { UpstreamField } from '../../types/fields';
import { VariableSelect } from '../VariableSelect';

interface Props {
  data: KnowledgeNodeData;
  upstream: UpstreamField[];
  knowledgeBases: KnowledgeBaseOption[];
  knowledgeBasesError?: string;
  onChange: (data: KnowledgeNodeData) => void;
}

/** 数字输入清空时不写入 0，删除字段让后端使用默认值。 */
function numberOrUndefined(value: string): number | undefined {
  return value === '' ? undefined : Number(value);
}

export function KnowledgePanel({ data, upstream, knowledgeBases, knowledgeBasesError, onChange }: Props) {
  const update = (patch: Partial<KnowledgeNodeData>) =>
    onChange({ ...data, ...patch });
  const stringFields = upstream.filter((field) => field.type === 'string');
  const selected = data.knowledgeBaseIds || [];
  const known = new Set(knowledgeBases.map((base) => base.id));
  const missing = selected.filter((id) => !known.has(id));
  return (
    <div className="wf-form">
      <label className="wf-form-field">
        <span>节点名称</span>
        <input
          className="wf-input"
          value={data.label || ''}
          onChange={(e) => update({ label: e.target.value })}
        />
      </label>
      <div className="wf-form-field">
        <span>查询内容 <em>*</em></span>
        <select
          className="wf-input"
          value={data.queryMode || 'reference'}
          onChange={(e) =>
            update({
              queryMode: e.target.value as KnowledgeNodeData['queryMode'],
            })
          }
        >
          <option value="reference">引用上游变量</option>
          <option value="literal">固定文本</option>
        </select>
        {(data.queryMode || 'reference') === 'reference' ? (
          <VariableSelect
            value={data.query || ''}
            options={stringFields}
            onChange={(query) => update({ query })}
          />
        ) : (
          <textarea
            className="wf-textarea"
            rows={3}
            value={data.query || ''}
            onChange={(e) => update({ query: e.target.value })}
            placeholder="输入要检索的问题"
          />
        )}
      </div>
      <div className="wf-form-field">
        <span>知识库 <em>*</em></span>
        {knowledgeBasesError && <div className="wf-form-help">{knowledgeBasesError}</div>}
        {!knowledgeBasesError && knowledgeBases.length === 0 && (
          <div className="wf-form-help">当前工作区没有可用的知识库</div>
        )}
        {knowledgeBases.map((base) => (
          <label className="wf-checkbox" key={base.id}>
            <input
              type="checkbox"
              checked={selected.includes(base.id)}
              onChange={(e) => update({
                knowledgeBaseIds: e.target.checked
                  ? [...selected, base.id]
                  : selected.filter((id) => id !== base.id),
              })}
            />
            {base.name}
          </label>
        ))}
        {missing.map((id) => (
          <label className="wf-checkbox" key={id}>
            <input
              type="checkbox"
              checked
              onChange={() => update({ knowledgeBaseIds: selected.filter((item) => item !== id) })}
            />
            {id}（不在当前列表中，可能已删除或停用）
          </label>
        ))}
      </div>
      <div className="wf-form-row">
        <label className="wf-form-field">
          <span>最大召回数（1～5）</span>
          <input
            className="wf-input"
            type="number"
            min={1}
            max={5}
            step={1}
            value={data.topK ?? ''}
            placeholder="5"
            onChange={(e) => update({ topK: numberOrUndefined(e.target.value) })}
          />
        </label>
        <label className="wf-form-field">
          <span>最小匹配度（0～1）</span>
          <input
            className="wf-input"
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={data.minScore ?? ''}
            placeholder="0.3"
            onChange={(e) => update({ minScore: numberOrUndefined(e.target.value) })}
          />
        </label>
      </div>
      <div className="wf-form-field">
        <span>固定输出变量</span>
        <div className="wf-form-help">
          context、hasHit、hitCount、documentIds、chunkIds。
          结构化命中详情会记录在运行结果中。
        </div>
      </div>
    </div>
  );
}
