import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  WorkflowAgentClient,
  WorkflowAgentError,
  ExecutionResult,
} from '../../integrations/workflow-agent.client';
import {
  CreateWorkflowDto,
  ListWorkflowsDto,
  UpdateWorkflowDto,
} from './workflows.dto';
import { WorkflowsRepository } from './workflows.repository';
import { UsersService } from '../users/users.service';

/**
 * 将已通过请求校验的 JSON 值转换为 Prisma 写入类型。
 * @param value 可 JSON 序列化的数据。
 * @returns Prisma JSON 写入值，不做运行时转换。
 */
const json = (value: unknown) => value as Prisma.InputJsonValue;
/**
 * 统计草稿节点数，计入循环节点 data.body.nodes，与 Agent 的 50 节点上限口径一致。
 * @param definition 草稿定义，可能为 null 或结构不完整。
 * @returns 节点总数；结构不合法时为 0。
 */
const countNodes = (definition: unknown): number => {
  const nodes = (definition as { nodes?: unknown })?.nodes;
  if (!Array.isArray(nodes)) {
    return 0;
  }
  return nodes.reduce<number>((total, node) => {
    const body = (node as { data?: { body?: unknown } })?.data?.body;
    return total + 1 + (node?.type === 'loop' ? countNodes(body) : 0);
  }, 0);
};
/**
 * 将空值映射为数据库 NULL，其他值按 JSON 写入。
 * @param value 执行输出或错误，可为 null/undefined。
 * @returns Prisma 数据库空值标记或 JSON 写入值。
 */
const nullableJson = (value: unknown) =>
  value == null ? Prisma.DbNull : json(value);

@Injectable()
export class WorkflowsService {
  /**
   * 注入工作流存储、Python 服务客户端。
   * @param repository 工作流及运行记录的数据库访问接口。
   * @param agent Python 校验和执行接口的 HTTP 客户端。
   */
  constructor(
    private readonly repository: WorkflowsRepository,
    private readonly agent: WorkflowAgentClient,
    private readonly users: UsersService,
  ) {}

  /**
   * 读取属于当前登录用户和个人 workspace 的未归档工作流。
   * @param id 工作流 ID。
   * @returns 可访问的数据库工作流记录。
   * @throws NotFoundException 记录不存在、已归档或归属不匹配（404）。
   */
  private async owned(id: string, userId: string) {
    const workflow = await this.repository.find(id);
    if (
      !workflow ||
      workflow.creatorId !== userId ||
      workflow.workspaceId !== userId ||
      workflow.status === 'ARCHIVED'
    ) {
      throw new NotFoundException('WORKFLOW_NOT_FOUND');
    }
    return workflow;
  }

  /**
   * 创建空白草稿，由服务端设置创建者及 workspace。
   * @param dto 名称、可选描述及当前用户的个人 workspace ID。
   * @returns 新建记录和暂未实现的版本指针 currentVersionId=null。
   * @throws BadRequestException 请求 workspace 与当前用户不符（400）。
   */
  async create(dto: CreateWorkflowDto, userId: string) {
    if (dto.workspaceId && dto.workspaceId !== userId) {
      throw new BadRequestException(
        'Workspace must belong to the current user',
      );
    }
    return {
      ...(await this.repository.create({
        name: dto.name,
        description: dto.description,
        workspaceId: userId,
        creatorId: userId,
      })),
      currentVersionId: null,
    };
  }

  /**
   * 按名称和状态分页查询当前身份的工作流，计算草稿节点数量。
   * @param dto 页码、每页数量、可选关键词和状态；默认排除归档项。
   * @returns items、total、page、size；列表项不包含完整草稿。
   */
  async list(dto: ListWorkflowsDto, userId: string) {
    const result = await this.repository.list(
      {
        creatorId: userId,
        workspaceId: userId,
        status: dto.status ?? { not: 'ARCHIVED' },
        ...(dto.keyword
          ? { name: { contains: dto.keyword, mode: 'insensitive' } }
          : {}),
      },
      dto.page,
      dto.size,
    );
    return {
      ...result,
      items: result.items.map(({ draftDefinition, ...item }) => ({
        ...item,
        currentVersionId: null,
        nodeCount: countNodes(draftDefinition),
      })),
    };
  }

  /**
   * 获取画布加载需要的工作流详情。
   * @param id 工作流 ID。
   * @returns 包含 draftDefinition 和空版本指针的工作流记录。
   * @throws NotFoundException 工作流不可访问（404）。
   */
  async detail(id: string, userId: string) {
    return { ...(await this.owned(id, userId)), currentVersionId: null };
  }

  /**
   * 校验归属后更新工作流元信息。
   * @param id 工作流 ID。
   * @param dto 可选名称和描述，不修改草稿或执行状态。
   * @returns 更新后的工作流 ID 和 updatedAt。
   */
  async update(id: string, dto: UpdateWorkflowDto, userId: string) {
    await this.owned(id, userId);
    const row = await this.repository.update(id, dto);
    return { id: row.id, updatedAt: row.updatedAt };
  }

  /**
   * 校验归属后将工作流标记为 ARCHIVED，保留草稿和运行记录。
   * @param id 工作流 ID。
   * @returns Promise<void>，归档成功后不返回数据。
   */
  async archive(id: string, userId: string) {
    await this.owned(id, userId);
    await this.repository.update(id, { status: 'ARCHIVED' });
  }

