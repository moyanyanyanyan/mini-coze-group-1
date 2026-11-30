import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listAgents, listKnowledgeBases } from '../agent-builder/agent.api';
import { listWorkflows } from '../workflow-editor/services/workflow';
import { loadWorkspaceRecent } from './workspace.api';

vi.mock('../agent-builder/agent.api', () => ({ listAgents: vi.fn(), listKnowledgeBases: vi.fn() }));
vi.mock('../workflow-editor/services/workflow', () => ({ listWorkflows: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

describe('工作台最近更新', () => {
  it('合并三类资源，按更新时间取前五项并生成正确路由', async () => {
    const item = (id: string, day: number) => ({ id, name: id, updatedAt: `2026-11-${day}T08:00:00Z` });
    vi.mocked(listAgents).mockResolvedValue({ items: [item('a/1', 29), item('a2', 24)] } as Awaited<ReturnType<typeof listAgents>>);
    vi.mocked(listWorkflows).mockResolvedValue({ items: [item('w/1', 28), item('w2', 25)] } as Awaited<ReturnType<typeof listWorkflows>>);
    vi.mocked(listKnowledgeBases).mockResolvedValue([item('k/1', 27), item('k2', 26)] as Awaited<ReturnType<typeof listKnowledgeBases>>);
    const recent = await loadWorkspaceRecent();
    expect(recent.map(item => item.name)).toEqual(['a/1', 'w/1', 'k/1', 'k2', 'w2']);
    expect(recent[0].editRoute).toBe('/workspace/agents/create?id=a%2F1');
    expect(recent[0].chatRoute).toBe('/workspace/chat?agentId=a%2F1');
    expect(recent[1]).toMatchObject({ kind: '工作流', editRoute: '/workspace/workflows/w%2F1' });
    expect(recent[2]).toMatchObject({ kind: '知识库', editRoute: '/workspace/knowledge/k%2F1' });
    expect(recent.slice(1).every(item => !item.chatRoute)).toBe(true);
    expect(listAgents).toHaveBeenCalledWith(new URLSearchParams({ page: '1', pageSize: '5' }));
    expect(listWorkflows).toHaveBeenCalledWith({ page: 1, size: 5 });
  });

  it('空列表返回空数组，请求失败向调用方报告错误', async () => {
    vi.mocked(listAgents).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 });
    vi.mocked(listWorkflows).mockResolvedValue({ items: [], total: 0, page: 1, size: 5 });
    vi.mocked(listKnowledgeBases).mockResolvedValue([]);
    expect(await loadWorkspaceRecent()).toEqual([]);
    vi.mocked(listWorkflows).mockRejectedValue(new Error('工作流加载失败'));
    await expect(loadWorkspaceRecent()).rejects.toThrow('工作流加载失败');
  });
});
