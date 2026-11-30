import { NotFoundException } from '@nestjs/common';
import { IntegrationActivityService } from './integration-activity.service';

const now = new Date('2026-11-29T08:00:00Z');
const query = { page: 2, pageSize: 20 };
function setup() {
  const tx = {
    $queryRaw: jest.fn(), plugin: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) }, agentPluginBinding: { findMany: jest.fn().mockResolvedValue([]) },
    operationTelemetry: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0), groupBy: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
    apiKey: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) }, message: { findFirst: jest.fn() },
  };
  const prisma = { ...tx, $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) };
  const records = { detail: jest.fn() };
  return { tx, records, service: new IntegrationActivityService(prisma as never, records as never) };
}

it('插件汇总使用全部记录并按工具归并，分页明细不会改变次数；选择字段不含鉴权凭证', async () => {
  const { tx, service } = setup();
  const group = { toolName: 'echo', pluginId: null, pluginName: null, pluginKind: null, total: 25, succeeded: 24, failed: 1, timed: 20, duration: 200, lastCalledAt: now };
  tx.plugin.findMany.mockResolvedValue([{ pluginId: 'plugin_echo', title: '回显', kind: 'builtin', enabled: false, connectionStatus: 'unknown', tools: [{ name: 'echo' }] }]);
  tx.$queryRaw.mockResolvedValueOnce([group]).mockResolvedValueOnce([{
    id: 'call', runId: 'run', conversationId: 'c', agentId: 'a', startedAt: now, durationMs: 0, status: 'succeeded', toolName: 'echo', pluginId: null,
    input: { authorization: 'secret' }, output: 'ok', error: null,
  }]).mockResolvedValueOnce([{ total: 25 }]);
  const result = await service.plugins('owner', { ...query, pluginId: 'plugin_echo' });
  expect(result.plugins[0]).toMatchObject({ total: 25, failed: 1, averageDurationMs: 10, kind: 'builtin', enabled: false });
  expect(result.calls).toMatchObject({ total: 25, page: 2 });
  expect(result.calls.items[0]).toMatchObject({ pluginId: 'plugin_echo', durationMs: 0, input: { authorization: '[REDACTED]' } });
  const sql = tx.$queryRaw.mock.calls[1][0];
  expect(sql.values).toContain('owner'); expect(sql.values).toContain('plugin_echo'); expect(sql.values).toContain(20);
  expect(sql.sql).toContain('NOT EXISTS'); expect(sql.sql).toContain('"userId"'); expect(sql.sql).toContain('"ownerId"');
  expect(tx.plugin.findMany.mock.calls[0][0].select).not.toHaveProperty('authCredential');
});

it('已绑定但没有工具或调用的插件也可以打开，不产生空 IN 查询', async () => {
  const { tx, service } = setup();
  tx.plugin.findMany.mockResolvedValue([{ pluginId: 'empty', title: '空插件', kind: 'http', enabled: true, connectionStatus: 'unknown', tools: [] }]);
  tx.agentPluginBinding.findMany.mockResolvedValue([{ pluginId: 'empty' }]);
  tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);
  const result = await service.plugins('owner', { ...query, page: 1, pluginId: 'empty' });
  expect(result.plugins[0]).toMatchObject({ total: 0, kind: 'http' }); expect(result.calls.total).toBe(0);
});

it('未知或其他用户插件记录不会触发明细查询', async () => {
  const { tx, service } = setup(); tx.$queryRaw.mockResolvedValueOnce([]);
  await expect(service.plugins('owner', { ...query, pluginId: 'private' })).rejects.toBeInstanceOf(NotFoundException);
  expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
});

