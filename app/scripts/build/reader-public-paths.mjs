import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Only the generated catalogue can grant paths. Do not discover works by
// scanning filenames, or add titles or rights metadata to the proxy bundle.
export function buildReaderPublicPaths(sectionsDir, languages, enabled, required, policy) {
  if (!enabled) return [];
  function invalid() { throw new Error("Invalid Reader publication"); }
  let names;
  try {
    if (!lstatSync(sectionsDir).isDirectory()) invalid();
    names = new Set(readdirSync(sectionsDir));
  } catch (error) {
    if (!required && error.code === "ENOENT") return [];
    throw error;
  }
  if (!names.has("catalogue.json")) {
    if (required) throw new Error("Missing Reader catalogue");
    return [];
  }
  function read(name, hash) {
    if (!names.has(name)) invalid();
    const file = join(sectionsDir, name);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) invalid();
    const bytes = readFileSync(file);
    if (hash && createHash("sha256").update(bytes).digest("hex") !== hash) invalid();
    return JSON.parse(bytes.toString("utf8"));
  }

  const { documents, assets } = policy.validatePublicCatalogue(read("catalogue.json"), languages);
  const paths = new Set(["/sections/catalogue.json"]);
  const used = new Set();
  function asset(url) {
    if (!Object.hasOwn(assets, url)) invalid();
    used.add(url);
    paths.add(url);
    return read(url.slice("/sections/".length), assets[url]);
  }
  const owners = new Map();
  const references = new Map();
  for (const row of documents) {
    const manifest = asset(policy.manifestUrl(row.id));
    if (!policy.matchesPublicManifest(manifest, row)) invalid();
    paths.add("/reader/document/" + row.id);
    owners.set(row.id, new Set(manifest.sections.map((ref) => ref.id)));
    for (const ref of manifest.sections) {
      if (references.has(ref.id) && references.get(ref.id) !== row.lang) invalid();
      references.set(ref.id, row.lang);
    }
  }
  for (const [id, lang] of references) {
    if (!owners.get(policy.documentIdOf(id))?.has(id)) invalid();
    const section = asset(policy.sectionUrl(id));
    if (!policy.isValidSectionPayload(section, policy.minimumStride) ||
        section.id !== id || section.lang !== lang) invalid();
    paths.add("/reader/section/" + id);
  }
  if (used.size !== Object.keys(assets).length) invalid();
  return [...paths];
}
