/*
 * The subset of Cloudflare Pages' `_redirects` and `_headers` formats that the
 * desktop shell supports. It mirrors app/src-tauri/src/rules.rs line for line:
 * the staging step runs this check, so an export whose rule files the shell
 * could not read fails the build instead of the user's first start.
 */

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

export function checkPattern(text) {
  if (!text.startsWith("/")) return `a pattern must start with '/': ${text}`;
  if ((text.match(/\*/g) ?? []).length > 1) return `a pattern may hold one '*': ${text}`;
  return null;
}

/** Returns a list of problems in a `_redirects` text; empty when the shell can read it. */
export function checkRedirects(text) {
  const problems = [];
  text.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const fields = line.split(/\s+/);
    const at = `_redirects line ${index + 1}`;
    if (fields.length < 2 || fields.length > 3) return problems.push(`${at}: expected 'from to [status]'`);
    const [from, to, statusText = "302"] = fields;
    const status = /^\d+$/.test(statusText) ? Number(statusText) : NaN;
    if (status !== 200 && !REDIRECT_STATUS.has(status)) return problems.push(`${at}: status ${statusText} is not supported`);
    if (!to.startsWith("/") || to.startsWith("//") || to.includes("*") || to.includes(":")) {
      return problems.push(`${at}: only a fixed local destination is supported: ${to}`);
    }
    const pattern = checkPattern(from);
    if (pattern) problems.push(`${at}: ${pattern}`);
  });
  return problems;
}

/** Returns a list of problems in a `_headers` text; empty when the shell can read it. */
export function checkHeaders(text) {
  const problems = [];
  let blocks = 0;
  text.split("\n").forEach((raw, index) => {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim() || line.trimStart().startsWith("#")) return;
    const at = `_headers line ${index + 1}`;
    if (!/^[ \t]/.test(line)) {
      blocks += 1;
      const pattern = checkPattern(line);
      if (pattern) problems.push(`${at}: ${pattern}`);
      return;
    }
    if (blocks === 0) return problems.push(`${at}: a header before any path`);
    const colon = line.indexOf(":");
    if (colon === -1) return problems.push(`${at}: expected 'Name: value'`);
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(name) || !/^[\x20-\x7e]*$/.test(value)) problems.push(`${at}: unsupported header line`);
  });
  return problems;
}
