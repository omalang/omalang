import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { accountsConfigured } from "@/lib/account";
import {
  REPORT_SYNC_PROTOCOL,
  REPORT_SYNC_PROTOCOL_HEADER,
} from "@/lib/reportCompatibility";
import { MAX_SYNC_BODY_BYTES, validateSyncPayload } from "@/lib/syncValidation";

/**
 * Progress sync endpoint (see ../../../../../docs/event-log.md "Storage and
 * sync"). Reads/writes per-device append-only JSONL files
 * (events/<device>.jsonl) in the private progress repo via the GitHub
 * contents API. Every handler authenticates independently of src/proxy.ts:
 * Proxy is an optimistic page gate, not an API authorization boundary.
 *
 * The route validates each event's wire envelope and ingestion limits, then
 * treats its remaining fields as opaque JSON. It never mutates events or
 * rewrites history — only appends validated lines to the device file.
 */

export const dynamic = "force-dynamic";

const GITHUB_API = "https://api.github.com";

interface SyncEnv {
  token: string;
  repo: string;
}

function getEnv(): SyncEnv | null {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.PROGRESS_REPO;
  if (!token || !repo) return null;
  return { token, repo };
}

function ghHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
}

/** Safe device-id -> path segment. Devices are ULIDs minted by getDeviceId(),
 *  but validate defensively since this becomes a repo file path. */
function deviceFilePath(device: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(device)) return null;
  return `events/${device}.jsonl`;
}

interface ContentsGetResult {
  sha: string | null;
  text: string; // decoded file content, "" if the file does not exist yet
}

/** Fetch a file's current content + sha from the contents API. 404 -> sha null, text "". */
async function getFile(
  env: SyncEnv,
  path: string
): Promise<ContentsGetResult> {
  const res = await fetch(
    `${GITHUB_API}/repos/${env.repo}/contents/${path}`,
    {
      headers: ghHeaders(env.token),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    }
  );
  if (res.status === 404) {
    return { sha: null, text: "" };
  }
  if (!res.ok) {
    throw new Error(`GitHub GET ${path} failed: ${res.status} ${await res.text()}`);
  }
  const json = (await res.json()) as { sha: string; content: string; encoding: string };
  const text =
    json.encoding === "base64"
      ? Buffer.from(json.content, "base64").toString("utf-8")
      : json.content;
  return { sha: json.sha, text };
}

/** PUT updated content back via the contents API. Returns the new sha. */
async function putFile(
  env: SyncEnv,
  path: string,
  text: string,
  sha: string | null,
  message: string
): Promise<string> {
  const body: Record<string, unknown> = {
    message,
    content: Buffer.from(text, "utf-8").toString("base64"),
  };
  if (sha) body.sha = sha;
  const res = await fetch(`${GITHUB_API}/repos/${env.repo}/contents/${path}`, {
    method: "PUT",
    headers: ghHeaders(env.token),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text2 = await res.text();
    const err = new Error(`GitHub PUT ${path} failed: ${res.status} ${text2}`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
  const json = (await res.json()) as { content: { sha: string } };
  return json.content.sha;
}

/**
 * Append lines to a device's JSONL file, handling the classic
 * read-modify-write race with a single retry on 409 (sha mismatch).
 */
async function appendLines(
  env: SyncEnv,
  path: string,
  newLines: string[]
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { sha, text } = await getFile(env, path);
    const prefix = text.length > 0 && !text.endsWith("\n") ? text + "\n" : text;
    const updated = prefix + newLines.map((l) => l + "\n").join("");
    try {
      await putFile(env, path, updated, sha, `sync: append ${newLines.length} event(s)`);
      return;
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      if (status === 409 && attempt === 0) {
        continue; // re-fetch sha and retry once
      }
      throw err;
    }
  }
}

export async function POST(req: NextRequest) {
  if (accountsConfigured()) {
    return NextResponse.json(
      { ok: false, error: "legacy sync disabled" },
      { status: 410 }
    );
  }
  if (!(await requireAuth(req))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  if (req.headers.get(REPORT_SYNC_PROTOCOL_HEADER) !== REPORT_SYNC_PROTOCOL) {
    return NextResponse.json(
      { ok: false, error: "report_update_required" },
      { status: 426 }
    );
  }

  const env = getEnv();
  if (!env) {
    return NextResponse.json({ configured: false }, { status: 501 });
  }

  const contentLength = req.headers.get("content-length");
  if (
    contentLength !== null &&
    /^\d+$/.test(contentLength) &&
    Number(contentLength) > MAX_SYNC_BODY_BYTES
  ) {
    return NextResponse.json({ ok: false, error: "body too large" }, { status: 400 });
  }

  const validation = validateSyncPayload(await req.text());
  if (!validation.ok) {
    return NextResponse.json({ ok: false, error: validation.error }, { status: 400 });
  }
  const body = validation.body;

  const path = deviceFilePath(body.device);
  if (!path) {
    return NextResponse.json({ ok: false, error: "invalid device id" }, { status: 400 });
  }

  if (body.events.length === 0) {
    return NextResponse.json({ ok: true, appended: 0 });
  }

  const lines = body.events.map((ev) => JSON.stringify(ev));

  try {
    await appendLines(env, path, lines);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    );
  }

  return NextResponse.json({ ok: true, appended: lines.length });
}

/**
 * GET: list every device file and derive an etag from the listing SHAs. A
 * matching `since_etag` returns before any file body fetch; otherwise the
 * route returns the current full set for the client's append-only merge.
 */
export async function GET(req: NextRequest) {
  if (accountsConfigured()) {
    return NextResponse.json(
      { ok: false, error: "legacy sync disabled" },
      { status: 410 }
    );
  }
  if (!(await requireAuth(req))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  if (req.headers.get(REPORT_SYNC_PROTOCOL_HEADER) !== REPORT_SYNC_PROTOCOL) {
    return NextResponse.json(
      { ok: false, error: "report_update_required" },
      { status: 426 }
    );
  }

  const env = getEnv();
  if (!env) {
    return NextResponse.json({ configured: false }, { status: 501 });
  }

  const sinceEtag = req.nextUrl.searchParams.get("since_etag");

  let listing: Array<{ name: string; type: string; sha: string }>;
  try {
    const res = await fetch(`${GITHUB_API}/repos/${env.repo}/contents/events`, {
      headers: ghHeaders(env.token),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) {
      // events/ dir missing or empty -> nothing synced yet.
      return NextResponse.json({ files: {}, etag: "" });
    }
    if (!res.ok) {
      throw new Error(`GitHub GET events/ failed: ${res.status} ${await res.text()}`);
    }
    listing = await res.json();
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    );
  }

  const jsonlFiles = listing.filter((f) => f.type === "file" && f.name.endsWith(".jsonl"));
  const etag = jsonlFiles
    .map((f) => `${f.name.slice(0, -".jsonl".length)}:${f.sha}`)
    .sort()
    .join(",");

  if (sinceEtag === etag) {
    return NextResponse.json({ unchanged: true, etag });
  }

  const files: Record<string, Array<Record<string, unknown>>> = {};

  await Promise.all(
    jsonlFiles.map(async (f) => {
      const device = f.name.slice(0, -".jsonl".length);
      const { text } = await getFile(env, `events/${f.name}`);
      const events = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => {
          try {
            return JSON.parse(line) as Record<string, unknown>;
          } catch {
            return null;
          }
        })
        .filter((ev): ev is Record<string, unknown> => ev !== null);
      files[device] = events;
    })
  );

  return NextResponse.json({ files, etag });
}
