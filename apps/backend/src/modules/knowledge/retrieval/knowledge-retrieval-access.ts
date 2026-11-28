import { ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';

@Injectable()
export class KnowledgeRetrievalAccess {
  private readonly logger = new Logger(KnowledgeRetrievalAccess.name);

  constructor(private readonly prisma: PrismaService) {}

  async allowedIds(actorId: string, agentId: string, knowledgeBaseIds: string[]): Promise<string[]> {
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { id: true } });
    if (!actor) {throw new UnauthorizedException('用户身份无效');}

    const agent = await this.prisma.agent.findUnique({
      where: { id: agentId },
      select: { ownerId: true, status: true, knowledgeBaseBindings: { select: { knowledgeBaseId: true, enabled: true } } },
    });
    if (!agent || agent.ownerId !== actorId || agent.status === 'ARCHIVED') {
      throw new ForbiddenException('Agent 不存在或不可访问');
    }

    const bindings = new Map(agent.knowledgeBaseBindings.map((binding) => [binding.knowledgeBaseId, binding]));
    if (knowledgeBaseIds.some((id) => !bindings.has(id))) {
      throw new ForbiddenException('请求包含未绑定的知识库');
    }

    const bases = await this.prisma.knowledgeBase.findMany({
      where: { id: { in: knowledgeBaseIds } },
      select: { id: true, status: true, workspaceId: true },
    });
    const available = new Set(bases.filter((base) => base.status === 'ACTIVE' && base.workspaceId === actorId).map((base) => base.id));
    const allowed = knowledgeBaseIds.filter((id) => bindings.get(id)?.enabled && available.has(id));
    for (const id of knowledgeBaseIds) {
      if (!allowed.includes(id)) {this.logger.warn(`Skipping disabled or unavailable knowledge base ${id} for agent ${agentId}`);}
    }
    return allowed;
  }

  /**
   * 工作流检索：不依赖 Agent 绑定，按运行者与工作流所属 workspace 校验。
   * 个人 workspace 的 ID 等于用户 ID；不存在、跨 workspace 或已停用的库直接拒绝，不伪装成无命中。
   */
  async workflowAllowedIds(actorId: string, workspaceId: string, knowledgeBaseIds: string[]): Promise<string[]> {
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { id: true } });
    if (!actor) {throw new UnauthorizedException('用户身份无效');}
    if (workspaceId !== actorId) {throw new ForbiddenException('工作流不属于当前用户的 workspace');}

    const bases = await this.prisma.knowledgeBase.findMany({
      where: { id: { in: knowledgeBaseIds } },
      select: { id: true, status: true, workspaceId: true },
    });
    const byId = new Map(bases.map((base) => [base.id, base]));
    for (const id of knowledgeBaseIds) {
      const base = byId.get(id);
      if (!base || base.workspaceId !== workspaceId) {throw new ForbiddenException('知识库不存在或不可访问');}
      if (base.status !== 'ACTIVE') {throw new ForbiddenException('知识库已停用');}
    }
    return knowledgeBaseIds;
  }
}
