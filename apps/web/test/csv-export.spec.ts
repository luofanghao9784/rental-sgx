import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportToCsv } from '@/lib/csv-export';

const capturedContents: string[] = [];
const capturedTypes: string[] = [];
let downloads: string[] = [];

/**
 * jsdom 的 Blob 既没有 `.text()`，`FileReader.readAsText` 又会按规范吃掉 BOM，
 * 所以这里换成记录构造参数的 Blob 子类，直接断言写出的原始文本。
 */
const RealBlob = Blob;
class RecordingBlob extends RealBlob {
  constructor(parts: BlobPart[], options?: BlobPropertyBag) {
    super(parts, options);
    capturedContents.push(parts.map((part) => String(part)).join(''));
    capturedTypes.push(options?.type ?? '');
  }
}

function installDomStubs(): void {
  capturedContents.length = 0;
  capturedTypes.length = 0;
  downloads = [];
  vi.stubGlobal('Blob', RecordingBlob);
  Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:mock'),
    revokeObjectURL: vi.fn(),
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CSV 导出', () => {
  it('带 BOM 写出表头与数据行', () => {
    installDomStubs();

    exportToCsv('测试-勿用-房间.csv', ['房间号', '月租'], [['101', '1200.00']]);

    expect(downloads).toEqual(['测试-勿用-房间.csv']);
    expect(capturedContents).toHaveLength(1);
    expect(capturedTypes).toEqual(['text/csv;charset=utf-8;']);
    expect(capturedContents[0].charCodeAt(0)).toBe(0xfeff);
    expect(capturedContents[0].slice(1)).toBe('房间号,月租\r\n101,1200.00');
  });

  it('含逗号、引号与换行的单元格按 RFC 4180 转义', () => {
    installDomStubs();

    exportToCsv('转义.csv', ['备注'], [['含,逗号'], ['含"引号"'], ['含\n换行']]);

    expect(capturedContents[0].slice(1)).toBe('备注\r\n"含,逗号"\r\n"含""引号"""\r\n"含\n换行"');
  });

  it('null 与 undefined 写成空单元格，布尔与数字原样写出', () => {
    installDomStubs();

    exportToCsv('类型.csv', ['a', 'b', 'c', 'd'], [[null, undefined, true, 0]]);

    expect(capturedContents[0].slice(1)).toBe('a,b,c,d\r\n,,true,0');
  });

  it('文件名缺少 .csv 后缀时自动补上', () => {
    installDomStubs();

    exportToCsv('测试-勿用-账单', ['金额'], [['100.00']]);

    expect(downloads).toEqual(['测试-勿用-账单.csv']);
  });
});
