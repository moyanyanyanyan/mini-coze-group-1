import { Injectable } from '@nestjs/common';
import { OcrWorkerClient, OcrWorkerError } from '../../integrations/ocr-worker.client';
import { AttachmentError } from './attachment.types';

/** 附件与知识库复用同一 OCR Worker，避免依赖两套模型环境和凭证。 */
@Injectable()
export class OcrClient {
  constructor(private readonly worker: OcrWorkerClient) {}

  async recognize(bytes: Uint8Array, mimeType: string): Promise<string> {
    const mime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
    const extension = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/jpeg' ? 'jpg' : null;
    if (!extension) throw new AttachmentError('UNSUPPORTED_FILE', 'OCR 不支持此图片格式');
    try {
      const result = await this.worker.recognizeImage(Buffer.from(bytes), `image.${extension}`, mime);
      return result.pages[0].text;
    } catch (error) {
      if (error instanceof OcrWorkerError) throw new AttachmentError(`OCR_${error.code}`, error.message);
      throw error;
    }
  }
}
