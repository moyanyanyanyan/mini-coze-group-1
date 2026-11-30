import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LinkProps } from '../../layouts/types';
import { WorkspaceView, type WorkspaceViewProps } from './WorkspaceView';

const Link = ({ to, ...props }: LinkProps) => <a href={to} {...props} />;
const props: WorkspaceViewProps = {
  recent: null, error: '', onRetry: () => {}, LinkComponent: Link,
  createRoutes: { agent: '/agents?action=new', workflow: '/workflows?action=new', knowledge: '/knowledge?action=new' },
};

describe('工作台首页', () => {
  it('加载、失败和空列表时都提供创建入口、指引和场景', () => {
    for (const state of [{ recent: null }, { recent: null, error: '加载失败' }, { recent: [] }]) {
      const html = renderToStaticMarkup(<WorkspaceView {...props} {...state} />);
      expect(html).toContain('搭建文档问答助手');
      expect(html).toContain('打造你的写作搭档');
      for (const route of Object.values(props.createRoutes)) expect(html).toContain(`href="${route}"`);
    }
    expect(renderToStaticMarkup(<WorkspaceView {...props} />)).toContain('role="status"');
    const error = renderToStaticMarkup(<WorkspaceView {...props} error="加载失败" />);
    expect(error).toContain('role="alert"');
    expect(error).toContain('重新加载');
    expect(error).not.toContain('你的第一个作品');
    expect(renderToStaticMarkup(<WorkspaceView {...props} recent={[]} />)).toContain('你的第一个作品');
  });

  it('展示三类资源，只有智能体提供对话入口，并转义资源名称', () => {
    const recent: WorkspaceViewProps['recent'] = [
      { key: 'a', name: '<script>长名称</script>', kind: '智能体', editRoute: '/agents?id=a', chatRoute: '/chat?agentId=a', updatedAt: '2026-11-29T08:00:00Z' },
      { key: 'w', name: '工作流作品', kind: '工作流', editRoute: '/workflows/w', updatedAt: '2026-11-28T08:00:00Z' },
      { key: 'k', name: '知识库作品', kind: '知识库', editRoute: '/knowledge/k', updatedAt: '2026-11-27T08:00:00Z' },
    ];
    const html = renderToStaticMarkup(<WorkspaceView {...props} recent={recent} />);
    for (const item of recent) expect(html).toContain(`href="${item.editRoute}"`);
    expect(html.match(/href="\/chat\?agentId=a"/g)).toHaveLength(1);
    expect(html).toContain('&lt;script&gt;长名称&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('搭建文档问答助手');
  });
});
