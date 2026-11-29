import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min,
} from 'class-validator';

/** 工作流知识库检索节点的请求；身份来自 NestJS 工作流运行上下文，经 Agent 转发。 */
export class WorkflowKnowledgeRetrievalDto {
  @IsString() @IsNotEmpty() actorId!: string;
  @IsString() @IsNotEmpty() workspaceId!: string;
  @IsString() @IsNotEmpty() workflowId!: string;
  @IsString() @IsNotEmpty() runId!: string;
  @IsOptional() @IsString() nodeId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsString({ each: true }) @IsNotEmpty({ each: true }) knowledgeBaseIds!: string[];
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(8000) query!: string;
  @IsInt() @Min(1) @Max(5) topK!: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1) minScore?: number;
}
