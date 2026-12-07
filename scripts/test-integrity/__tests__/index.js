/**
 * `node --test scripts/test-integrity/__tests__` 会把这个目录当成入口模块。
 * 这里再把每个 *.test.mjs 引进来，自测才不会漏。
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const files = readdirSync(directory)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort();

await Promise.all(files.map((name) => import(pathToFileURL(path.join(directory, name)).href)));