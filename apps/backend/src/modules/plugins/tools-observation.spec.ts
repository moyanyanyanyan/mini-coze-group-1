import { ToolsController } from './tools.controller';

function setup(agentId = 'agent') {
  const body = { actorId: 'owner', agentId, runId: 'run', toolCallId: 'call', toolName: 'echo_text', arguments: { token: 'hidden', text: 'hello' } };
  const plugins = { executeTool: jest.fn().mockResolvedValue({ code: 200, data: { status: 'succeeded', output: 'hello' } }) };
  const prisma = { agent: { findFirst: jest.fn().mockResolvedValue({ id: 'agent' }) }, workflowRun: { findFirst: jest.fn().mockResolvedValue({ id: 'run' }) }, plugin: { findFirst: jest.fn().mockResolvedValue({ pluginId: 'echo', title: '回显', kind: 'builtin' }) } };
  const telemetry = { record: jest.fn() };
  const controller = new ToolsController(plugins as never, prisma as never, telemetry as never, { get: () => 'service' } as never);
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const execute = () => controller.execute(body, { headers: { 'x-plugin-service-token': 'service' } } as never, response as never);
  return { execute, body, prisma, plugins, telemetry };
}
it('采集插件来源快照，输入凭据脱敏', async () => {
  const { execute, telemetry } = setup(); await execute();
  expect(telemetry.record).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'owner', agentId: 'agent', data: expect.objectContaining({ pluginId: 'echo', pluginKind: 'builtin', source: 'agent', input: { token: '[REDACTED]', text: 'hello' } }) }));
});
it('工作流工具调用先验证运行归属，计入插件统计', async () => {
  const { execute, prisma, telemetry } = setup('workflow:wf'); await execute();
  expect(prisma.agent.findFirst).not.toHaveBeenCalled();
  expect(prisma.workflowRun.findFirst.mock.calls[0][0].where).toMatchObject({ workflowId: 'wf', userId: 'owner', workflow: { creatorId: 'owner', workspaceId: 'owner' } });
  expect(telemetry.record).toHaveBeenCalledWith(expect.objectContaining({ agentId: null, runId: 'run', data: expect.objectContaining({ source: 'workflow' }) }));
});
it('无法确认工具调用归属时不写入其他用户统计', async () => {
  const { execute, prisma, telemetry } = setup(); prisma.agent.findFirst.mockResolvedValue(null as never); await execute();
  expect(telemetry.record).not.toHaveBeenCalled();
});
it('服务鉴权失败时不使用请求中的 actorId 归属调用', async () => {
  const { execute, plugins, telemetry } = setup(); plugins.executeTool.mockResolvedValue({ code: 401, data: null } as never); await execute();
  expect(telemetry.record).not.toHaveBeenCalled();
});
it('工具服务返回 HTTP 500 时仍记录本次失败，不丢失调用次数', async () => {
  const { execute, plugins, telemetry } = setup();
  plugins.executeTool.mockResolvedValue({ code: 500, message: '工具执行服务暂时不可用', data: null } as never);
  await execute();
  expect(telemetry.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', data: expect.objectContaining({ result: { error: { code: 'HTTP_500', message: '工具执行服务暂时不可用' } } }) }));
});
