import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperationsApiActivity, OperationsPluginActivity } from '@minicoze/shared';
import { OperationsView, parseOperationsRoute } from '@minicoze/ui/operations';
import { get } from '../../shared/api/http';
import { loadOperations } from './operations.api';

vi.mock('../../shared/api/http', async original => ({ ...await original<typeof import('../../shared/api/http')>(), get: vi.fn() }));
const now = '2026-11-29T08:00:00Z';
const plugin: OperationsPluginActivity = {
  plugins: [{ id: 'custom', name: '自定义工具', kind: 'http', enabled: true, connectionStatus: 'connected', tools: ['echo'], total: 25, succeeded: 24, failed: 1, averageDurationMs: 0, lastCalledAt: now }],
  calls: { items: [{ id: 'call', pluginId: 'custom', pluginName: '自定义工具', pluginKind: 'http', toolName: 'echo', agentId: 'a', conversationId: 'c', runId: 'r', source: 'agent', status: 'failed', durationMs: 0, startedAt: now, input: { text: '实际入参' }, output: null, error: { code: 'TOOL_EXEC_ERROR' } }], total: 25, page: 2, pageSize: 20, asOf: now }, asOf: now,
};
const api: OperationsApiActivity = {
  endpoints: [{ method: 'POST', path: '/api/v1/stream', total: 3, completed: 1, failed: 1, cancelled: 1, averageDurationMs: 0, lastCalledAt: now }],
  byKey: [{ id: 'key', name: '接入测试', total: 3, failed: 1, cancelled: 1 }],
  requests: { items: [{ id: 'request', method: 'POST', path: '/api/v1/stream', apiKeyId: 'key', keyName: '接入测试', agentId: 'a', runId: null, startedAt: now, durationMs: 0, status: 'failed', httpStatus: 200, runtimeStatus: 'completed', businessStatus: 'failed' }], total: 1, page: 1, pageSize: 20, asOf: now }, asOf: now,
};
const Link = ({ to, children, ...props }: { to: string; children?: React.ReactNode }) => <a href={to} {...props}>{children}</a>;
beforeEach(() => vi.resetAllMocks());

