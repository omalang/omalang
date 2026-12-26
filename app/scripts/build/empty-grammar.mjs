// Generates and writes the one fixed empty grammar release for a course without a Grammar page.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { emptyGrammarDocuments } from "../../src/lib/emptyGrammar.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  }
  return value;
}

function encode(value) {
  return Buffer.from(JSON.stringify(sorted(value), null, 1) + "\n");
}

/** The empty release for the language, or null where the language has no such course. */
export function emptyGrammar(language) {
  const probe = emptyGrammarDocuments(language, "");
  if (!probe) return null;
  const { release: _release, ...withoutRelease } = probe.catalogue;
  const releaseId = `launch-${language}-${digest(encode(withoutRelease)).slice(0, 12)}`;
  const documents = emptyGrammarDocuments(language, releaseId);
  const catalogPath = `releases/${releaseId}/catalog.json`;
  const receiptPath = `releases/${releaseId}/release-receipt.json`;
  const catalog = encode(documents.catalogue);
  const receipt = encode(documents.receipt);
  const pointer = {
    catalog_path: catalogPath,
    catalog_sha256: digest(catalog),
    content_status: "production",
    language,
    receipt_sha256: digest(receipt),
    release_id: releaseId,
    release_receipt_path: receiptPath,
    schema_version: 1,
  };
  const pointerBytes = encode(pointer);
  return {
    releaseId,
    pointerSha256: digest(pointerBytes),
    catalogPath,
    receiptPath,
    files: {
      "grammar/catalog.pointer.json": pointerBytes,
      ["grammar/" + catalogPath]: catalog,
      ["grammar/" + receiptPath]: receipt,
    },
  };
}

/** Write <folder>/grammar through a temporary folder, then one rename. */
export function writeEmptyGrammar(language, folder) {
  const grammar = emptyGrammar(language);
  if (!grammar) return null;
  let temporary;
  try {
    temporary = fs.mkdtempSync(path.join(folder, ".grammar-"));
    for (const [name, bytes] of Object.entries(grammar.files)) {
      const relative = name.startsWith("grammar/") ? name.slice("grammar/".length) : name;
      const file = path.join(temporary, ...relative.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
    }
    fs.chmodSync(temporary, 0o755);
    fs.renameSync(temporary, path.join(folder, "grammar"));
  } catch (error) {
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
  return grammar;
}

function existingFolderNamed(folder, language) {
  try {
    const resolved = path.resolve(folder);
    return path.basename(resolved) === language && fs.statSync(resolved).isDirectory();
  } catch {
    return false;
  }
}

function main() {
  const args = process.argv.slice(2);
  const fail = (message) => {
    process.stderr.write(message + "\n");
    process.exitCode = 1;
  };
  if (args.length !== 2) {
    fail("usage: node scripts/build/empty-grammar.mjs <language> <content>/<language>");
    return;
  }
  const [language, folder] = args;
  const grammar = emptyGrammar(language);
  if (!grammar) {
    fail(`empty grammar: ${language} is no course without a Grammar page`);
  } else if (!existingFolderNamed(folder, language)) {
    fail(`empty grammar: name the existing folder <content>/${language}`);
  } else if (fs.existsSync(path.join(folder, "grammar"))) {
    fail(`empty grammar: ${language}/grammar already exists`);
  } else {
    writeEmptyGrammar(language, folder);
    process.stdout.write(JSON.stringify({ language, releaseId: grammar.releaseId, pointerSha256: grammar.pointerSha256 }) + "\n");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