it('API 汇总区分 HTTP 200 的业务失败与中断，筛选只影响明细', async () => {
  const { tx, service } = setup();
  tx.$queryRaw.mockResolvedValue([{ method: 'POST', path: '/api/v1/run', total: 3, completed: 1, failed: 1, cancelled: 1, averageDurationMs: 20, lastCalledAt: now.toISOString() }]);
  tx.operationTelemetry.groupBy.mockResolvedValue([{ apiKeyId: 'key', status: 'completed', _count: { _all: 1 } },{ apiKeyId: 'key', status: 'failed', _count: { _all: 1 } },{ apiKeyId: 'key', status: 'cancelled', _count: { _all: 1 } }]);
  tx.apiKey.findMany.mockResolvedValue([{ id: 'key', name: 'SDK 测试' }]);
  tx.operationTelemetry.findMany.mockResolvedValue([{ id: 'request', apiKeyId: 'key', agentId: 'a', runId: 'run', startedAt: now, durationMs: 0, status: 'failed', data: { method: 'POST', path: '/api/v1/run', httpStatus: 200, runtimeStatus: 'completed', businessStatus: 'failed' } }]);
  tx.operationTelemetry.count.mockResolvedValue(1);
  const result = await service.api('owner', { ...query, path: '/api/v1/run' });
  expect(result.endpoints[0].total).toBe(3); expect(result.byKey[0]).toMatchObject({ total: 3, failed: 1, cancelled: 1 });
  expect(result.requests.items[0]).toMatchObject({ keyName: 'SDK 测试', httpStatus: 200, status: 'failed', businessStatus: 'failed', durationMs: 0 });
  expect(tx.operationTelemetry.findMany.mock.calls[0][0].where).toMatchObject({ ownerId: 'owner', kind: 'api', data: { equals: '/api/v1/run' } });
});

it('请求详情先检查用户归属，越权时不读取关联运行或消息', async () => {
  const { tx, records, service } = setup(); tx.operationTelemetry.findFirst.mockResolvedValue(null);
  await expect(service.apiDetail('owner', 'request')).rejects.toBeInstanceOf(NotFoundException);
  expect(tx.operationTelemetry.findFirst).toHaveBeenCalledWith({ where: { id: 'request', ownerId: 'owner', kind: 'api' } });
  expect(records.detail).not.toHaveBeenCalled(); expect(tx.message.findFirst).not.toHaveBeenCalled();
});

it('插件详情按用户与调用 ID 独立读取，不依赖列表页并保留脱敏', async () => {
  const { tx, service } = setup();
  tx.$queryRaw.mockResolvedValue([{ id: 'old-run:2', runId: 'old-run', conversationId: null, agentId: null, startedAt: now, durationMs: 0, status: 'failed', toolName: 'echo', pluginId: 'plugin_echo', pluginName: '回显', pluginKind: 'builtin', source: 'agent', input: { token: 'secret' }, output: null, error: { code: 'TIMEOUT' } }]);
  const result = await service.pluginCall('owner', 'old-run:2');
  expect(result).toMatchObject({ pluginName: '回显', durationMs: 0, input: { token: '[REDACTED]' } });
  expect(tx.$queryRaw.mock.calls[0][0].values).toContain('owner');
  expect(tx.$queryRaw.mock.calls[0][0].values).toContain('old-run:2');
  expect(tx.plugin.findMany).not.toHaveBeenCalled();
});

it('不存在或越权的插件调用返回 404', async () => {
  const { tx, service } = setup(); tx.$queryRaw.mockResolvedValue([]);
  await expect(service.pluginCall('owner', 'private')).rejects.toBeInstanceOf(NotFoundException);
  expect(tx.plugin.findFirst).not.toHaveBeenCalled();
});

it('关联运行已删除时仍保留请求事实，不编造内部链路', async () => {
  const { tx, records, service } = setup();
  tx.operationTelemetry.findFirst.mockResolvedValue({ id: 'request', apiKeyId: null, agentId: 'a', runId: 'gone', startedAt: now, durationMs: 4, status: 'failed', data: { httpStatus: 502 } });
  records.detail.mockRejectedValue(new NotFoundException());
  expect(await service.apiDetail('owner', 'request')).toMatchObject({ runtime: null, question: null, answer: null, request: { httpStatus: 502, runId: 'gone' } });
});

it('请求详情按实际相邻消息匹配问题，运行事件再次脱敏', async () => {
  const { tx, records, service } = setup();
  tx.operationTelemetry.findFirst.mockResolvedValue({ id: 'request', apiKeyId: null, agentId: 'a', runId: 'run', startedAt: now, durationMs: 4, status: 'completed', data: {} });
  records.detail.mockResolvedValue({ id: 'run', assistantMessageId: 'answer', conversationId: 'c', events: [null, { type: 'tool.request', observedAt: now.toISOString(), data: { password: 'secret' } }] });
  tx.message.findFirst.mockResolvedValueOnce({ seq: 4, content: '实际回答' }).mockResolvedValueOnce({ content: '实际问题' });
  const result = await service.apiDetail('owner', 'request');
  expect(result).toMatchObject({ question: '实际问题', answer: '实际回答', runtime: { events: [{ data: { password: '[REDACTED]' } }] } });
  expect(tx.message.findFirst.mock.calls[1][0].where).toMatchObject({ seq: 3, role: 'user', conversation: { userId: 'owner' } });
});
