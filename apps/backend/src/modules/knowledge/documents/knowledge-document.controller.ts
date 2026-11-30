import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { CreateTextDocumentDto } from '../dto/create-text-document.dto';
import { resolveKnowledgeWorkspace } from '../knowledge-local-access';
import { KnowledgeWorkspaceGuard } from '../knowledge-workspace.guard';
import { KnowledgeDocumentService } from './knowledge-document.service';
import { isImageType, mimeTypeFor, resolveSourceType } from '../../attachments/parsers/file-type';
import type { AttachmentSourceType } from '../../attachments/attachment.types';

@Controller()
@UseGuards(KnowledgeWorkspaceGuard)
export class KnowledgeDocumentController {
  constructor(private readonly documents: KnowledgeDocumentService) {}

  @Get('knowledge-chunks/:id/image')
  async visual(@Req() request: Request, @Param('id') id: string, @Query('workspaceId') workspaceId: string) {
    const image = await this.documents.visual(id, resolveKnowledgeWorkspace(request, workspaceId));
    return new StreamableFile(image.bytes, { type: image.mimeType, disposition: 'inline', length: image.bytes.length });
  }

  @Get('documents/:id/file')
  async original(@Req() request: Request, @Param('id') id: string, @Query('workspaceId') workspaceId: string, @Query('inline') inline?: string) {
    const file = await this.documents.original(id, resolveKnowledgeWorkspace(request, workspaceId));
    const previewType = file.sourceType === 'IMAGE' ? resolveSourceType(file.filename) : file.sourceType;
    const canPreview = inline === '1' && (previewType === 'PDF' || isImageType(previewType as AttachmentSourceType));
    return new StreamableFile(file.bytes, { type: canPreview ? mimeTypeFor(previewType as AttachmentSourceType) : 'application/octet-stream', disposition: `${canPreview ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/'/g, '%27')}`, length: file.bytes.length });
  }

  @Get('knowledge-bases/:id/documents')
  async list(@Req() request: Request, @Param('id') id: string, @Query('workspaceId') workspaceId: string) {
    return { code: 200, message: 'ok', data: await this.documents.list(id, resolveKnowledgeWorkspace(request, workspaceId)) };
  }

  @Get('documents/:id')
  async get(@Req() request: Request, @Param('id') id: string, @Query('workspaceId') workspaceId: string) {
    return { code: 200, message: 'ok', data: await this.documents.get(id, resolveKnowledgeWorkspace(request, workspaceId)) };
  }

  @Get('documents/:id/content')
  async content(@Req() request: Request, @Param('id') id: string, @Query('workspaceId') workspaceId: string) {
    return { code: 200, message: 'ok', data: await this.documents.content(id, resolveKnowledgeWorkspace(request, workspaceId)) };
  }

  @Get('documents/:id/content-page')
  async contentPage(@Req() request: Request, @Param('id') id: string, @Query('workspaceId') workspaceId: string, @Query('cursor') cursor?: string, @Query('limit') limit?: string) {
    const parsedLimit = limit === undefined ? 4000 : Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 100 || parsedLimit > 5000) throw new BadRequestException('文本分页长度无效');
    return { code: 200, message: 'ok', data: await this.documents.contentPage(id, resolveKnowledgeWorkspace(request, workspaceId), cursor, parsedLimit) };
  }

  @Delete('documents/:id')
  async remove(@Req() request: Request, @Param('id') id: string, @Query('workspaceId') workspaceId: string) {
    return { code: 200, message: 'ok', data: await this.documents.remove(id, resolveKnowledgeWorkspace(request, workspaceId)) };
  }

  @Post('documents/:id/retry')
  @HttpCode(202)
  async retry(@Req() request: Request, @Param('id') id: string, @Body() body: { workspaceId?: string }) {
    if (typeof body.workspaceId !== 'string') {throw new BadRequestException('workspaceId 不能为空');}
    return { code: 202, message: 'accepted', data: await this.documents.retry(id, resolveKnowledgeWorkspace(request, body.workspaceId)) };
  }

  @Post('knowledge-bases/:id/documents/text')
  @HttpCode(202)
  async createText(@Req() request: Request, @Param('id') id: string, @Body() body: CreateTextDocumentDto) {
    return { code: 202, message: 'accepted', data: await this.documents.createText(id, { ...body, workspaceId: resolveKnowledgeWorkspace(request, body.workspaceId) }) };
  }

  @Post('knowledge-bases/:id/documents/files')
  @HttpCode(202)
  @UseInterceptors(FileInterceptor('file'))
  async createFile(@Req() request: Request, @Param('id') id: string, @Body() body: { workspaceId?: string; title?: string }, @UploadedFile() file?: { originalname: string; buffer: Buffer; size: number; mimetype?: string }) {
    if (typeof body.workspaceId !== 'string' || (body.title !== undefined && typeof body.title !== 'string')) {
      throw new BadRequestException('上传字段格式无效');
    }
    return { code: 202, message: 'accepted', data: await this.documents.createFile(id, resolveKnowledgeWorkspace(request, body.workspaceId), body.title, file) };
  }
}
