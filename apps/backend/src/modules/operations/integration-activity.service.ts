import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { OperationsApiActivity, OperationsApiRequest, OperationsApiRequestDetail, OperationsPluginActivity, OperationsPluginSummary, OperationsPluginCall } from '@minicoze/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { OperationRecordsService } from './collection/operation-records.service';
import { sanitizeObservation } from './collection/runtime-collector.service';
import { OperationsIntegrationQuery } from './operations.dto';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
const text = (value: unknown): string | null => typeof value === 'string' && value.length > 0 ? value : null;
const paging = (q: OperationsIntegrationQuery) => ({ skip: (q.page - 1) * q.pageSize, take: q.pageSize });
function page<T>(items: T[], total: number, q: OperationsIntegrationQuery) {
  return { items, total, page: q.page, pageSize: q.pageSize, asOf: new Date().toISOString() };
}

// 优先使用工具接口的审计记录；旧版流式事件只在没有对应审计记录时补入，避免重复计数。
function callsSql(userId: string) {
  return Prisma.sql`
    SELECT t.id::text AS id,t."runId",r."conversationId",t."agentId",t."startedAt",t."durationMs",t.status,
      t.data->>'toolName' AS "toolName",t.data->>'pluginId' AS "pluginId",t.data->>'pluginName' AS "pluginName",t.data->>'pluginKind' AS "pluginKind",
      t.data->>'source' AS source,t.data->'input' AS input,t.data->'result'->'output' AS output,t.data->'result'->'error' AS error
    FROM "OperationTelemetry" t LEFT JOIN "OperationRuntimeRun" r ON r.id::text=t."runId" AND r."userId"=${userId}::uuid
    WHERE t."ownerId"=${userId} AND t.kind='tool'
    UNION ALL
    SELECT r.id::text||':'||e.ordinality::text,r.id::text,r."conversationId",r."agentId",r."startedAt",NULL::int,
      e.value->'data'->>'status',e.value->'data'->>'toolName',NULL::text,NULL::text,NULL::text,r.source,
      NULL::jsonb,e.value->'data'->'output',e.value->'data'->'error'
    FROM "OperationRuntimeRun" r CROSS JOIN LATERAL jsonb_array_elements(r.events) WITH ORDINALITY e(value,ordinality)
    WHERE r."userId"=${userId}::uuid AND EXISTS(SELECT 1 FROM "Conversation" c WHERE c.id=r."conversationId" AND c."userId"=${userId}::uuid)
      AND e.value->>'type'='tool.completed' AND NOT EXISTS(
        SELECT 1 FROM "OperationTelemetry" t WHERE t."ownerId"=${userId} AND t.kind='tool' AND t."runId"=r.id::text
          AND t.data->>'toolCallId'=e.value->'data'->>'toolCallId')`;
}

interface CallRow {
  id: string; runId: string | null; conversationId: string | null; agentId: string | null;
  startedAt: Date; durationMs: number | null; status: string; toolName: string; pluginId: string | null;
  pluginName: string | null; pluginKind: string | null; source: string | null; input: unknown; output: unknown; error: unknown;
}
interface ToolGroup {
  toolName: string; pluginId: string | null; pluginName: string | null; pluginKind: string | null;
  total: number; succeeded: number; failed: number; timed: number; duration: number; lastCalledAt: Date;
}

@Injectable()
export class IntegrationActivityService {
  constructor(private readonly prisma: PrismaService, private readonly records: OperationRecordsService) {}

