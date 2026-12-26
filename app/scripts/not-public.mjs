// The sample uses reviewMode to turn off card reviews. withoutFaceRecords removes the review setting.
// Other exports refuse private build steps. Running this file directly also refuses the build.
import { pathToFileURL } from 'node:url';

const closed = (name) => () => {
  throw new Error(`${name}: this step needs files that are not in the public repository`);
};
export const alphaInventory = closed('alphaInventory');
export const assemblePrivateContent = closed('assemblePrivateContent');
export const checkGuideRows = closed('checkGuideRows');
export const checkInventory = closed('checkInventory');
export const checkSelectors = closed('checkSelectors');
export const checkTreeFiles = closed('checkTreeFiles');
export const courseDigest = closed('courseDigest');
export const folderTree = closed('folderTree');
export const freshOutput = closed('freshOutput');
export const inspectCourse = closed('inspectCourse');
export const inspectLooseCourse = closed('inspectLooseCourse');
export const inspectPrevious = closed('inspectPrevious');
export const jsonBytes = closed('jsonBytes');
export const layerDigests = closed('layerDigests');
export const linuxLifecycle = closed('linuxLifecycle');
export const loadDeployedOmalangHistory = closed('loadDeployedOmalangHistory');
export const obsoleteContentFiles = closed('obsoleteContentFiles');
export const loadContentModules = closed('loadContentModules');
export const matchCourse = closed('matchCourse');
export const ordinary = closed('ordinary');
export const overlaps = closed('overlaps');
export const preflightEnv = closed('preflightEnv');
export const priorPack = closed('priorPack');
export const readLinuxProfile = closed('readLinuxProfile');
export const readProofs = closed('readProofs');
export const realDirectory = closed('realDirectory');
export const reportReviews = closed('reportReviews');
export const requireReview = closed('requireReview');
// The public sample has no list of reviewed card texts; a build of our own courses needs ours.
export const reviewMode = (env, { sample = false } = {}) => (sample ? 'off' : closed('reviewMode')());
export const simpleTreeRegistry = closed('simpleTreeRegistry');
export const sourceInventory = closed('sourceInventory');
export const strictPackEnv = closed('strictPackEnv');
export const svReleaseOnly = closed('svReleaseOnly');
export const swedishFullRoster = closed('swedishFullRoster');
export const swedishRoster = closed('swedishRoster');
export const treeDigest = closed('treeDigest');
export const unknown = closed('unknown');
export const verifyGeneration = closed('verifyGeneration');
export const verifyTheme3 = closed('verifyTheme3');
export const withoutFaceRecords = (env) =>
  Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== 'OMALANG_FACE_RECORDS'));
export default closed('default');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw new Error("This build needs course records that aren't in this repository. Use POLKU_PUBLIC_SAMPLE=1 npm run build:static");
}
