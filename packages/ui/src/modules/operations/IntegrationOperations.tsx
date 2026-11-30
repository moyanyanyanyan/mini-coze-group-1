import type { OperationsPageResult, OperationsPluginSummary } from '../../../../shared/src/operations';
import { Badge, Cell, Empty, PageHeader, Panel, Records, Stats } from './components';
import { CollectedTrace } from './AgentOperations';
import { MarkdownMessage } from '../agent-chat/MarkdownMessage';
import { conversationPath, dateTime, duration, operationsRoot, pluginOperationsPath, pluginCallPath, apiEndpointPath, apiRequestPath } from './model';
import type { ContentProps } from './view-types';
const pluginPath = `${operationsRoot}/plugins`;
const apiPath = `${operationsRoot}/api`;
const kindLabel = (kind: string | null) => kind === 'builtin' ? '内置插件' : kind === 'http' || kind === 'mcp' ? '用户添加' : '来源未记录';
const sourceLabel = (source: string) => ({ agent: '智能体调用', workflow: '工作流调用', web: '平台聊天', api: '对外 API' }[source] ?? '来源未记录');
const statusLabel = (status: string) => ({ succeeded: '成功', completed: '完成', failed: '失败', cancelled: '已中断', running: '运行中', interrupted: '采集中断', pending: '等待保存' }[status] ?? '状态未记录');
const tone = (status: string) => status === 'succeeded' || status === 'completed' ? 'success' : status === 'failed' ? 'failed' : 'neutral';
const json = (value: unknown) => value == null ? '未记录' : JSON.stringify(value, null, 2);
const rate = (success: number, total: number) => total ? `${(success / total * 100).toFixed(1)}%` : '—';
function href(path: string, search: string, patch: Record<string, string | null>) {
  const params = new URLSearchParams(search);
  for (const [key, value] of Object.entries(patch)) value === null ? params.delete(key) : params.set(key, value);
  return `${path}${params.size ? '?' + params.toString() : ''}`;
}

function RecordPages({ records, path, search, LinkComponent: L }: Pick<ContentProps, 'search' | 'LinkComponent'> & { records: OperationsPageResult<unknown>; path: string }) {
  if (records.total <= records.pageSize) return null;
  return <nav className="om-integration-pages" aria-label="调用记录分页">
    {records.page > 1 && <L className="om-button" to={href(path, search, { page: String(records.page-1) })}>上一页</L>}
    <span>第 {records.page} / {Math.ceil(records.total/records.pageSize)} 页 · 共 {records.total} 条</span>
    {records.page * records.pageSize < records.total && <L className="om-button" to={href(path, search, { page: String(records.page+1) })}>下一页</L>}
  </nav>;
}

