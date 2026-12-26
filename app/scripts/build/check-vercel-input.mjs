/*
 * A5 / #479: check the Vercel build's deployment input, read only. The second
 * command of package.json `prebuild`, right after the static-target guard.
 * See host-build.mjs checkVercelDeploymentInput: outside a Vercel build it
 * checks nothing, and it never changes a file.
 */
import { checkVercelDeploymentInput, hostBuildMessage } from './host-build.mjs';

try {
  checkVercelDeploymentInput();
} catch (error) {
  console.error(hostBuildMessage(error));
  process.exitCode = 1;
}
