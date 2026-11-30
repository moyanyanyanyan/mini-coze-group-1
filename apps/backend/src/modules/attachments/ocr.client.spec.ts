import { OcrWorkerError } from '../../integrations/ocr-worker.client';
import { AttachmentError } from './attachment.types';
import { OcrClient } from './ocr.client';
import { parseImage } from './parsers/image.parser';

describe('附件共用 OCR Worker', () => {
  it.each([
    ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/jpg', 'jpg'], ['image/webp', 'webp'],
  ])('将 %s 原始数据交给共用 Worker', async (mimeType, extension) => {
    const worker = { recognizeImage: jest.fn().mockResolvedValue({ pages: [{ text: '米提亚' }] }) };
    const bytes = Buffer.from('original-image');
    await expect(new OcrClient(worker as never).recognize(bytes, mimeType)).resolves.toBe('米提亚');
    expect(worker.recognizeImage).toHaveBeenCalledWith(bytes, `image.${extension}`, mimeType === 'image/jpg' ? 'image/jpeg' : mimeType);
  });

  it('保留 Worker 故障类型，不泄漏凭证', async () => {
    const worker = { recognizeImage: jest.fn().mockRejectedValue(new OcrWorkerError('CONFIGURATION', 'OCR Worker 内部凭证未配置')) };
    await expect(new OcrClient(worker as never).recognize(Buffer.from('image'), 'image/webp'))
      .rejects.toMatchObject({ code: 'OCR_CONFIGURATION', message: 'OCR Worker 内部凭证未配置' });
  });
});

describe('图片识别失败与视觉描述降级', () => {
  const input = { fileName: '角色.webp', sourceType: 'WEBP' as const, mimeType: 'image/webp', bytes: Buffer.from('image') };

  it('OCR 故障且无视觉结果时报告服务错误，不报告空文件', async () => {
    const ocr = { recognize: jest.fn().mockRejectedValue(new AttachmentError('OCR_CONFIGURATION', 'OCR Worker 内部凭证未配置')) };
    const vision = { describe: jest.fn().mockRejectedValue(new AttachmentError('VISION_UNAVAILABLE', '视觉未启用')) };
    await expect(parseImage(input, ocr as never, vision as never)).rejects.toMatchObject({ code: 'OCR_CONFIGURATION' });
  });

  it('视觉描述成功时仍允许 OCR 降级，保留已有图片理解能力', async () => {
    const ocr = { recognize: jest.fn().mockRejectedValue(new AttachmentError('OCR_UNAVAILABLE', 'OCR 服务不可用')) };
    const vision = { describe: jest.fn().mockResolvedValue('紫色服装的米提亚立绘') };
    await expect(parseImage(input, ocr as never, vision as never)).resolves.toContain('紫色服装的米提亚立绘');
  });
});
