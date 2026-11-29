import React, { useState } from 'react';
import type { PluginInput, PluginNodeData, PluginToolOption } from '../../types/workflow';
import type { UpstreamField } from '../../types/fields';
import { VariableSelect } from '../VariableSelect';

interface Props {
  data: PluginNodeData;
  upstream: UpstreamField[];
  pluginTools: PluginToolOption[];
  pluginToolsError?: string;
  onChange: (data: PluginNodeData) => void;
}

/** JSON Schema 参数类型可以接收的上游字段类型；不支持的类型返回 null。 */
export function acceptedFieldTypes(schemaType?: string): string[] | null {
  if (schemaType === 'string') return ['string'];
  if (schemaType === 'number' || schemaType === 'integer') return ['number'];
  if (schemaType === 'boolean') return ['boolean'];
  if (schemaType === 'array') return ['array<string>', 'array<number>', 'array<boolean>'];
  return null;
}

export function PluginPanel({ data, upstream, pluginTools, pluginToolsError, onChange }: Props) {
  // 参数来源方式只在未填值时需要单独记住；面板按节点 id 重新挂载。
  const [modes, setModes] = useState<Record<string, PluginInput['mode']>>({});
  const update = (patch: Partial<PluginNodeData>) => onChange({ ...data, ...patch });
  const inputs = data.inputs || {};
  const setInput = (name: string, input: PluginInput | undefined) => {
    const next = { ...inputs };
    if (input) next[name] = input;
    else delete next[name];
    update({ inputs: next });
  };
  const tool = pluginTools.find((item) => item.name === data.toolName);
  const properties = tool?.parameters.properties ?? {};
  const required = new Set(tool?.parameters.required ?? []);
  const plugins = pluginTools.reduce<Record<string, PluginToolOption[]>>((acc, item) => {
    (acc[item.pluginTitle] ||= []).push(item);
    return acc;
  }, {});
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
      <label className="wf-form-field">
        <span>插件工具 <em>*</em></span>
        <select
          className="wf-input"
          value={data.toolName || ''}
          onChange={(e) => {
            const next = pluginTools.find((item) => item.name === e.target.value);
            setModes({});
            update({ pluginId: next?.pluginId ?? '', toolName: next?.name ?? '', inputs: {} });
          }}
        >
          <option value="">选择插件工具</option>
          {Object.entries(plugins).map(([title, tools]) => (
            <optgroup key={title} label={title}>
              {tools.map((item) => (
                <option key={item.name} value={item.name}>{item.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
        {pluginToolsError && <div className="wf-form-help">{pluginToolsError}</div>}
        {data.toolName && !tool && !pluginToolsError && (
          <div className="wf-form-help">工具「{data.toolName}」不在插件目录中，可能已停用或删除。</div>
        )}
        {tool && <div className="wf-form-help">{tool.description}</div>}
      </label>
      {tool && (
        <div className="wf-form-field">
          <span>输入参数</span>
          {Object.keys(properties).length === 0 && (
            <div className="wf-form-help">该工具没有输入参数</div>
          )}
          {Object.entries(properties).map(([name, schema]) => {
            const accepted = acceptedFieldTypes(schema.type);
            const input = inputs[name];
            const mode = modes[name] ?? input?.mode ?? 'reference';
            return (
              <div className="wf-form-field" key={name}>
                <span>
                  {name}（{schema.type ?? 'any'}）{required.has(name) && <em>*</em>}
                </span>
                {schema.description && <div className="wf-form-help">{schema.description}</div>}
                {!accepted ? (
                  <div className="wf-form-help">暂不支持该类型参数，执行时不会传入。</div>
                ) : (
                  <>
                    <select
                      className="wf-input"
                      value={mode}
                      onChange={(e) => {
                        const nextMode = e.target.value as PluginInput['mode'];
                        setModes((m) => ({ ...m, [name]: nextMode }));
                        if (input && input.mode !== nextMode) setInput(name, undefined);
                      }}
                    >
                      <option value="reference">引用上游变量</option>
                      <option value="literal" disabled={schema.type === 'array'}>固定值</option>
                    </select>
                    {mode === 'reference' ? (
                      <VariableSelect
                        value={input?.mode === 'reference' ? input.value : ''}
                        options={upstream.filter((field) => accepted.includes(field.type))}
                        onChange={(value) => setInput(name, value ? { mode: 'reference', value } : undefined)}
                      />
                    ) : (
                      <LiteralInput
                        schemaType={schema.type}
                        value={input?.mode === 'literal' ? input.value : undefined}
                        onChange={(value) => setInput(name, value === undefined ? undefined : { mode: 'literal', value })}
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="wf-form-field">
        <span>固定输出变量</span>
        <div className="wf-form-help">
          text：工具返回结果的 JSON 文本，可在 LLM Prompt 中引用。原始结果记录在运行结果中。
        </div>
      </div>
    </div>
  );
}

interface LiteralProps {
  schemaType?: string;
  value: string | number | boolean | undefined;
  onChange: (value: string | number | boolean | undefined) => void;
}

function LiteralInput({ schemaType, value, onChange }: LiteralProps) {
  if (schemaType === 'boolean') {
    return (
      <select
        className="wf-input"
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'true')}
      >
        <option value="">未设置</option>
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  }
  if (schemaType === 'number' || schemaType === 'integer') {
    return (
      <input
        className="wf-input"
        type="number"
        step={schemaType === 'integer' ? 1 : 'any'}
        value={typeof value === 'number' ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
      />
    );
  }
  return (
    <input
      className="wf-input"
      value={typeof value === 'string' ? value : ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
    />
  );
}
