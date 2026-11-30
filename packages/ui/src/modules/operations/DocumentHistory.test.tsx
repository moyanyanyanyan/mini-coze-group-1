import { renderToStaticMarkup } from 'react-dom/server';
import type { AnchorHTMLAttributes } from 'react';
import { describe, expect, it } from 'vitest';
import { DocumentHistory } from './DocumentHistory';
import type { OperationDocument } from './model';
import type { OperationsDocumentAttempt } from './records';

function Link({ to, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) { return <a href={to} {...props} />; }

const time = (offset: number) => new Date(Date.UTC(2026, 10, 29, 8, 0, offset)).toISOString();
const stages = ['VALIDATING', 'EXTRACTING', 'CHUNKING', 'EMBEDDING', 'PERSISTING', 'COMPLETED'];
const attempt: OperationsDocumentAttempt = {
  id: 'latest', ordinal: 2, source: 'RETRY', status: 'READY', stage: 'COMPLETED',
  startedAt: time(0), finishedAt: time(15), capturedAt: time(15), errorCode: null, errorMessage: null,
  events: [0, 10].flatMap(start => stages.map((stage, index) => ({ stage, status: stage === 'COMPLETED' ? 'READY' : 'PROCESSING', at: time(start + index) }))),
};
const document: OperationDocument = {
  id: 'doc', baseId: 'kb', name: '资料', sourceBytes: 0, chunks: [],
  history: { items: [attempt, { ...attempt, id: 'older', ordinal: 1, source: 'INITIAL' }], total: 2, page: 1, pageSize: 5, asOf: time(15) },
};

describe('处理批次布局', () => {
  it('默认展开最新批次，阶段概览不重复铺开恢复前的链路，完整事件仍保留', () => {
    const html = renderToStaticMarkup(<DocumentHistory document={document} baseId="kb" LinkComponent={Link} />);
    expect(html).toContain('第 2 次 · 手动重试');
    expect(html).toContain('name="document-attempts-doc" open=""');
    expect((html.match(/name="document-attempts-doc" open=""/g) ?? [])).toHaveLength(1);
    const latestOverview = html.slice(html.indexOf('om-k-history-stages'), html.indexOf('om-k-event-log'));
    expect((latestOverview.match(/class="om-stage-dot/g) ?? [])).toHaveLength(5);
    expect(html).toContain('完整阶段记录 · 12 条');
    expect((html.match(/<time>/g) ?? [])).toHaveLength(24);
    expect(html).not.toContain('class="om-k-event-log" open');
    expect(html).toContain('tabindex="0" aria-label="完整阶段日志"');
  });

  it('未采集到阶段时保留未知状态，不生成成功步骤', () => {
    const input = { ...document, history: { ...document.history!, items: [{ ...attempt, source: 'OBSERVED', events: [] }] } };
    const html = renderToStaticMarkup(<DocumentHistory document={input} baseId="kb" LinkComponent={Link} />);
    expect(html).toContain('历史阶段未采集');
    expect(html).not.toContain('class="om-stage-dot');
  });
});
