/*
 * Looks inside an installer without installing it.
 *
 *   node scripts/tauri/installer-inspect.mjs --setup <…-setup.exe> --content <content folder that was packed>
 *        --program <name of the program file, e.g. ykipolku.exe> --evidence <new folder>
 *        [--proof-exe <a proof build>] [--seven-zip <path of 7z.exe>]
 *
 * It unpacks the setup file with 7-Zip into the evidence folder (no install
 * step runs, nothing is written outside that folder) and checks:
 *   - the program file is there, once, and holds none of the proof code's markers;
 *   - the packed content equals the content folder, file by file, hash by hash;
 *   - nothing else is packed but the installer's own helper files;
 *   - whether the setup file and the program are signed (recorded, not judged
 *     here: the first installers are unsigned on purpose).
 * Writes installer-inspect.json; exit 1 when a check fails.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { option, sha256File } from "./run-tools.mjs";

const PROOF_MARKERS = ["POLKU_PROOF_DIR", "/__proof/", "probe-done", "driver-navigate"];
/** What an NSIS installer made by Tauri carries besides the app's own files. */
const HELPER = /^(\$PLUGINSDIR\/|\$TEMP\/|\[NSIS\]\.nsi$|uninstall\.exe$|\$R\d+$)/i;

function filesBelow(folder, prefix = "") {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...filesBelow(path.join(folder, entry.name), relative));
    else found.push(relative);
  }
  return found.sort();
}

function signature(file) {
  if (process.platform !== "win32") return "not checked (not Windows)";
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const run = spawnSync(powershell, ["-NoProfile", "-Command", `(Get-AuthenticodeSignature -LiteralPath '${file.replaceAll("'", "''")}').Status`], { encoding: "utf8" });
  return run.status === 0 ? run.stdout.trim() : `not checked (exit ${run.status})`;
}

const setup = path.resolve(option("setup"));
const content = path.resolve(option("content"));
const program = option("program");
const evidence = path.resolve(option("evidence"));
const proofExe = option("proof-exe", "");
const sevenZip = option("seven-zip", path.join(process.env.ProgramFiles ?? "C:\\Program Files", "7-Zip", "7z.exe"));
if (existsSync(evidence)) throw new Error(`${evidence} exists; each inspection gets a new evidence folder`);
for (const [name, file] of [["--setup", setup], ["--content", content], ["--seven-zip", sevenZip]]) {
  if (!existsSync(file)) throw new Error(`${name} not found: ${file}`);
}
const unpacked = path.join(evidence, "unpacked");
mkdirSync(unpacked, { recursive: true });

const checks = [];
const check = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), detail });

const run = spawnSync(sevenZip, ["x", setup, `-o${unpacked}`, "-y", "-bso0", "-bsp0"], { encoding: "utf8" });
check("the setup file unpacks", run.status === 0, { exit: run.status, message: (run.stderr ?? "").trim().slice(0, 400) });

const all = run.status === 0 ? filesBelow(unpacked) : [];
const helper = all.filter((name) => HELPER.test(name));
const own = all.filter((name) => !HELPER.test(name));
const packedContent = own.filter((name) => name.startsWith("content/")).map((name) => name.slice("content/".length));
const other = own.filter((name) => !name.startsWith("content/"));

check("the program file is packed, once, at the top", other.filter((name) => name === program).length === 1, { program, found: other.filter((name) => name.toLowerCase().endsWith(".exe")) });
check("nothing is packed beside the program, the content and the installer's own helpers", other.length === 1 && other[0] === program, { unexpected: other.filter((name) => name !== program).slice(0, 20) });

const wanted = filesBelow(content);
const missing = wanted.filter((name) => !packedContent.includes(name));
const extra = packedContent.filter((name) => !wanted.includes(name));
check("the packed content has exactly the content folder's files", missing.length === 0 && extra.length === 0, { wanted: wanted.length, packed: packedContent.length, missing: missing.slice(0, 10), extra: extra.slice(0, 10) });
let differing = [];
if (missing.length === 0 && extra.length === 0) {
  differing = wanted.filter((name) => sha256File(path.join(content, name)) !== sha256File(path.join(unpacked, "content", name)));
}
check("every packed content file has the bytes of the content folder's file", wanted.length > 0 && missing.length === 0 && extra.length === 0 && differing.length === 0, { compared: wanted.length, differing: differing.slice(0, 10) });

const programFile = path.join(unpacked, program);
let programFacts = null;
if (existsSync(programFile)) {
  const bytes = readFileSync(programFile);
  const present = PROOF_MARKERS.filter((marker) => bytes.includes(Buffer.from(marker)));
  check("the packed program holds none of the proof code's markers", present.length === 0, { present });
  programFacts = { bytes: bytes.length, sha256: sha256File(programFile), signature: signature(programFile) };
  if (proofExe) {
    const proofBytes = readFileSync(path.resolve(proofExe));
    const inProof = PROOF_MARKERS.filter((marker) => proofBytes.includes(Buffer.from(marker)));
    check("control: a proof build holds every marker, so the search can find them", inProof.length === PROOF_MARKERS.length, { inProof });
  }
} else check("the packed program holds none of the proof code's markers", false, { reason: "the program file is not there" });

const failed = checks.filter((entry) => !entry.pass).map((entry) => entry.name);
const result = {
  status: failed.length ? "FAIL" : "PASS",
  setup: setup.replaceAll("\\", "/"),
  setupBytes: statSync(setup).size,
  setupSha256: sha256File(setup),
  setupSignature: signature(setup),
  // Cloudflare Pages serves one file up to 25 MiB.
  fitsOneStaticFile: statSync(setup).size <= 25 * 1024 * 1024,
  program: programFacts,
  contentFiles: wanted.length,
  helperFiles: helper,
  checks,
  failed,
  utc: new Date().toISOString(),
};
writeFileSync(path.join(evidence, "installer-inspect.json"), `${JSON.stringify(result, null, 1)}\n`);
console.log(`${result.status}: ${checks.length - failed.length} of ${checks.length} checks pass; setup ${result.setupBytes} bytes, signature ${result.setupSignature}`);
for (const name of failed) console.log(`  FAILED: ${name}`);
process.exit(failed.length ? 1 : 0);
