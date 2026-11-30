import { Injectable } from '@nestjs/common';
import { EmbeddingUnavailableError, EMBEDDING_DIMENSION } from './embedding.client';

export const VISUAL_EMBEDDING_MODEL = 'Qwen/Qwen3-VL-Embedding-8B';
export const VISUAL_RERANK_MODEL = 'Qwen/Qwen3-VL-Reranker-8B';
export type MultimodalInput = string | { image: string };

export function imageInput(bytes: Uint8Array, mimeType: string): { image: string } {
  return { image: `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}` };
}

@Injectable()
export class MultimodalClient {
  get enabled(): boolean { return process.env.MULTIMODAL_RETRIEVAL_ENABLED === 'true'; }

  private async request(path: string, body: object): Promise<Record<string, unknown>> {
    const url = process.env.MULTIMODAL_BASE_URL;
    const key = process.env.MULTIMODAL_API_KEY;
    if (!this.enabled || !url || !key) throw new EmbeddingUnavailableError('多模态检索服务未配置');
    try {
      const response = await fetch(`${url.replace(/\/$/, '')}/${path}`, {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result: unknown = await response.json();
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid response');
      return result as Record<string, unknown>;
    } catch {
      // 不记录请求体，避免把图片原文、密钥和供应商响应写入日志。
      throw new EmbeddingUnavailableError(`多模态 ${path} 服务调用失败`);
    }
  }

  async embed(inputs: MultimodalInput[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let start = 0; start < inputs.length; start += 4) {
      const batch = inputs.slice(start, start + 4);
      const body = await this.request('embeddings', { model: VISUAL_EMBEDDING_MODEL, input: batch, dimensions: EMBEDDING_DIMENSION });
      if (body.model !== VISUAL_EMBEDDING_MODEL || !Array.isArray(body.data) || body.data.length !== batch.length) {
        throw new EmbeddingUnavailableError('多模态向量响应无效');
      }
      const data = body.data as Array<{ index: number; embedding: number[] }>;
      const indices = new Set<number>();
      for (const row of data) {
        if (!row || typeof row !== 'object' || !Number.isInteger(row.index) || row.index < 0 || row.index >= batch.length || indices.has(row.index) ||
            !Array.isArray(row.embedding) || row.embedding.length !== EMBEDDING_DIMENSION ||
            !row.embedding.every(value => typeof value === 'number' && Number.isFinite(value)) || !row.embedding.some(value => value !== 0)) {
          throw new EmbeddingUnavailableError('多模态向量维度或索引无效');
        }
        indices.add(row.index);
      }
      vectors.push(...data.sort((a, b) => a.index - b.index).map(row => row.embedding));
    }
    return vectors;
  }

  async rerank(query: string, documents: MultimodalInput[]): Promise<Array<{ index: number; score: number }>> {
    const body = await this.request('rerank', { model: VISUAL_RERANK_MODEL, query, documents, top_n: documents.length, return_documents: false });
    if (!Array.isArray(body.results) || body.results.length !== documents.length) throw new EmbeddingUnavailableError('多模态重排响应无效');
    const seen = new Set<number>();
    return body.results.map((value: { index: number; relevance_score: number }) => {
      if (!value || typeof value !== 'object' || !Number.isInteger(value.index) || value.index < 0 || value.index >= documents.length || seen.has(value.index) ||
          typeof value.relevance_score !== 'number' || !Number.isFinite(value.relevance_score) || value.relevance_score < 0 || value.relevance_score > 1) {
        throw new EmbeddingUnavailableError('多模态重排分数或索引无效');
      }
      seen.add(value.index);
      return { index: value.index, score: value.relevance_score };
    }).sort((a, b) => b.score - a.score || a.index - b.index);
  }
}