  /**
   * 检查基础 JSON 结构后原样持久化草稿，不执行完整图校验。
   * @param id 工作流 ID。
   * @param definition 包含 version、nodes、edges 和编辑器 UI 元数据的定义。
   * @returns 工作流 ID 和更新时间。
   * @throws BadRequestException 定义的基础字段或类型错误（400）。
   */
  async save(id: string, definition: Record<string, unknown>, userId: string) {
    await this.owned(id, userId);
    const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
    if (
      typeof definition.version !== 'string' ||
      !Array.isArray(definition.nodes) ||
      !Array.isArray(definition.edges) ||
      definition.nodes.some(
        (n) =>
          !n ||
          typeof n !== 'object' ||
          typeof n.id !== 'string' ||
          typeof n.type !== 'string' ||
          !n.position ||
          !number(n.position.x) ||
          !number(n.position.y) ||
          !n.data ||
          typeof n.data !== 'object' ||
          Array.isArray(n.data),
      ) ||
      definition.edges.some(
        (e) =>
          !e ||
          typeof e !== 'object' ||
          typeof e.id !== 'string' ||
          typeof e.source !== 'string' ||
          typeof e.target !== 'string',
      )
    ) {
      throw new BadRequestException('Invalid Definition JSON structure');
    }
    const row = await this.repository.update(id, {
      draftDefinition: json(definition),
    });
    return { id: row.id, updatedAt: row.updatedAt };
  }

  /**
   * 委托 Python 校验定义，避免在 NestJS 重复实现图与变量规则。
   * @param id 工作流 ID，用于校验归属并读取草稿。
   * @param definition 可选临时定义；省略时使用已保存草稿。
   * @returns valid 和结构化 errors，不修改草稿。
   * @throws ServiceUnavailableException Python 不可达或响应异常（503）。
   */
  async validate(
    id: string,
    definition: Record<string, unknown> | undefined,
    userId: string,
  ) {
    const row = await this.owned(id, userId);
    try {
      return await this.agent.validate(definition ?? row.draftDefinition);
    } catch {
      throw new ServiceUnavailableException('WORKFLOW_SERVICE_UNAVAILABLE');
    }
  }

  /**
   * 校验草稿快照及输入，创建运行记录，同步执行并保存最终状态。
   * @param id 待执行的工作流 ID。
   * @param input Start 节点声明的输入字段映射。
   * @returns runId、SUCCEEDED/FAILED、output、nodeResults 和 error。
   * @throws BadRequestException 执行前输入校验失败（400）。
   * @throws UnprocessableEntityException 执行前定义校验失败（422）。
   * @throws ServiceUnavailableException 预校验阶段 Python 服务不可用（503）。
   * @remarks 创建记录后的执行故障转为 FAILED；数据库写入失败仍会向上传播。
   */
  async run(id: string, input: Record<string, unknown>, userId: string) {
    const row = await this.owned(id, userId);
    // 每轮只读一次，作为本轮所有 LLM 节点共用的快照。
    const user = await this.users.findById(userId);
    const globalPrompt = user?.globalPrompt?.trim() || undefined;
    let validation;
    try {
      validation = await this.agent.validate(row.draftDefinition, input);
    } catch {
      throw new ServiceUnavailableException('WORKFLOW_SERVICE_UNAVAILABLE');
    }
    if (!validation.valid) {
      const Exception = validation.errors.every(
        (e) => e.code === 'INVALID_INPUT',
      )
        ? BadRequestException
        : UnprocessableEntityException;
      throw new Exception({
        message: validation.errors.every((e) => e.code === 'INVALID_INPUT')
          ? 'INVALID_INPUT'
          : 'WORKFLOW_INVALID',
        details: validation.errors,
      });
    }
    const run = await this.repository.startRun({
      workflow: { connect: { id } },
      userId,
      definition: json(row.draftDefinition),
      input: json(input),
      status: 'RUNNING',
    });
    let result: ExecutionResult;
    try {
      result = await this.agent.run(row.draftDefinition, input, {
        actorId: userId,
        workspaceId: row.workspaceId,
        workflowId: id,
        runId: run.id,
        ...(globalPrompt ? { globalPrompt } : {}),
      });
    } catch (error) {
      result = {
        status: 'FAILED',
        output: null,
        nodeResults: [],
        error: {
          code: 'WORKFLOW_SERVICE_UNAVAILABLE',
          message: '工作流执行服务不可用或响应异常',
        },
      };
      if (
        error instanceof WorkflowAgentError &&
        [400, 422].includes(error.status)
      ) {
        result.error = {
          code: 'WORKFLOW_INVALID',
          message: '执行服务拒绝请求',
        };
      }
    }
    await this.repository.finishRun(run.id, {
      status: result.status,
      output: nullableJson(result.output),
      nodeResults: json(result.nodeResults),
      error: nullableJson(result.error),
      endedAt: new Date(),
    });
    return { runId: run.id, ...result };
  }

  /**
   * 分页查询工作流的运行历史，按开始时间倒序。
   * @param id 工作流 ID，用于校验归属。
   * @param page 页码，从 1 开始。
   * @param size 每页数量，1–50。
   * @returns items、total、page、size；列表项不含 Definition 快照，RUNNING 记录 endedAt 为 null。
   * @throws NotFoundException 工作流不可访问（404）。
   */
  async runs(id: string, page: number, size: number, userId: string) {
    await this.owned(id, userId);
    const result = await this.repository.listRuns(id, page, size);
    return {
      ...result,
      items: result.items.map(({ id: runId, nodeResults, ...run }) => ({
        runId,
        ...run,
        nodeResults: nodeResults ?? [],
      })),
    };
  }
}
