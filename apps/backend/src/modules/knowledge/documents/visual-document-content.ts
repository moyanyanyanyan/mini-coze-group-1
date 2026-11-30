import { PDFParse } from 'pdf-parse';
import type { NormalizedOfficeDocument } from './office-ast-converter';
import { DocumentContentError } from './document-content';
import { imageMaxBytes } from '../../../config/upload-limits';

export interface VisualLocation { pageNumber?: number; slideNumber?: number; path?: string; }
export interface VisualAsset {
  bytes: Uint8Array;
  mimeType: string;
  location: VisualLocation;
  context: string;
}

export const MAX_VISUAL_ASSETS = 50;
const MAX_VISUAL_BYTES = 50 * 1024 * 1024;

export function assertVisualAssets(assets: VisualAsset[]): VisualAsset[] {
  if (assets.length > MAX_VISUAL_ASSETS || assets.reduce((total, asset) => total + asset.bytes.byteLength, 0) > MAX_VISUAL_BYTES ||
      assets.some(asset => !asset.bytes.byteLength || asset.bytes.byteLength > imageMaxBytes())) {
    throw new DocumentContentError('FILE_TOO_LARGE', '视觉索引最多支持 50 张图片/页面，总计 50 MiB，单张不能超过图片大小限制');
  }
  return assets;
}

export async function pdfVisualAssets(bytes: Uint8Array): Promise<VisualAsset[]> {
  // PDFParse 会转移输入缓冲区，必须使用副本，原文件仍用于下载与 OCR。
  const parser = new PDFParse({ data: Uint8Array.from(bytes) });
  try {
    const info = await parser.getInfo({ parsePageInfo: true });
    if (info.total > MAX_VISUAL_ASSETS) throw new DocumentContentError('FILE_TOO_LARGE', '视觉索引最多支持 50 页 PDF');
    const assets: VisualAsset[] = [];
    for (let pageNumber = 1; pageNumber <= info.total; pageNumber++) {
      const dimensions = info.pages.find(page => page.pageNumber === pageNumber);
      if (!dimensions || !Number.isFinite(dimensions.width) || !Number.isFinite(dimensions.height) || dimensions.width <= 0 || dimensions.height <= 0) {
        throw new DocumentContentError('INVALID_PDF', 'PDF 页面尺寸无效');
      }
      // 同时限制宽高，避免超长页面按固定宽度渲染时分配过大的画布。
      const scale = Math.min(1280 / dimensions.width, 2048 / dimensions.height);
      const result = await parser.getScreenshot({ partial: [pageNumber], scale, imageBuffer: true, imageDataUrl: false });
      const page = result.pages[0];
      if (!page?.data?.length) throw new DocumentContentError('INVALID_PDF', 'PDF 页面无法生成视觉索引');
      assets.push({ bytes: page.data, mimeType: 'image/png', location: { pageNumber }, context: `PDF 第 ${pageNumber} 页（完整页面视觉内容）` });
      assertVisualAssets(assets);
    }
    return assets;
  } finally { await parser.destroy(); }
}

export function officeVisualAssets(document: NormalizedOfficeDocument): VisualAsset[] {
  const assets: VisualAsset[] = [];
  for (const image of document.images) {
    if (image.attachmentIndex === null) continue;
    const attachment = document.attachments[image.attachmentIndex];
    const mimeType = image.mimeType ?? attachment?.mimeType;
    if (!attachment?.data || !mimeType?.startsWith('image/')) continue;
    if (!['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(mimeType)) {
      throw new DocumentContentError('UNSUPPORTED_FILE', `内嵌图片 ${mimeType} 暂不支持视觉索引，请转换为 PNG/JPEG/WEBP`);
    }
    const parentIndex = image.source.path.lastIndexOf('.children.');
    const parentPath = parentIndex < 0 ? image.source.path : image.source.path.slice(0, parentIndex);
    const following = document.segments.findIndex(segment => segment.source.path.localeCompare(image.source.path, 'en', { numeric: true }) >= 0);
    const insertion = following < 0 ? document.segments.length : following;
    const adjacent = document.segments.slice(Math.max(0, insertion - 1), insertion + 1);
    const nearby = document.segments.filter(segment => image.source.slideNumber !== undefined
      ? segment.source.slideNumber === image.source.slideNumber
      : segment.source.path === parentPath || segment.source.path.startsWith(`${parentPath}.`) || adjacent.includes(segment));
    assets.push({
      bytes: Buffer.from(attachment.data, 'base64'), mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
      location: { path: image.source.path, ...(image.source.slideNumber ? { slideNumber: image.source.slideNumber } : {}) },
      context: [image.altText, image.ocrText, ...nearby.map(segment => segment.text)].filter(Boolean).join('\n').slice(0, 1500),
    });
  }
  return assertVisualAssets(assets);
}
