import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { KnowledgeRetrievalAccess } from './knowledge-retrieval-access';
import { KnowledgeRetrievalController } from './knowledge-retrieval.controller';
import { KnowledgeRetrievalService } from './knowledge-retrieval.service';

function setupAccess() {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ id: 'user-1' }) },
    knowledgeBase: { findMany: jest.fn().mockResolvedValue([
      { id: 'kb-active', status: 'ACTIVE', workspaceId: 'user-1' },
      { id: 'kb-disabled', status: 'DISABLED', workspaceId: 'user-1' },
      { id: 'kb-other', status: 'ACTIVE', workspaceId: 'user-2' },
    ]) },
  };
  return { access: new KnowledgeRetrievalAccess(prisma as never), prisma };
}

describe('KnowledgeRetrievalAccess.workflowAllowedIds', () => {
  it('allows active KBs of the actor workspace without an Agent binding', async () => {
    const { access } = setupAccess();
    await expect(access.workflowAllowedIds('user-1', 'user-1', ['kb-active'])).resolves.toEqual(['kb-active']);
  });

  it('rejects an unknown actor', async () => {
    const { access, prisma } = setupAccess();
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(access.workflowAllowedIds('missing', 'missing', ['kb-active'])).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    ['another workspace', 'user-2', ['kb-active']],
    ['a KB of another workspace', 'user-1', ['kb-other']],
    ['a disabled KB', 'user-1', ['kb-active', 'kb-disabled']],
    ['a missing KB', 'user-1', ['kb-missing']],
  ])('rejects %s instead of returning NO_HIT', async (_name, workspaceId, ids) => {
    const { access } = setupAccess();
    await expect(access.workflowAllowedIds('user-1', workspaceId, ids)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('KnowledgeRetrievalService workflow options', () => {
  function setupService() {
    const prisma = {
      knowledgeBase: { findMany: jest.fn().mockResolvedValue([{ id: 'kb-1', workspaceId: 'user-1' }]) },
      knowledgeChunk: { findFirst: jest.fn().mockResolvedValueOnce({ id: 'chunk-1' }).mockResolvedValueOnce(null) },
      $queryRaw: jest.fn().mockResolvedValue([
        { chunkId: 'high', knowledgeBaseId: 'kb-1', documentId: 'd', documentTitle: 'T', content: 'a', startOffset: 0, endOffset: 1, sourceRanges: null, score: 0.8 },
        { chunkId: 'low', knowledgeBaseId: 'kb-1', documentId: 'd', documentTitle: 'T', content: 'b', startOffset: 1, endOffset: 2, sourceRanges: null, score: 0.2 },
      ]),
    };
    const embedding = { embed: jest.fn().mockResolvedValue({ model: 'm', vectors: [Array(512).fill(0.01)] }) };
    const telemetry = { record: jest.fn() };
    return { service: new KnowledgeRetrievalService(prisma as never, embedding as never, telemetry as never), prisma, embedding, telemetry };
  }

  it('accepts topK below 5 and filters hits under minScore', async () => {
    const { service, prisma } = setupService();
    const result = await service.searchAuthorized(['kb-1'], '问题', 3, undefined, 0.5);
    expect(result.status).toBe('HIT');
    expect(result.hits.map((hit) => hit.chunkId)).toEqual(['high']);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('returns NO_HIT when every hit is under minScore', async () => {
    const { service } = setupService();
    await expect(service.searchAuthorized(['kb-1'], '问题', 5, undefined, 0.9)).resolves.toEqual({ status: 'NO_HIT', hits: [] });
  });

  it.each([
    [0.5, 'HIT', 1],
    [0.9, 'NO_HIT', 0],
  ])('records the filtered result with minScore %s and preserves embedding scope', async (minScore, status, itemCount) => {
    const { service, embedding, telemetry } = setupService();
    const scope = { ownerId: 'user-1', agentId: 'agent-1', runId: 'run-1', source: 'chat' as const };
    const result = await service.searchAuthorized(['kb-1'], 'q', 3, scope, minScore as number);
    expect(result.status).toBe(status);
    expect(result.hits).toHaveLength(itemCount as number);
    expect(embedding.embed).toHaveBeenCalledWith(['q'], {
      ...scope, source: 'retrieval', knowledgeBaseIds: ['kb-1'],
    });
    expect(telemetry.record).toHaveBeenCalledWith(expect.objectContaining({
      ownerId: scope.ownerId, agentId: scope.agentId, runId: scope.runId, status, itemCount,
      data: expect.objectContaining({ hits: result.hits, source: 'chat' }),
    }));
  });

  it('still rejects topK outside 1-5', async () => {
    const { service } = setupService();
    await expect(service.searchAuthorized(['kb-1'], '问题', 6)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('POST /internal/knowledge/workflow-retrieval', () => {
  const input = {
    actorId: 'user-1', workspaceId: 'user-1', workflowId: 'wf-1', runId: 'run-1', nodeId: 'node-k',
    knowledgeBaseIds: ['kb-1'], query: '问题', topK: 3, minScore: 0.4,
  };

  beforeEach(() => { process.env.INTERNAL_SERVICE_TOKEN = 'secret'; });
  afterEach(() => { delete process.env.INTERNAL_SERVICE_TOKEN; });

  it('checks the internal token and workspace access before searching', async () => {
    const retrieval = { searchAuthorized: jest.fn().mockResolvedValue({ status: 'NO_HIT', hits: [] }) };
    const access = { workflowAllowedIds: jest.fn().mockResolvedValue(['kb-1']) };
    const controller = new KnowledgeRetrievalController(retrieval as never, access as never);

    await expect(controller.searchForWorkflow(input, 'Bearer wrong')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(access.workflowAllowedIds).not.toHaveBeenCalled();

    await expect(controller.searchForWorkflow(input, 'Bearer secret')).resolves.toEqual({
      code: 200, message: 'ok', data: { status: 'NO_HIT', hits: [] },
    });
    expect(access.workflowAllowedIds).toHaveBeenCalledWith('user-1', 'user-1', ['kb-1']);
    expect(retrieval.searchAuthorized).toHaveBeenCalledWith(['kb-1'], '问题', 3, undefined, 0.4);
  });
});