  async plugins(userId: string, q: OperationsIntegrationQuery): Promise<OperationsPluginActivity> {
    return this.prisma.$transaction(async tx => {
      const source = callsSql(userId);
      const [groups, catalog, bindings] = await Promise.all([
        tx.$queryRaw<ToolGroup[]>(Prisma.sql`WITH calls AS (${source})
          SELECT "toolName","pluginId","pluginName","pluginKind",COUNT(*)::int AS total,
            COUNT(*) FILTER(WHERE status='succeeded')::int AS succeeded,COUNT(*) FILTER(WHERE status='failed')::int AS failed,
            COUNT("durationMs")::int AS timed,COALESCE(SUM("durationMs"),0)::float8 AS duration,MAX("startedAt") AS "lastCalledAt"
          FROM calls GROUP BY "toolName","pluginId","pluginName","pluginKind"`),
        // 插件目录是全局可见的，只选择展示字段，不读取远端鉴权配置。
        tx.plugin.findMany({ select: { pluginId: true, title: true, kind: true, enabled: true, connectionStatus: true, tools: true } }),
        tx.agentPluginBinding.findMany({ where: { agent: { ownerId: userId } }, select: { pluginId: true } }),
      ]);
      const toolsOf = (tools: unknown) => Array.isArray(tools) ? tools.flatMap(tool => text(object(tool).name) ?? []) : [];
      const byTool = new Map(catalog.flatMap(plugin => toolsOf(plugin.tools).map(name => [name, plugin] as const)));
      const summaries = new Map<string, OperationsPluginSummary & { duration: number; timed: number }>();
      for (const plugin of catalog.filter(plugin => bindings.some(binding => binding.pluginId === plugin.pluginId))) {
        summaries.set(plugin.pluginId, { id: plugin.pluginId, name: plugin.title, kind: plugin.kind, enabled: plugin.enabled,
          connectionStatus: plugin.connectionStatus, tools: toolsOf(plugin.tools), total: 0, succeeded: 0, failed: 0,
          averageDurationMs: null, lastCalledAt: null, duration: 0, timed: 0 });
      }
      for (const group of groups) {
        const plugin = group.pluginId ? catalog.find(p => p.pluginId === group.pluginId) : byTool.get(group.toolName);
        const id = group.pluginId ?? plugin?.pluginId ?? `unknown:${group.toolName}`;
        const item = summaries.get(id) ?? { id, name: group.pluginName ?? plugin?.title ?? group.toolName,
          kind: group.pluginKind ?? plugin?.kind ?? null, enabled: plugin?.enabled ?? null,
          connectionStatus: plugin?.connectionStatus ?? null, tools: plugin ? toolsOf(plugin.tools) : [],
          total: 0, succeeded: 0, failed: 0, averageDurationMs: null, lastCalledAt: null, duration: 0, timed: 0 };
        item.tools = [...new Set([...item.tools, group.toolName])];
        item.total += group.total; item.succeeded += group.succeeded; item.failed += group.failed;
        item.duration += group.duration; item.timed += group.timed;
        const at = group.lastCalledAt.toISOString();
        if (!item.lastCalledAt || at > item.lastCalledAt) item.lastCalledAt = at;
        item.averageDurationMs = item.timed ? item.duration / item.timed : null;
        summaries.set(id, item);
      }
      const plugins = [...summaries.values()].sort((a,b) => b.total-a.total || a.name.localeCompare(b.name)).map(({duration: _duration, timed: _timed, ...item}) => item);
      const selected = q.pluginId ? plugins.find(plugin => plugin.id === q.pluginId) : undefined;
      if (q.pluginId && !selected) throw new NotFoundException('插件运行记录不存在或不可访问');
      const filter = !selected ? Prisma.empty : selected.tools.length
        ? Prisma.sql`WHERE "pluginId"=${selected.id} OR ("pluginId" IS NULL AND "toolName" IN (${Prisma.join(selected.tools)}))`
        : Prisma.sql`WHERE "pluginId"=${selected.id}`;
      const [rows, count] = await Promise.all([
        tx.$queryRaw<CallRow[]>(Prisma.sql`WITH calls AS (${source}) SELECT * FROM calls ${filter} ORDER BY "startedAt" DESC,id DESC OFFSET ${paging(q).skip} LIMIT ${q.pageSize}`),
        tx.$queryRaw<{ total: number }[]>(Prisma.sql`WITH calls AS (${source}) SELECT COUNT(*)::int AS total FROM calls ${filter}`),
      ]);
      const calls = rows.map(row => {
        const plugin = row.pluginId ? catalog.find(p => p.pluginId === row.pluginId) : byTool.get(row.toolName);
        return { ...row, pluginId: row.pluginId ?? plugin?.pluginId ?? null, pluginName: row.pluginName ?? plugin?.title ?? row.toolName,
          pluginKind: row.pluginKind ?? plugin?.kind ?? null, source: row.source ?? 'unknown',
          startedAt: row.startedAt.toISOString(), input: sanitizeObservation(row.input), output: sanitizeObservation(row.output), error: sanitizeObservation(row.error) };
      });
      return { plugins, calls: page(calls, count[0]?.total ?? 0, q), asOf: new Date().toISOString() };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async api(userId: string, q: OperationsIntegrationQuery): Promise<OperationsApiActivity> {
    return this.prisma.$transaction(async tx => {
      const scope = { ownerId: userId, kind: 'api' };
      const where = { ...scope, ...(q.path ? { data: { path: ['path'], equals: q.path } } : {}) };
      const [endpoints, groups, rows, total] = await Promise.all([
        tx.$queryRaw<OperationsApiActivity['endpoints']>(Prisma.sql`
          SELECT COALESCE(data->>'method','未知') AS method,data->>'path' AS path,COUNT(*)::int AS total,
            COUNT(*) FILTER(WHERE status='completed')::int AS completed,COUNT(*) FILTER(WHERE status='failed')::int AS failed,
            COUNT(*) FILTER(WHERE status='cancelled')::int AS cancelled,AVG("durationMs")::float8 AS "averageDurationMs",
            to_char(MAX("startedAt") AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "lastCalledAt"
          FROM "OperationTelemetry" WHERE "ownerId"=${userId} AND kind='api' GROUP BY 1,2 ORDER BY total DESC,1,2`),
        tx.operationTelemetry.groupBy({ by: ['apiKeyId','status'], where: scope, _count: { _all: true } }),
        tx.operationTelemetry.findMany({ where, orderBy: [{ startedAt: 'desc' },{ id: 'desc' }], ...paging(q) }),
        tx.operationTelemetry.count({ where }),
      ]);
      const keys = await tx.apiKey.findMany({ where: { id: { in: groups.flatMap(g => g.apiKeyId ? [g.apiKeyId] : []) }, agent: { ownerId: userId } }, select: { id: true, name: true } });
      const byKey = [...new Set(groups.map(g => g.apiKeyId))].map(id => {
        const items = groups.filter(g => g.apiKeyId === id);
        const count = (status?: string) => items.filter(g => !status || g.status === status).reduce((sum,g) => sum+g._count._all,0);
        return { id, name: keys.find(key => key.id === id)?.name ?? '历史密钥', total: count(), failed: count('failed'), cancelled: count('cancelled') };
      });
      return { endpoints, byKey, requests: page(rows.map(row => this.apiRow(row, keys)), total, q), asOf: new Date().toISOString() };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async pluginCall(userId: string, id: string): Promise<OperationsPluginCall> {
    return this.prisma.$transaction(async tx => {
      const rows = await tx.$queryRaw<CallRow[]>(Prisma.sql`WITH calls AS (${callsSql(userId)}) SELECT * FROM calls WHERE id=${id} LIMIT 1`);
      const row = rows[0];
      if (!row) throw new NotFoundException('调用记录不存在或不可访问');
      const plugin = await tx.plugin.findFirst({ where: row.pluginId ? { pluginId: row.pluginId } : { tools: { array_contains: [{ name: row.toolName }] } }, select: { pluginId: true, title: true, kind: true } });
      return { ...row, pluginId: row.pluginId ?? plugin?.pluginId ?? null, pluginName: row.pluginName ?? plugin?.title ?? row.toolName,
        pluginKind: row.pluginKind ?? plugin?.kind ?? null, source: row.source ?? 'unknown', startedAt: row.startedAt.toISOString(),
        input: sanitizeObservation(row.input), output: sanitizeObservation(row.output), error: sanitizeObservation(row.error) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private apiRow(row: { id: string; data: unknown; apiKeyId: string | null; agentId: string | null; runId: string | null; startedAt: Date; durationMs: number; status: string }, keys: { id: string; name: string }[]): OperationsApiRequest {
    const data = object(row.data);
    return { id: row.id, apiKeyId: row.apiKeyId, keyName: keys.find(key => key.id === row.apiKeyId)?.name ?? null,
      agentId: row.agentId, runId: row.runId, startedAt: row.startedAt.toISOString(), durationMs: row.durationMs, status: row.status,
      method: text(data.method) ?? '未知', path: text(data.path) ?? '历史未记录', httpStatus: typeof data.httpStatus === 'number' ? data.httpStatus : null,
      runtimeStatus: text(data.runtimeStatus), businessStatus: text(data.businessStatus) };
  }

  async apiDetail(userId: string, id: string): Promise<OperationsApiRequestDetail> {
    const row = await this.prisma.operationTelemetry.findFirst({ where: { id, ownerId: userId, kind: 'api' } });
    if (!row) throw new NotFoundException('API 请求记录不存在或不可访问');
    const key = row.apiKeyId ? await this.prisma.apiKey.findFirst({ where: { id: row.apiKeyId, agent: { ownerId: userId } }, select: { id: true, name: true } }) : null;
    let runtime: OperationsApiRequestDetail['runtime'] = null;
    if (row.runId) {
      try {
        const detail = await this.records.detail(userId, row.runId);
        runtime = { ...detail, events: detail.events.flatMap(event => {
          const item = object(event);
          return typeof item.type === 'string' && typeof item.observedAt === 'string'
            ? [{ type: item.type, observedAt: item.observedAt, data: sanitizeObservation(item.data) }] : [];
        }) };
      }
      catch (error) { if (!(error instanceof NotFoundException)) throw error; }
    }
    const answer = runtime ? await this.prisma.message.findFirst({ where: { id: runtime.assistantMessageId, conversationId: runtime.conversationId, conversation: { userId } }, select: { content: true, seq: true } }) : null;
    const question = runtime && answer ? await this.prisma.message.findFirst({ where: { conversationId: runtime.conversationId, conversation: { userId }, role: 'user', seq: answer.seq-1 }, select: { content: true } }) : null;
    return { request: this.apiRow(row, key ? [key] : []), runtime, question: question?.content ?? null, answer: answer?.content ?? null };
  }
}