describe('插件和对外 API 独立页面', () => {
  it('插件页面只请求自己的数据，保留全量次数、来源、调用详情与服务端分页', async () => {
    vi.mocked(get).mockResolvedValue({ code: 200, data: plugin } as never);
    const path = '/workspace/operations/plugins';
    const search = 'page=2';
    const data = await loadOperations(path,search,'owner');
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/api/operations/plugins/activity?pageSize=20&page=2');
    const html = renderToStaticMarkup(<OperationsView data={data} pathname={path} search={search} LinkComponent={Link} />);
    expect(html).toContain('用户添加'); expect(html).toContain('调用历史 · 25 条');
    expect(html).toContain('/workspace/operations/plugins/calls/call'); expect(html).not.toContain('实际入参');
    expect(html).toContain('共 25 条'); expect(html).toContain('0 ms'); expect(html).toContain('上一页');
    expect(html).not.toContain('集成与调用'); expect(html).not.toContain('模型服务'); expect(html).not.toContain('工作流执行');
    expect(parseOperationsRoute(path)).toEqual({ page: 'plugins' });
  });
  it('API 的 HTTP 200 与业务失败分别展示，未关联运行时不生成链路', async () => {
    vi.mocked(get).mockImplementation(async path => ({ code: 200, data: path.includes('/requests/') ? { request: api.requests.items[0], runtime: null, question: null, answer: null } : api }) as never);
    const path = '/workspace/operations/api/requests/request';
    const data = await loadOperations(path,'','owner');
    expect(get).toHaveBeenCalledTimes(1);
    const html = renderToStaticMarkup(<OperationsView data={data} pathname={path} search="" LinkComponent={Link} />);
    expect(html).toContain('请求结果与执行过程'); expect(html).toContain('业务结果'); expect(html).toContain('Runtime 结果');
    expect(html).toContain('200'); expect(html).toContain('失败'); expect(html).toContain('未采集到内部执行阶段');
    expect(html).not.toContain('模型调用（示例）'); expect(html).not.toContain('模型服务'); expect(html).not.toContain('工作流执行');
    expect(parseOperationsRoute(path)).toEqual({ page: 'api-request', requestId: 'request' });
    expect(html).not.toContain('接口调用情况'); expect(html).not.toContain('请求明细');
    expect(html).toContain('href="/workspace/operations/api"');
  });
  it('独立页面读取失败会显式失败，不退回演示数据', async () => {
    vi.mocked(get).mockRejectedValue(new Error('读取失败'));
    await expect(loadOperations('/workspace/operations/plugins','','owner')).rejects.toThrow('读取失败');
  });
  it('服务端返回的一页调用全部可见，不再叠加本地分页截掉明细', async () => {
    const calls = Array.from({ length: 20 }, (_, i) => ({ ...plugin.calls.items[0], id: `call-${i}`, pluginName: `分页插件记录-${i}` }));
    vi.mocked(get).mockResolvedValue({ code: 200, data: { ...plugin, calls: { ...plugin.calls, items: calls } } } as never);
    const path = '/workspace/operations/plugins';
    const data = await loadOperations(path,'page=2','owner');
    const html = renderToStaticMarkup(<OperationsView data={data} pathname={path} search="page=2" LinkComponent={Link} />);
    expect(html).toContain('分页插件记录-19'); expect(html).toContain('第 2 / 2 页');
  });
  it('插件结果是独立第三级页面，直接读取当前调用，不依赖历史分页', async () => {
    vi.mocked(get).mockResolvedValue({ code: 200, data: plugin.calls.items[0] } as never);
    const path = '/workspace/operations/plugins/calls/call';
    const data = await loadOperations(path,'','owner');
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/api/operations/plugins/calls/call');
    const html = renderToStaticMarkup(<OperationsView data={data} pathname={path} search="" LinkComponent={Link} />);
    expect(html).toContain('实际入参'); expect(html).toContain('TOOL_EXEC_ERROR');
    expect(html).toContain('自定义工具 · 调用结果'); expect(html).toContain('href="/workspace/operations/plugins"');
    expect(html).not.toContain('插件运行情况'); expect(html).not.toContain('全部插件 · 调用明细');
  });
  it('总览每页只显示四个插件，同时提示历史记录入口', async () => {
    const plugins = Array.from({ length: 5 }, (_, i) => ({ ...plugin.plugins[0], id: `plugin-${i}`, name: `总览插件-${i}` }));
    vi.mocked(get).mockResolvedValue({ code: 200, data: { ...plugin, plugins } } as never);
    const path = '/workspace/operations/plugins';
    const data = await loadOperations(path,'','owner');
    const html = renderToStaticMarkup(<OperationsView data={data} pathname={path} search="" LinkComponent={Link} />);
    expect(html).toContain('总览插件-3'); expect(html).not.toContain('总览插件-4');
    expect(html).toContain('href="#plugin-history"'); expect(html).toContain('调用历史 · 25 条');
  });
  it('单个插件与单个接口进入各自记录页，不再重复总览表格', async () => {
    vi.mocked(get).mockImplementation(async path => ({ code: 200, data: path.includes('/plugins/') ? plugin : api }) as never);
    let path = '/workspace/operations/plugins/custom';
    let data = await loadOperations(path,'page=2','owner');
    expect(get).toHaveBeenLastCalledWith('/api/operations/plugins/activity?pageSize=20&page=2&pluginId=custom');
    let html = renderToStaticMarkup(<OperationsView data={data} pathname={path} search="page=2" LinkComponent={Link} />);
    expect(html).not.toContain('插件运行情况'); expect(html).toContain('自定义工具 · 调用明细');
    path = '/workspace/operations/api/endpoints/%2Fapi%2Fv1%2Fstream';
    data = await loadOperations(path,'','owner');
    expect(get).toHaveBeenLastCalledWith('/api/operations/api/activity?pageSize=20&page=1&path=%2Fapi%2Fv1%2Fstream');
    html = renderToStaticMarkup(<OperationsView data={data} pathname={path} search="" LinkComponent={Link} />);
    expect(html).not.toContain('接口调用情况'); expect(html).not.toContain('密钥调用情况');
    expect(html).toContain('/workspace/operations/api/requests/request');
  });

});
