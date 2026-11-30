import { useEffect, useState } from 'react';
import { AppLink } from '../../shared/routing/AppLink';
import { agentBuilderManifest } from '../agent-builder/agent-builder.manifest';
import { knowledgeManifest } from '../knowledge/knowledge.manifest';
import { workflowManifest } from '../workflow-editor/workflow-editor.manifest';
import { WorkspaceView, type RecentResourceView } from '@minicoze/ui/workspace';
import { loadWorkspaceRecent } from './workspace.api';

const agents = agentBuilderManifest.route;
const knowledge = knowledgeManifest.route;

export function WorkspacePage() {
  const [recent, setRecent] = useState<RecentResourceView[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setError('');
    setRecent(null);
    loadWorkspaceRecent().then(items => {
      if (!active) return;
      setRecent(items);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : '资源加载失败');
    });
    return () => { active = false; };
  }, [attempt]);

  return (
    <WorkspaceView
      recent={recent}
      error={error}
      onRetry={() => setAttempt(value => value + 1)}
      createRoutes={{
        agent: agents + '?action=new',
        workflow: workflowManifest.route + '?action=new',
        knowledge: knowledge + '?action=new',
      }}
      LinkComponent={AppLink}
    />
  );
}
