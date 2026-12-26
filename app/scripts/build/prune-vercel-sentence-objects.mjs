/*
 * #2123 (CG-6): the fourth command of package.json `prebuild`, after the
 * legal source check. See host-build.mjs pruneVercelSentenceObjects: on a
 * Vercel build it removes the sentence objects the signed root does not name
 * from Vercel's own copy of public/content; outside Vercel it does nothing.
 * #2123 (CG-8): first the read only preflight both prunes share (no link on a path either walks, a grammar layout
 * that can be vouched for), then the same for the grammar release folders the live pointer does not name.
 */
import { hostBuildMessage, preflightVercelInput, pruneVercelGrammarReleases, pruneVercelSentenceObjects } from './host-build.mjs';

try {
  preflightVercelInput();
  pruneVercelSentenceObjects();
  pruneVercelGrammarReleases();
} catch (error) {
  console.error(hostBuildMessage(error));
  process.exitCode = 1;
}
