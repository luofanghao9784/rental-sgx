import { describe, expect, it } from 'vitest';
import domainRulesPackage from '../package.json';

interface SubpathExport {
  types: string;
  require: string;
  default: string;
}

const subpathExports = domainRulesPackage.exports as unknown as Record<string, SubpathExport>;
const subpaths = Object.keys(subpathExports).filter((subpath) => subpath !== '.');

// 生产镜像里 API 以 CommonJS require 加载 @sgx/domain-rules 子路径：必须命中 dist/*.js，
// 否则 Node 22 会尝试对 node_modules 下的 .ts 做类型剥离并直接崩溃（deploy-image-check 复现）。
describe('package.json 子路径导出（生产 require 兼容性）', () => {
  it('每个领域子路径都声明 types/require/default，且 require 指向同名编译产物', () => {
    expect(subpaths.length).toBeGreaterThan(0);
    for (const subpath of subpaths) {
      const entry = subpathExports[subpath];
      const moduleName = subpath.replace('./', '');
      expect(entry.types).toBe('./src/' + moduleName + '.ts');
      expect(entry.require).toBe('./dist/' + moduleName + '.js');
      expect(entry.default).toBe('./src/' + moduleName + '.ts');
    }
  });

  it('包主入口的 require/default 指向编译产物 index.js', () => {
    const rootEntry = subpathExports['.'];
    expect(rootEntry.require).toBe('./dist/index.js');
    expect(rootEntry.default).toBe('./dist/index.js');
    expect(rootEntry.types).toBe('./dist/index.d.ts');
  });
});
