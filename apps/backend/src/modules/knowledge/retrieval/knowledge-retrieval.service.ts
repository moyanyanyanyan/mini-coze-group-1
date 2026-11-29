import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { EmbeddingClient, EmbeddingUnavailableError } from '../../../integrations/embedding.client';
import { OperationTelemetryService } from '../../operations/collection/telemetry.service';

import {
  parseChunkSourceRanges,
  type ChunkSourceRanges,
} from '../documents/office-chunk-source';

interface RetrievalScope { ownerId: string; agentId?: string; runId?: string; source: 'chat' | 'preview'; }

export interface KnowledgeHit {
  chunkId: string;
  knowledgeBaseId: string;
  documentId: string;
  documentTitle: string;
  content: string;
  startOffset: number;
  endOffset: number;
  sourceRanges: ChunkSourceRanges | null;
  score: number;
}

type RawKnowledgeHit = Omit<KnowledgeHit, 'sourceRanges'> & {
  sourceRanges: unknown;
};

@Injectable()
export class KnowledgeRetrievalService {
  constructor(private readonly prisma: PrismaService, private readonly embedding: EmbeddingClient, private readonly telemetry: OperationTelemetryService) {}

  // The caller must first verify actor, agent, workspace and binding permissions.
  // minScore 供工作流节点过滤低分片段；Agent 聊天检索不传，行为不变。
  async searchAuthorized(knowledgeBaseIds: string[], query: string, topK = 5, scope?: RetrievalScope, minScore?: number): Promise<{ status: 'HIT' | 'NO_HIT'; hits: KnowledgeHit[] }> {
    if (typeof query !== 'string' || !query.trim() || Array.from(query).length > 8000) {
      throw new BadRequestException('问题长度必须为 1～8000 字符');
    }
    const startedAt = new Date();
    let result: { status: 'HIT' | 'NO_HIT'; hits: KnowledgeHit[] } | undefined;
    try {
      result = await this.performSearch(knowledgeBaseIds, query.trim(), topK, scope);
      if (minScore !== undefined) {
        const hits = result.hits.filter((hit) => hit.score >= minScore);
        result = { status: hits.length ? 'HIT' : 'NO_HIT', hits };
      }
      return result;
    } catch (error) {
      if (error instanceof ForbiddenException || error instanceof ServiceUnavailableException) {throw error;}
      throw new ServiceUnavailableException('知识库检索服务不可用');
    } finally {
      if (scope) await this.telemetry.record({ ownerId: scope.ownerId, kind: 'retrieval', status: result?.status ?? 'FAILED',
        startedAt, durationMs: Date.now() - startedAt.getTime(), knowledgeBaseId: knowledgeBaseIds.length === 1 ? knowledgeBaseIds[0] : null,
        agentId: scope.agentId, runId: scope.runId, itemCount: result?.hits.length ?? 0,
        data: { query: query.trim(), baseIds: knowledgeBaseIds, source: scope.source, hits: result?.hits.map(hit => ({ ...hit, sourceRanges: hit.sourceRanges as unknown as Prisma.InputJsonValue })) ?? [] } });
    }
  }

  private async performSearch(knowledgeBaseIds: string[], query: string, topK: number, scope?: RetrievalScope): Promise<{ status: 'HIT' | 'NO_HIT'; hits: KnowledgeHit[] }> {
    const ids = [...new Set(knowledgeBaseIds)];
    // Agent 入口的 DTO 固定 topK=5；工作流入口允许 1～5。
    if (ids.length !== knowledgeBaseIds.length || ids.length === 0 || !Number.isInteger(topK) || topK < 1 || topK > 5) {
      throw new ForbiddenException('知识库检索范围无效');
    }
    const bases = await this.prisma.knowledgeBase.findMany({
      where: { id: { in: ids }, status: 'ACTIVE' },
      select: { id: true, workspaceId: true },
    });
    if (bases.length !== ids.length || new Set(bases.map((base) => base.workspaceId)).size !== 1) {
      throw new ForbiddenException('知识库不存在或不可访问');
    }

    const readyChunk = await this.prisma.knowledgeChunk.findFirst({
      where: { knowledgeBaseId: { in: ids }, enabled: true, document: { status: 'READY' }, vector: { isNot: null } },
      select: { id: true },
    });
    if (!readyChunk) {return { status: 'NO_HIT', hits: [] };}

    let model: string;
    let distance: Prisma.Sql;
    try {
      // 每段最多 600 个 Unicode 字符，保留问题末尾；纯空白段没有检索内容。
      const parts = query.match(/.{1,600}/gsu)!.filter((part) => part.trim());
      const embedded = await this.embedding.embed(parts, scope ? { ...scope, source: 'retrieval', knowledgeBaseIds: ids } : undefined);
      model = embedded.model;
      const distances = embedded.vectors.map((vector) => Prisma.sql`v.embedding <=> ${'[' + vector.join(',') + ']'}::vector`);
      // 每个片段取与整道问题各段最接近的距离，单段时保留原查询。
      distance = distances.length === 1 ? distances[0] : Prisma.sql`LEAST(${Prisma.join(distances)})`;
    } catch (error) {
      if (error instanceof EmbeddingUnavailableError) {throw new ServiceUnavailableException('Embedding 服务不可用');}
      throw error;
    }

    const incompatibleChunk = await this.prisma.knowledgeChunk.findFirst({
        where: {
          knowledgeBaseId: { in: ids }, enabled: true, document: { status: 'READY' },
          vector: { is: { model: { not: model } } },
        },
        select: { id: true },
    });
    if (incompatibleChunk) {throw new ServiceUnavailableException('知识库向量模型版本不一致，需要重新索引');}

    const hits: KnowledgeHit[] = [];
    for (const knowledgeBaseId of ids) {
      const rows = await this.prisma.$queryRaw<RawKnowledgeHit[]>(Prisma.sql`
          SELECT c.id AS "chunkId", c."knowledgeBaseId", c."documentId",
                 d.title AS "documentTitle", c.content, c."startOffset", c."endOffset",
                 c."sourceRanges" AS "sourceRanges",
                 (1 - (${distance}))::double precision AS score
          FROM "KnowledgeChunk" c
          JOIN "KnowledgeChunkVector" v ON v."chunkId" = c.id
          JOIN "KnowledgeDocument" d ON d.id = c."documentId"
          JOIN "KnowledgeBase" kb ON kb.id = c."knowledgeBaseId"
          WHERE c."knowledgeBaseId" = ${knowledgeBaseId}
            AND c.enabled = true AND d.status = 'READY' AND kb.status = 'ACTIVE'
            AND v.model = ${model} AND v.dimension = 512
          ORDER BY ${distance}, c.id
          LIMIT ${topK}
      `);
      hits.push(...rows.map((row) => ({
        ...row,
        sourceRanges: parseChunkSourceRanges(row.sourceRanges),
      })));
    }
    hits.sort((a, b) => b.score - a.score || a.knowledgeBaseId.localeCompare(b.knowledgeBaseId) ||
      a.documentId.localeCompare(b.documentId) || a.chunkId.localeCompare(b.chunkId));
    return { status: hits.length ? 'HIT' : 'NO_HIT', hits };
  }
}
