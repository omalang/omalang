import * as fs from 'node:fs';
import path from 'node:path';
import { SHELL_PAGE_ALIAS, shellPageFile } from '../../hosting-rules.mjs';

const READER = { name: 'Reader shell', shell: 'reader/__shell', pageFile: '__next.reader.$d$documentId.__PAGE__.txt' };

/**
 * Package the page data of each shell at its fixed rewrite alias: the imported
 * Reader page always, and every family in shellRewrites. Next can export the
 * original as a flat file or in nested folders on Windows. A shell that was
 * not exported is left out.
 * Return a diagnostic if an exported shell's page segment cannot be packaged.
 */
export function packageReaderShellSegments(outDir, io = fs, shellRewrites = []) {
  const shells = [
    READER,
    ...shellRewrites.map((rule) => ({ name: 'Shell', shell: rule.to.slice(1), pageFile: shellPageFile(rule) })),
  ];
  for (const shell of shells) {
    const problem = packageShellSegment(outDir, io, shell);
    if (problem) return problem;
  }
}

// __next.grammar.checks.$d$recordId.__PAGE__.txt in the Windows form:
// __next.grammar/checks/$d$recordId/__PAGE__.txt
function nestedPageFile(pageFile) {
  const [next, first, ...rest] = pageFile.slice(0, -'.txt'.length).split('.');
  return `${path.join(`${next}.${first}`, ...rest)}.txt`;
}

function packageShellSegment(outDir, io, { name, shell: address, pageFile }) {
  const shell = path.join(outDir, address);
  const lstat = io.lstatSync ?? fs.lstatSync;
  try {
    if (!lstat(`${shell}.html`, { throwIfNoEntry: false })?.isFile()) return;

    const flat = path.join(shell, pageFile);
    const flatFile = lstat(flat, { throwIfNoEntry: false });
    const source = flatFile ? flat : path.join(shell, nestedPageFile(pageFile));
    const sourceFile = flatFile ?? lstat(source, { throwIfNoEntry: false });
    if (!sourceFile) return `${name} page segment is missing (${address})`;
    if (!sourceFile.isFile()) return `${name} page segment is not a regular file (${address})`;

    const alias = path.join(shell, SHELL_PAGE_ALIAS);
    const aliasFile = lstat(alias, { throwIfNoEntry: false });
    if (aliasFile && (!aliasFile.isFile() || aliasFile.nlink > 1)) {
      return `${name} page segment alias is not a plain file (${address})`;
    }
    io.copyFileSync(source, alias);
  } catch {
    return `${name} page segment could not be packaged (${address})`;
  }
}
