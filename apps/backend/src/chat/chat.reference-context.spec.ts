import { ChatService } from './chat.service';
import type { RuntimeAgentConfig } from '../modules/agents/types';

it('仅复用当前用户和绑定库的真实引用，并重新检查源片段启用状态与权限', async () => {
  const runs = jest.fn().mockResolvedValue([{ events: [
    { type: 'runtime.result', data: { citations: [
      { chunkId: 'current', knowledgeBaseId: 'bound' },
      { chunkId: 'current', knowledgeBaseId: 'bound' },
      { chunkId: 'revoked', knowledgeBaseId: 'unbound' },
    ] } },
    { type: 'message.delta', data: { content: '我是冰元素公主' } },
  ] }]);
  const chunks = jest.fn().mockResolvedValue([{ id: 'current', content: '人物实际使用雷元素', document: { title: '档案' } }]);
  const service = new ChatService({ operationRuntimeRun: { findMany: runs }, knowledgeChunk: { findMany: chunks } } as never,
    {} as never, {} as never, {} as never, {} as never);
  const config = { id: 'agent', knowledgeBaseIds: ['bound'] } as RuntimeAgentConfig;
  const result = await (service as unknown as { referenceContext(c: string, u: string, a: RuntimeAgentConfig): Promise<string> })
    .referenceContext('conversation', 'owner', config);
  expect(runs).toHaveBeenCalledWith(expect.objectContaining({ where: { conversationId: 'conversation', userId: 'owner', agentId: 'agent', status: 'completed' } }));
  expect(chunks).toHaveBeenCalledWith(expect.objectContaining({ where: {
    id: { in: ['current'] }, enabled: true, knowledgeBaseId: { in: ['bound'] },
    knowledgeBase: { workspaceId: 'owner', status: 'ACTIVE' }, document: { status: 'READY' },
  } }));
  expect(result).toBe('[current] 档案\n人物实际使用雷元素\n');
});
