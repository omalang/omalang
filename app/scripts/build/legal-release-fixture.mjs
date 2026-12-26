/*
 * Test support (AP-4): the files of a complete legal release in an export
 * folder, with invented values, for tests that stage a public release.
 */
/** @param {{ operator?: string, contact?: string, product?: string }} [options] */
export function legalExportFiles({ operator = 'Example Operator', contact = 'contact@example.invalid', product } = {}) {
  const productAttribute = product === undefined ? '' : ` data-legal-product="${product}"`;
  const page = (route, title) =>
    `<html><body><main class="page" data-lk-screen="${route}"${productAttribute}><h1>${title}</h1>` +
    `<p>Run by <span data-legal-operator="">${operator}</span>. ` +
    `Write to <span data-legal-contact="">${contact}</span>.</p></main></body></html>`;
  return {
    'privacy.html': page('privacy', 'Privacy notice'),
    'privacy.txt': '0:["$","main",null,{}]',
    'terms.html': page('terms', 'Terms of use'),
    'terms.txt': '0:["$","main",null,{}]',
  };
}
