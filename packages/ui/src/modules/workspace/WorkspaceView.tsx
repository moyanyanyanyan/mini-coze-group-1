import { Icon } from '../../components/Icon';
import type { IconName } from '../../components/types';
import type { LinkComponentType } from '../../layouts/types';
import './workspace.css';

export interface RecentResourceView {
  key: string;
  name: string;
  updatedAt: string;
  kind: '智能体' | '工作流' | '知识库';
  editRoute: string;
  chatRoute?: string;
}

export interface WorkspaceViewProps {
  recent: RecentResourceView[] | null;
  error: string;
  onRetry: () => void;
  createRoutes: { agent: string; workflow: string; knowledge: string };
  LinkComponent: LinkComponentType;
}

const resourceIcons: Record<RecentResourceView['kind'], IconName> = { 智能体: 'bot', 工作流: 'workflow', 知识库: 'book' };

export function WorkspaceView({ recent, error, onRetry, createRoutes, LinkComponent }: WorkspaceViewProps) {
  const actions = [
    { id: 'agent' as const, icon: 'bot' as const, title: '创建智能体', description: '设定角色，连接知识与工具，打造专属 AI 助手。', hint: '从一个角色开始' },
    { id: 'workflow' as const, icon: 'workflow' as const, title: '创建工作流', description: '串联模型、条件与工具，让多步任务自动完成。', hint: '把步骤连成流程' },
    { id: 'knowledge' as const, icon: 'book' as const, title: '创建知识库', description: '整理你的文档，为智能体提供可靠的参考资料。', hint: '让文档成为知识' },
  ];
  const scenarios = [
    { title: '让文档回答问题', icon: 'book' as const, description: '把产品手册、学习资料整理成知识库，再绑定智能体，按文档内容回答问题。', route: createRoutes.knowledge, label: '从知识库开始' },
    { title: '打造你的写作搭档', icon: 'edit' as const, description: '在智能体中设定写作角色、语气和输出要求，辅助构思、润色与内容整理。', route: createRoutes.agent, label: '从智能体开始' },
    { title: '把重复步骤交给流程', icon: 'workflow' as const, description: '在画布中配置输入、模型处理与输出，将常用的文本处理步骤串起来。', route: createRoutes.workflow, label: '从工作流开始' },
  ];
  return (
    <section className="feature-page workspace-home" aria-label="工作台">
      <header className="home-welcome">
        <div className="page-heading"><h1 className="page-heading-title">工作台</h1></div>
        <p className="home-welcome-title">从一个想法开始，<br className="home-mobile-break" />搭建你的 AI 助手</p>
        <p className="home-welcome-description">连接知识、编排流程，让想法变成可以使用的智能应用。</p>
        <div className="home-welcome-art" aria-hidden="true"><Icon name="bot" /><span><Icon name="book" /></span><span><Icon name="workflow" /></span></div>
      </header>
      <nav className="home-actions" aria-label="快捷创建">
        {actions.map(action => <LinkComponent key={action.id} className={`home-create-card is-${action.id}`} to={createRoutes[action.id]}>
          <span className="home-resource-icon"><Icon name={action.icon} /></span>
          <h2>{action.title}</h2><p>{action.description}</p>
          <span className="home-card-footer">{action.hint}<Icon name="arrow-right" /></span>
        </LinkComponent>)}
      </nav>
      <div className="home-main-grid">
        <section className="home-panel home-recent" aria-labelledby="home-recent-title">
          <header className="home-section-heading"><div><h2 id="home-recent-title">最近更新</h2><p>接着上次的想法，继续向前一步。</p></div><span className="home-section-note">最多展示 5 项</span></header>
          {error ? <div className="home-feedback" role="alert"><Icon name="repeat" /><p>{error}</p><button type="button" onClick={onRetry}>重新加载</button></div>
            : recent === null ? <div className="home-feedback" role="status"><span className="home-loading-dot" /><p>正在加载最近更新…</p></div>
            : recent.length === 0 ? <div className="home-feedback"><span className="home-empty-icon"><Icon name="bot" /></span><h3>你的第一个作品，从这里开始</h3><p>创建一个智能体，或先把手边的文档整理成知识库。<br />最近编辑的内容会显示在这里。</p><LinkComponent className="home-inline-link" to={createRoutes.agent}>创建第一个智能体 <Icon name="arrow-right" /></LinkComponent></div>
            : <ul className="home-recent-list">{recent.map(item => <li key={item.key}>
              <span className="home-resource-icon"><Icon name={resourceIcons[item.kind]} /></span>
              <div className="home-resource-info"><LinkComponent className="home-name" to={item.editRoute}>{item.name}</LinkComponent><small><span>{item.kind}</span><span aria-hidden="true">·</span><time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time></small></div>
              <div className="home-links"><LinkComponent to={item.editRoute} aria-label={`继续编辑${item.name}`}>继续编辑</LinkComponent>{item.chatRoute && <LinkComponent className="home-chat-link" to={item.chatRoute} aria-label={`与${item.name}对话`}>去对话 <Icon name="arrow-right" /></LinkComponent>}</div>
            </li>)}</ul>}
        </section>
        <aside className="home-panel home-guide" aria-labelledby="home-guide-title">
          <span className="home-eyebrow">动手试一试</span><h2 id="home-guide-title">搭建文档问答助手</h2><p className="home-guide-description">用自己的资料，回答更具体的问题。</p>
          <ol className="home-guide-steps">
            <li><h3>准备知识</h3><p>创建知识库并上传文档，等待文档变为「可检索」。</p></li>
            <li><h3>连接智能体</h3><p>创建智能体、选择可用模型，绑定并启用知识库。</p></li>
            <li><h3>开始验证</h3><p>点击智能体的「去对话」，问一个文档中有答案的问题。</p></li>
          </ol>
          <LinkComponent className="home-guide-link" to={createRoutes.knowledge}>开始创建知识库 <Icon name="arrow-right" /></LinkComponent>
        </aside>
      </div>
      <section className="home-scenarios" aria-labelledby="home-scenarios-title">
        <header className="home-section-heading"><div><h2 id="home-scenarios-title">还可以从这些想法开始</h2><p>选一个场景，进入创建页后按需配置。</p></div></header>
        <div className="home-scenario-grid">{scenarios.map(scenario => <article className="home-scenario-card" key={scenario.title}>
          <Icon name={scenario.icon} /><h3>{scenario.title}</h3><p>{scenario.description}</p><LinkComponent className="home-inline-link" to={scenario.route}>{scenario.label} <Icon name="arrow-right" /></LinkComponent>
        </article>)}</div>
      </section>
    </section>
  );
}