export function PluginOperations(p: ContentProps & { pluginId?: string }) {
  const { data, search, LinkComponent: L } = p;
  const activity = data.pluginActivity;
  if (!activity) return <Empty>插件调用数据暂不可用，请刷新重试。</Empty>;
  const plugin = activity.plugins.find(item => item.id === p.pluginId);
  const selected = plugin ? [plugin] : activity.plugins;
  const total = selected.reduce((sum,item) => sum+item.total,0);
  const succeeded = selected.reduce((sum,item) => sum+item.succeeded,0);
  const failed = selected.reduce((sum,item) => sum+item.failed,0);
  const pluginLink = (item: OperationsPluginSummary) => pluginOperationsPath(item.id);
  return <>
    <PageHeader title={plugin?.name ?? "插件调用"} description="按插件查看调用次数、执行时间、返回结果与来源。" action={<L className="om-button" to="/workspace/plugins">管理插件 →</L>} />
    <Stats items={[
      { label: plugin ? '调用工具数' : '有记录或已绑定插件', value: plugin ? plugin.tools.length : activity.plugins.length }, { label: '累计调用', value: total },
      { label: '成功率', value: rate(succeeded,total) }, { label: '失败调用', value: failed },
    ]} />
    {!plugin && <>
    <a className="om-history-entry" href="#plugin-history"><strong>调用历史 · {activity.calls.total} 条</strong><span>每次调用的时间、结果和返回内容，查看历史记录 ↓</span></a>
    <Records pageSize={4} id="plugin-summaries" title="插件运行情况" sourceOptions={['内置插件','用户添加','来源未记录']} statusOptions={[["failed","存在失败"],["success","无失败"]]}
      headers={['插件 / 工具', '来源 / 类型', '当前状态', '调用次数', '成功 / 失败', '平均耗时', '最近调用', '操作']}
      rows={activity.plugins.map(item => ({ id: item.id, text: `${item.name} ${item.id} ${item.tools.join(' ')}`, source: kindLabel(item.kind), status: item.failed ? 'failed' : 'success', cells: [
        <Cell title={<L to={pluginLink(item)}>{item.name}</L>} subtitle={`${item.id} · ${item.tools.join('、') || '工具未记录'}`} />,
        <Cell title={kindLabel(item.kind)} subtitle={item.kind?.toUpperCase() ?? '—'} />,
        <Cell title={item.enabled === null ? '目录已不可用' : item.enabled ? '启用' : '停用'} subtitle={item.connectionStatus === 'connected' ? '最近连接正常' : item.connectionStatus === 'error' ? '最近连接异常' : '连接未探测'} />,
        item.total, <Cell title={`${item.succeeded} / ${item.failed}`} subtitle={rate(item.succeeded,item.total)} />,
        duration(item.averageDurationMs), item.lastCalledAt ? dateTime(Date.parse(item.lastCalledAt)) : '尚无调用',
        <L to={pluginLink(item)}>调用记录 →</L>,
      ] }))} />
    <p className="om-note">次数统计当前用户的全部已采集调用，包含已停用的历史插件。启停与连接状态来自当前目录；“用户添加”表示自定义 HTTP / MCP 插件，历史记录不提供具体添加人。</p>
    </>}
    <section id="plugin-history">
    <Panel title={plugin ? `${plugin.name} · 调用明细` : '全部插件 · 调用明细'} action={plugin && <L to={pluginPath}>查看全部插件</L>}>
      <p className="om-note">共 {activity.calls.total} 条调用记录；下方搜索与状态筛选作用于当前页。</p>
      <Records id={`plugin-calls-${plugin?.id ?? 'all'}-${activity.calls.page}`} title="调用记录" paginate={false} statusOptions={[["succeeded","成功"],["failed","失败"]]}
        headers={['插件 / 工具','执行结果','调用时间','耗时','调用来源','操作']}
        rows={activity.calls.items.map(item => ({ id: item.id, text: `${item.pluginName} ${item.toolName} ${item.id} ${item.runId}`, status: item.status, cells: [
          <Cell title={item.pluginName} subtitle={item.toolName} />, <Badge tone={tone(item.status)}>{statusLabel(item.status)}</Badge>,
          dateTime(Date.parse(item.startedAt)), duration(item.durationMs), sourceLabel(item.source),
          <L to={pluginCallPath(item.id)}>调用结果 →</L>,
        ] }))} />
      <RecordPages records={activity.calls} path={plugin ? pluginOperationsPath(plugin.id) : pluginPath} {...p} />
    </Panel>
    </section>
  </>;
}

export function ApiOperations(p: ContentProps & { endpointPath?: string }) {
  const { data, search, LinkComponent: L } = p;
  const activity = data.apiActivity;
  if (!activity) return <Empty>API 请求数据暂不可用，请刷新重试。</Empty>;
  const path = p.endpointPath;
  const endpoints = path ? activity.endpoints.filter(item => item.path === path) : activity.endpoints;
  const total = endpoints.reduce((sum,item) => sum+item.total,0);
  const failed = endpoints.reduce((sum,item) => sum+item.failed,0);
  const cancelled = endpoints.reduce((sum,item) => sum+item.cancelled,0);
  const average = total ? endpoints.reduce((sum,item) => sum+(item.averageDurationMs ?? 0)*item.total,0)/total : null;
  return <>
    <PageHeader title={path ?? "对外 API"} description="查看 API 调用次数、请求结果和执行过程。" action={<L className="om-button" to="/workspace/publish">管理 API 访问 →</L>} />
    <Stats items={[{ label: '累计请求', value: total },{ label: '失败请求', value: failed },{ label: '中断请求', value: cancelled },{ label: '平均响应耗时', value: duration(average) }]} />
    {!path && <>
    <a className="om-history-entry" href="#api-history"><strong>请求历史 · {activity.requests.total} 条</strong><span>查看每次请求的实际结果与执行过程 ↓</span></a>
    <Records pageSize={4} id="api-key-counts" title="密钥调用情况" headers={['密钥名称','请求次数','失败','中断']} rows={activity.byKey.map(item => ({ id: item.id ?? 'unknown', text: item.name, cells: [item.name,item.total,item.failed,item.cancelled] }))} />
    </>}
    <section id="api-history">
    <Panel title={path ? `${path} · 请求记录` : '全部 API · 请求记录'} action={path && <L to={apiPath}>查看全部接口</L>}>
      <p className="om-note">共 {activity.requests.total} 条；列表筛选作用于当前页。完成、失败及中断按实际响应与流式终态记录。</p>
      <Records id={`api-calls-${path ?? 'all'}-${activity.requests.page}`} title="请求明细" paginate={false} statusOptions={[["completed","完成"],["failed","失败"],["cancelled","中断"]]}
        headers={['接口 / 请求 ID','密钥','HTTP 状态','执行结果','耗时','请求时间','操作']}
        rows={activity.requests.items.map(item => ({ id:item.id,text:`${item.method} ${item.path} ${item.id} ${item.keyName ?? ''}`,status:item.status,cells:[
          <Cell title={`${item.method} ${item.path}`} subtitle={item.id} />,item.keyName ?? '历史密钥',item.httpStatus ?? '响应未发送',
          <Badge tone={tone(item.status)}>{statusLabel(item.status)}</Badge>,duration(item.durationMs),dateTime(Date.parse(item.startedAt)),
          <L to={apiRequestPath(item.id)}>结果与过程 →</L>,
        ] }))} />
      <RecordPages records={activity.requests} path={path ? apiEndpointPath(path) : apiPath} {...p} />
    </Panel>
    </section>
    <p className="om-note">仅统计可确认归属当前用户的请求；密钥明文与鉴权头不会展示。内部过程来自实际采集，未采集的步骤不作推断。</p>
  </>;
}

