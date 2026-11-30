import { NotFoundException } from '@nestjs/common';
import { KnowledgeDocumentService } from './knowledge-document.service';
import { KnowledgeRetrievalService } from '../retrieval/knowledge-retrieval.service';
import { VISUAL_EMBEDDING_MODEL } from '../../../integrations/multimodal.client';
import { assertVisualAssets, officeVisualAssets } from './visual-document-content';
import type { NormalizedOfficeDocument } from './office-ast-converter';
import { KnowledgeRetrievalController } from '../retrieval/knowledge-retrieval.controller';

describe('视觉知识索引与检索', () => {
  it('携带原图的内部检索仍先校验服务凭证和 Agent 知识库权限', async () => {
    const previous = process.env.INTERNAL_SERVICE_TOKEN;
    process.env.INTERNAL_SERVICE_TOKEN = 'test-secret';
    try {
      const retrieval = { searchAuthorized: jest.fn().mockResolvedValue({ status: 'HIT', hits: [{ chunkId: 'picture' }] }), attachImages: jest.fn().mockResolvedValue([{ chunkId: 'picture', imageDataUrl: 'data:image/png;base64,AQ==' }]) };
      const access = { allowedIds: jest.fn().mockResolvedValue(['allowed-kb']) };
      const controller = new KnowledgeRetrievalController(retrieval as never, access as never);
      const input = { runId: 'run', actorId: 'owner', agentId: 'agent', knowledgeBaseIds: ['allowed-kb'], query: '蓝色人物', topK: 5, includeImages: true };
      await expect(controller.search(input, 'Bearer wrong')).rejects.toThrow('内部服务凭证无效');
      expect(access.allowedIds).not.toHaveBeenCalled();
      expect(retrieval.attachImages).not.toHaveBeenCalled();
      const result = await controller.search(input, 'Bearer test-secret');
      expect(result.data.hits[0]).toHaveProperty('imageDataUrl');
      expect(access.allowedIds).toHaveBeenCalledWith('owner', 'agent', ['allowed-kb']);
      expect(retrieval.attachImages).toHaveBeenCalledWith([{ chunkId: 'picture' }], ['allowed-kb']);
    } finally {
      if (previous === undefined) delete process.env.INTERNAL_SERVICE_TOKEN;
      else process.env.INTERNAL_SERVICE_TOKEN = previous;
    }
  });
  it('回答原图只能来自已授权且仍可用的命中片段，元数据检索不包含原图', async () => {
    const prisma = { knowledgeChunk: { findMany: jest.fn().mockResolvedValue([{ id: 'picture', imageBytes: Buffer.from([1, 2]), imageMimeType: 'image/png' }]) } };
    const service = new KnowledgeRetrievalService(prisma as never, {} as never, {} as never);
    const hit = { chunkId: 'picture', knowledgeBaseId: 'kb', documentId: 'doc', documentTitle: '图片', content: '说明', startOffset: 0, endOffset: 0, sourceRanges: null, score: 0.8, visual: { mimeType: 'image/png', location: {} } };
    await expect(service.attachImages([hit], ['kb'])).resolves.toEqual([{ ...hit, imageDataUrl: 'data:image/png;base64,AQI=' }]);
    expect(prisma.knowledgeChunk.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ knowledgeBaseId: { in: ['kb'] }, enabled: true, document: { status: 'READY' }, knowledgeBase: { status: 'ACTIVE' } }) }));
    expect(hit).not.toHaveProperty('imageDataUrl');
    prisma.knowledgeChunk.findMany.mockResolvedValue([]);
    await expect(service.attachImages([hit], ['kb'])).rejects.toThrow('命中的原图已不可用');
  });
  it('保留 PPT 图片所属幻灯片与同页原文，不关联其他幻灯片文字', () => {
    const document: NormalizedOfficeDocument = {
      format: 'pptx', sections: [], rawText: '', unplacedAttachmentIndexes: [],
      attachments: [{ type: 'image', extension: 'png', name: 'image.png', mimeType: 'image/png', data: 'AQ==' }],
      images: [{ id: 'picture', attachmentName: 'image.png', attachmentIndex: 0, source: { path: 'content.1.children.0', slideNumber: 2 } }],
      segments: [
        { kind: 'paragraph', text: '关联人物介绍', startOffset: 0, endOffset: 6, source: { path: 'content.1.children.1', slideNumber: 2 } },
        { kind: 'paragraph', text: '其他页面', startOffset: 8, endOffset: 12, source: { path: 'content.0.children.0', slideNumber: 1 } },
      ],
    };
    const assets = officeVisualAssets(document);
    expect(assets[0]).toMatchObject({ bytes: Buffer.from([1]), location: { slideNumber: 2, path: 'content.1.children.0' }, context: '关联人物介绍' });
    expect(() => assertVisualAssets(Array(51).fill(assets[0]))).toThrow('最多支持 50');
  });

  it('已完成资料可以原子重建索引，处理中的资料不能重复提交', async () => {
    const document = { id: 'doc', knowledgeBase: { workspaceId: 'owner', status: 'ACTIVE' }, createdAt: new Date(), updatedAt: new Date() };
    const prisma = { knowledgeDocument: { findUnique: jest.fn().mockResolvedValue(document), updateMany: jest.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 }) } };
    const service = new KnowledgeDocumentService(prisma as never, {} as never, {} as never);
    const schedule = jest.fn();
    (service as unknown as { schedule(id: string): void }).schedule = schedule;
    await service.retry('doc', 'owner');
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'doc', status: { in: ['FAILED', 'READY'] } } }));
    await expect(service.retry('doc', 'owner')).rejects.toThrow('文档正在处理');
    expect(schedule).toHaveBeenCalledTimes(1);
  });
  it('没有 OCR 文本的图片仍保存原图向量，不能伪造文字偏移', async () => {
    const tx = { knowledgeChunk: { deleteMany: jest.fn(), createMany: jest.fn() }, $executeRaw: jest.fn(), knowledgeDocument: { update: jest.fn() } };
    const prisma = {
      knowledgeDocument: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'doc', knowledgeBaseId: 'kb', title: '人物', sourceType: 'IMAGE', sourceBytes: Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), originalFileName: 'person.png' }), update: jest.fn() },
      knowledgeBase: { findUniqueOrThrow: jest.fn().mockResolvedValue({ workspaceId: 'owner' }) },
      $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<void>) => callback(tx)),
    };
    const embedding = { embed: jest.fn() };
    const visual = { enabled: true, embed: jest.fn().mockResolvedValue([Array(512).fill(0.1)]) };
    const ocr = { recognizeImage: jest.fn().mockResolvedValue({ status: 'ok', pages: [{ pageNumber: 1, method: 'ocr', text: '' }] }) };
    const service = new KnowledgeDocumentService(prisma as never, embedding as never, ocr as never, undefined, visual as never);
    await (service as unknown as { process(id: string): Promise<void> }).process('doc');
    expect(embedding.embed).not.toHaveBeenCalled();
    expect(visual.embed).toHaveBeenCalledWith([{ image: 'data:image/png;base64,iVBORw0KGgo=' }]);
    expect(tx.knowledgeChunk.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ imageMimeType: 'image/png', startOffset: 0, endOffset: 0, imageBytes: Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]) })] });
    expect(tx.knowledgeDocument.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'READY', chunkCount: 1 }) }));
  });

  it('文字未出现蓝色时仍可通过视觉通道召回，并用原图重排；不向响应泄露原图字节', async () => {
    const hit = { chunkId: 'text', knowledgeBaseId: 'kb', documentId: 'doc', documentTitle: '人物', content: '人物说明', startOffset: 0, endOffset: 4, sourceRanges: null, score: 0.99 };
    const prisma = {
      knowledgeBase: { findMany: jest.fn().mockResolvedValue([{ id: 'kb', workspaceId: 'owner' }]) },
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([{ id: 'doc', title: '03_米提亚_抽卡立绘' }, { id: 'other-doc', title: '01_米提亚_角色立绘' }]) },
      knowledgeChunk: { findFirst: jest.fn().mockResolvedValueOnce({ id: 'text' }).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'picture' }) },
      $queryRaw: jest.fn().mockResolvedValueOnce([hit]).mockResolvedValueOnce([{ ...hit, chunkId: 'picture', content: '插图', startOffset: 0, endOffset: 0, imageBytes: Uint8Array.from([1]), imageMimeType: 'image/png', visualLocation: { pageNumber: 2 } }]),
    };
    const visual = { enabled: true, embed: jest.fn().mockResolvedValue([[1, 2]]), rerank: jest.fn().mockResolvedValue([{ index: 1, score: 0.9 }, { index: 0, score: 0.1 }]) };
    const service = new KnowledgeRetrievalService(prisma as never, { embed: jest.fn().mockResolvedValue({ model: 'bge', vectors: [[3, 4]] }) } as never, { record: jest.fn() } as never, visual as never);
    const result = await service.searchAuthorized(['kb'], '查看抽卡立绘中的蓝色人物', 1);
    expect(visual.embed).toHaveBeenCalledWith(['查看抽卡立绘中的蓝色人物']);
    expect(visual.rerank).toHaveBeenCalledWith('查看抽卡立绘中的蓝色人物', ['人物说明', { image: 'data:image/png;base64,AQ==' }]);
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({ chunkId: 'picture', score: 0.9, visual: { mimeType: 'image/png', location: { pageNumber: 2 } } });
    expect(JSON.stringify(result)).not.toContain('imageBytes');
    const sql = prisma.$queryRaw.mock.calls[1][0];
    expect(sql.values).toContain(VISUAL_EMBEDDING_MODEL);
    expect(sql.values).toContain('kb');
    expect(sql.values).toContain('doc');
    expect(sql.values).not.toContain('other-doc');
    expect(prisma.$queryRaw.mock.calls[0][0].values).toContain('doc');
    expect(sql.text).toContain("c.enabled = true AND d.status = 'READY' AND kb.status = 'ACTIVE'");
  });

  it('图片预览必须按当前工作区授权', async () => {
    const prisma = { knowledgeChunk: { findFirst: jest.fn().mockResolvedValue(null) } };
    const service = new KnowledgeDocumentService(prisma as never, {} as never, {} as never);
    await expect(service.visual('other-chunk', 'owner')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.knowledgeChunk.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'other-chunk', knowledgeBase: { workspaceId: 'owner' } } }));
  });
});
