/** 解析 unified diff，按文件给出新增行和删除行。 */

export function parseUnifiedDiff(diffText) {
  const files = [];
  const lines = String(diffText).replace(/\r\n/g, '\n').split('\n');
  let current = null;
  let hunk = null;
  let newLine = 0;
  let oldLine = 0;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      current = { path: null, oldPath: null, hunks: [] };
      files.push(current);
      hunk = null;
      continue;
    }
    if (!current) continue;
    if (line.startsWith('+++ ')) {
      current.path = cleanDiffPath(line.slice(4));
      continue;
    }
    if (line.startsWith('--- ')) {
      current.oldPath = cleanDiffPath(line.slice(4));
      continue;
    }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      hunk = { added: [], removed: [] };
      current.hunks.push(hunk);
      continue;
    }
    if (!hunk || line.startsWith('\\')) continue;
    if (line.startsWith('+')) {
      hunk.added.push({ line: newLine, text: line.slice(1) });
      newLine += 1;
      continue;
    }
    if (line.startsWith('-')) {
      hunk.removed.push({ line: oldLine, text: line.slice(1) });
      oldLine += 1;
      continue;
    }
    if (line.startsWith(' ')) {
      oldLine += 1;
      newLine += 1;
    }
  }
  return files;
}

export function parseNameStatus(nulText) {
  const parts = String(nulText).split('\0').filter((part) => part !== '');
  const records = [];
  for (let index = 0; index < parts.length; ) {
    const status = parts[index];
    index += 1;
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = parts[index];
      const filePath = parts[index + 1];
      index += 2;
      records.push({ status: status[0], oldPath, path: filePath });
      continue;
    }
    const filePath = parts[index];
    index += 1;
    records.push({ status: status[0], oldPath: null, path: filePath });
  }
  return records;
}

function cleanDiffPath(raw) {
  let filePath = raw.trim();
  const tab = filePath.indexOf('\t');
  if (tab >= 0) filePath = filePath.slice(0, tab);
  if (filePath.startsWith('"') && filePath.endsWith('"')) {
    filePath = filePath.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (filePath === '/dev/null') return null;
  if (filePath.startsWith('a/') || filePath.startsWith('b/')) filePath = filePath.slice(2);
  return filePath;
}