export function PluginCallOperations({ data, LinkComponent: L }: ContentProps) {
  const call = data.pluginCall;
  if (!call) return <Empty>调用记录不存在或不可访问。</Empty>;
  return <>
    <PageHeader title="插件调用结果" description={`${call.pluginName} · ${call.toolName}`} />
<Panel title={`${call.pluginName} · ${call.toolName}`} action={<L to={call.pluginId ? pluginOperationsPath(call.pluginId) : pluginPath}>返回调用记录</L>}>
      <div className="om-integration-meta"><span>来源 <strong>{kindLabel(call.pluginKind)}</strong></span><span>结果 <Badge tone={tone(call.status)}>{statusLabel(call.status)}</Badge></span><span>时间 <strong>{dateTime(Date.parse(call.startedAt))}</strong></span><span>耗时 <strong>{duration(call.durationMs)}</strong></span></div>
      <p className="om-note">调用 ID：{call.id} · 运行 ID：{call.runId ?? '未关联运行'} · Agent：{call.agentId ?? '未关联 Agent'}</p>
      {call.durationMs === null && <p className="om-note">旧版事件没有保留独立调用耗时；时间为所属运行的开始时间。</p>}
      <div className="om-integration-json"><div><h3>输入参数</h3><pre>{json(call.input)}</pre></div><div><h3>返回结果</h3><pre>{json(call.output)}</pre></div></div>
      {call.error != null && <><h3>错误信息</h3><pre>{json(call.error)}</pre></>}
      {call.agentId && call.conversationId && call.runId && <L to={`${conversationPath(call.agentId,call.conversationId)}?run=${encodeURIComponent(call.runId)}`}>查看完整会话执行链路 →</L>}
    </Panel>
  </>;
}

export function ApiRequestOperations({ data, LinkComponent: L }: ContentProps) {
  const detail = data.apiRequest;
  if (!detail) return <Empty>请求记录不存在或不可访问。</Empty>;
  return <>
    <PageHeader title="API 请求详情" description={`${detail.request.method} ${detail.request.path}`} />
<Panel title="请求结果与执行过程" action={<L to={apiEndpointPath(detail.request.path)}>返回请求记录</L>}>
      <div className="om-integration-meta"><span>请求 <strong>{detail.request.method} {detail.request.path}</strong></span><span>HTTP <strong>{detail.request.httpStatus ?? '未发送'}</strong></span><span>结果 <Badge tone={tone(detail.request.status)}>{statusLabel(detail.request.status)}</Badge></span><span>耗时 <strong>{duration(detail.request.durationMs)}</strong></span></div>
      <p className="om-note">请求 ID：{detail.request.id} · {dateTime(Date.parse(detail.request.startedAt))} · 密钥：{detail.request.keyName ?? '历史密钥'} · 运行 ID：{detail.request.runId ?? '未进入模型执行'}</p>
      <div className="om-integration-meta"><span>业务结果 <strong>{detail.request.businessStatus ? statusLabel(detail.request.businessStatus) : '未记录'}</strong></span><span>Runtime 结果 <strong>{detail.request.runtimeStatus ? statusLabel(detail.request.runtimeStatus) : '未记录'}</strong></span></div>
      {detail.question !== null && <><h3>请求内容</h3><div className="om-integration-message"><MarkdownMessage content={detail.question} /></div></>}
      {detail.answer !== null && <><h3>实际回复</h3><div className="om-integration-message"><MarkdownMessage content={detail.answer || '（无回复正文）'} /></div></>}
      {data.apiRun ? <CollectedTrace run={data.apiRun} /> : <Empty>{detail.request.runId ? '关联运行记录已不可用，无法还原内部阶段。' : '本次请求未关联运行，未采集到内部执行阶段。'}</Empty>}
    </Panel>
  </>;
}
