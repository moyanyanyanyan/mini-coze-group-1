import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { parseOffice } from './office.parser';

async function workbookBytes(prefix?: string) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('米提亚资料');
  sheet.addRow(['姓名', '米提亚', '雷元素']);
  sheet.addRow(['基础攻击力', 263, 'Mitya']);
  const bytes = await workbook.xlsx.writeBuffer();
  if (!prefix) return Buffer.from(bytes);
  const zip = await JSZip.loadAsync(bytes);
  for (const entry of Object.values(zip.files)) {
    if (!entry.name.endsWith('.xml')) continue;
    const xml = await entry.async('string');
    if (!xml.includes('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"')) continue;
    zip.file(entry.name, xml
      .replace('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', `xmlns:${prefix}="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`)
      .replace(/(<\/?)([A-Za-z_][\w.-]*)(?=[\s/>])/g, `$1${prefix}:$2`));
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('Excel 解析兼容性', () => {
  it.each([undefined, 'x', 'sheet'])('读取默认或带 %s 前缀的 SpreadsheetML，保留中文、数值与工作表名', async prefix => {
    const text = await parseOffice({ fileName: '资料.xlsx', sourceType: 'XLSX', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: await workbookBytes(prefix) });
    expect(text).toContain('工作表 米提亚资料');
    expect(text).toContain('姓名\t米提亚\t雷元素');
    expect(text).toContain('基础攻击力\t263\tMitya');
  });

  it('损坏的文件继续报告错误', async () => {
    await expect(parseOffice({ fileName: 'broken.xlsx', sourceType: 'XLSX', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: Buffer.from('broken') }))
      .rejects.toMatchObject({ code: 'CORRUPT_FILE', message: 'Excel 文件无法解析' });
  });
});
