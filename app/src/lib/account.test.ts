import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stringToBase64URL } from "../../node_modules/@supabase/ssr/dist/main/utils/base64url.js";
import { createChunks } from "../../node_modules/@supabase/ssr/dist/main/utils/chunker.js";

const mocks = vi.hoisted(() => ({
  createBrowserClient: vi.fn(),
  createClient: vi.fn(),
  signUp: vi.fn(),
  signInWithPassword: vi.fn(),
  resend: vi.fn(),
  signOut: vi.fn(),
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  rpc: vi.fn(),
  upsert: vi.fn(),
  from: vi.fn(),
  clearAccountLocalState: vi.fn(),
  clearDeletedAccountLocalData: vi.fn(),
  noteOwnSignOut: vi.fn(),
  dropOwnSignOut: vi.fn(),
  finishOwnSignOut: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));

vi.mock("@supabase/ssr", () => ({
  createBrowserClient: mocks.createBrowserClient,
}));

vi.mock("./accountLocalState", async (original) => ({
  ...await original<typeof import("./accountLocalState")>(),
  clearAccountLocalState: mocks.clearAccountLocalState,
  clearDeletedAccountLocalData: mocks.clearDeletedAccountLocalData,
  noteOwnSignOut: mocks.noteOwnSignOut,
  dropOwnSignOut: mocks.dropOwnSignOut,
  finishOwnSignOut: mocks.finishOwnSignOut,
}));

const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const mutableEnv = process.env as Record<string, string | undefined>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response("null", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
  mocks.from.mockReturnValue({ upsert: mocks.upsert });
  mocks.createClient.mockReset();
  mocks.createClient.mockImplementation(
    (_url: string, _key: string, options?: { global?: { fetch?: typeof fetch } }) => ({
      rpc: async (...args: unknown[]) => {
        const result = await mocks.rpc(...args);
        if (result && !result.error) {
          await options?.global?.fetch?.(
            `${mutableEnv.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/${String(args[0])}`,
            { method: "POST" },
          );
        }
        return result;
      },
    }),
  );
  mocks.createBrowserClient.mockReturnValue({
    auth: {
      signUp: mocks.signUp,
      signInWithPassword: mocks.signInWithPassword,
      resend: mocks.resend,
      signOut: mocks.signOut,
      getSession: mocks.getSession,
      onAuthStateChange: mocks.onAuthStateChange,
    },
    from: mocks.from,
    rpc: mocks.rpc,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalUrl === undefined) delete mutableEnv.NEXT_PUBLIC_SUPABASE_URL;
  else mutableEnv.NEXT_PUBLIC_SUPABASE_URL = originalUrl;
  if (originalAnonKey === undefined) delete mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  else mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = originalAnonKey;
});

it("uses the storage-backed PKCE client in a desktop webview without cookie support", async () => {
  mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:55421";
  mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "local-fixture";
  vi.stubGlobal("window", { location: new URL("polku://localhost/login") });
  try {
    const { getAccountClient } = await import("./account");
    await getAccountClient();
    expect(mocks.createClient).toHaveBeenCalledWith(
      "http://127.0.0.1:55421", "local-fixture", {
        auth: { flowType: "pkce" }, global: { fetch: expect.any(Function) },
      },
    );
    expect(mocks.createBrowserClient).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("deleteOwnAccount (legacy one-step path)", () => {
  beforeEach(() => {
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://ref.supabase.co";
    mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  });

  const signedIn = { data: { session: { user: { id: "user-1" }, access_token: "token-" + "user-1" } }, error: null };

  it("requires the exact username confirmation before any client call", async () => {
    const { deleteOwnAccount } = await import("./account");
    await expect(deleteOwnAccount("user-1", "ada", "Ada")).rejects.toMatchObject({
      code: "confirmation_mismatch",
      message: "Type your username exactly to continue.",
    });
    expect(mocks.createBrowserClient).not.toHaveBeenCalled();
    expect(mocks.clearDeletedAccountLocalData).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("rejects a signed-out call without calling the deletion RPC", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    const { deleteOwnAccount } = await import("./account");
    await expect(deleteOwnAccount("user-1", "ada", "ada")).rejects.toMatchObject({
      code: "account_unconfirmed",
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.clearDeletedAccountLocalData).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("surfaces a session read error", async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: null },
      error: { message: "session failed", code: "session_error", name: "AuthError" },
    });
    const { deleteOwnAccount } = await import("./account");
    await expect(deleteOwnAccount("user-1", "ada", "ada")).rejects.toMatchObject({
      message: "session failed",
      code: "session_error",
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("surfaces a deletion RPC error before cleanup or sign-out", async () => {
    mocks.getSession.mockResolvedValue(signedIn);
    mocks.rpc.mockResolvedValue({
      error: { message: "delete failed", code: "42501", name: "PostgrestError" },
    });
    const { deleteOwnAccount } = await import("./account");
    await expect(deleteOwnAccount("user-1", "ada", "ada")).rejects.toMatchObject({
      message: "delete failed",
      code: "42501",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("delete_own_account");
    expect(mocks.clearDeletedAccountLocalData).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("clears this account's local data and ends this device's session", async () => {
    mocks.getSession.mockResolvedValue(signedIn);
    mocks.rpc.mockResolvedValue({ error: null });
    mocks.clearDeletedAccountLocalData.mockResolvedValue(undefined);
    mocks.signOut.mockResolvedValue({ error: null });
    const { deleteOwnAccount } = await import("./account");
    await expect(deleteOwnAccount("user-1", "ada", "ada")).resolves.toBeUndefined();
    expect(mocks.rpc).toHaveBeenCalledWith("delete_own_account");
    expect(mocks.clearDeletedAccountLocalData).toHaveBeenCalledWith("user-1");
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("says that this browser asked, before the cleanup and before the session ends", async () => {
    mocks.getSession.mockResolvedValue(signedIn);
    mocks.rpc.mockResolvedValue({ error: null });
    mocks.clearDeletedAccountLocalData.mockResolvedValue(undefined);
    mocks.signOut.mockResolvedValue({ error: null });
    const { deleteOwnAccount } = await import("./account");
    await deleteOwnAccount("user-1", "ada", "ada");
    // Done at once: the account is gone. A sign-out that fails afterwards takes nothing back.
    expect(mocks.noteOwnSignOut.mock.calls).toEqual([["token-user-1", true]]);
    const [first] = mocks.noteOwnSignOut.mock.invocationCallOrder;
    expect(mocks.rpc.mock.invocationCallOrder[0]).toBeLessThan(first);
    expect(first).toBeLessThan(mocks.clearDeletedAccountLocalData.mock.invocationCallOrder[0]);
    mocks.signOut.mockResolvedValue({ error: { message: "offline" } });
    await expect(deleteOwnAccount("user-1", "ada", "ada")).rejects.toBeTruthy();
    expect(mocks.dropOwnSignOut).not.toHaveBeenCalled();
  });

  it("still signs out locally after a cleanup failure, then rethrows it", async () => {
    mocks.getSession.mockResolvedValue(signedIn);
    mocks.rpc.mockResolvedValue({ error: null });
    const cleanupError = new Error("cleanup failed");
    mocks.clearDeletedAccountLocalData.mockRejectedValue(cleanupError);
    mocks.signOut.mockResolvedValue({ error: null });
    const { deleteOwnAccount } = await import("./account");
    await expect(deleteOwnAccount("user-1", "ada", "ada")).rejects.toBe(cleanupError);
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("surfaces a local sign-out error after successful cleanup", async () => {
    mocks.getSession.mockResolvedValue(signedIn);
    mocks.rpc.mockResolvedValue({ error: null });
    mocks.clearDeletedAccountLocalData.mockResolvedValue(undefined);
    mocks.signOut.mockResolvedValue({
      error: { message: "sign-out failed", code: "signout_error", name: "AuthError" },
    });
    const { deleteOwnAccount } = await import("./account");
    await expect(deleteOwnAccount("user-1", "ada", "ada")).rejects.toMatchObject({
      message: "sign-out failed",
      code: "signout_error",
    });
    expect(mocks.clearDeletedAccountLocalData).toHaveBeenCalledWith("user-1");
  });

  it("does not load a client when accounts are not configured", async () => {
    delete mutableEnv.NEXT_PUBLIC_SUPABASE_URL;
    const { deleteOwnAccount } = await import("./account");
    await expect(deleteOwnAccount("user-1", "ada", "ada")).rejects.toMatchObject({
      code: "not_configured",
    });
    expect(mocks.createBrowserClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("storedSessionAccountId", () => {
  beforeEach(() => {
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://ref.supabase.co";
  });

  const session = (id: string, pad = "") =>
    JSON.stringify({
      access_token: "fixture",
      refresh_token: "fixture",
      user: { id, user_metadata: { pad } },
    });

  const cookie = (name: string, value: string) =>
    `${name}=${encodeURIComponent(value)}`;

  function stubDocument(cookies: string[] = []) {
    vi.stubGlobal("document", { cookie: cookies.join("; ") });
  }

  function stubStorage(values: Record<string, string> = {}) {
    vi.stubGlobal("window", {
      localStorage: {
        length: Object.keys(values).length,
        key: (index: number) => Object.keys(values)[index] ?? null,
        getItem: (key: string) => values[key] ?? null,
      },
    });
  }

  it("reads the account id from the auth cookie", async () => {
    stubDocument([
      cookie("sb-ref-auth-token", "base64-" + stringToBase64URL(session("A"))),
    ]);
    stubStorage();
    const account = await import("./account");

    expect(account.storedSessionAccountId()).toBe("A");
  });

  it("reads the account id from chunked auth cookies", async () => {
    const value = "base64-" + stringToBase64URL(session("A", "x".repeat(9_000)));
    const chunks = createChunks("sb-ref-auth-token", value);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    const cookies = chunks
      .map((chunk) => cookie(chunk.name, chunk.value))
      .reverse()
      .concat(["sb-ref-auth-token-code-verifier=x", "theme=dark"]);
    stubDocument(cookies);
    stubStorage();
    const account = await import("./account");

    expect(account.storedSessionAccountId()).toBe("A");
  });

  it("decodes a non-ASCII pad", async () => {
    stubDocument([
      cookie("sb-ref-auth-token", "base64-" + stringToBase64URL(session("A", "äö€"))),
    ]);
    stubStorage();
    const account = await import("./account");

    expect(account.storedSessionAccountId()).toBe("A");
  });

  it("reads the auth session from localStorage", async () => {
    stubDocument();
    stubStorage({ "sb-ref-auth-token": session("B") });
    const account = await import("./account");

    expect(account.storedSessionAccountId()).toBe("B");
  });

  it("ignores another project's auth cookie", async () => {
    const other = cookie(
      "sb-other-auth-token",
      "base64-" + stringToBase64URL(session("Z")),
    );
    const mine = cookie("sb-ref-auth-token", "base64-" + stringToBase64URL(session("A")));
    stubDocument([other, mine]);
    stubStorage();
    expect((await import("./account")).storedSessionAccountId()).toBe("A");

    stubDocument([mine, other]);
    stubStorage();
    expect((await import("./account")).storedSessionAccountId()).toBe("A");
  });

  it("returns null when only another project's auth cookie exists", async () => {
    stubDocument([
      cookie("sb-other-auth-token", "base64-" + stringToBase64URL(session("Z"))),
    ]);
    stubStorage();

    expect((await import("./account")).storedSessionAccountId()).toBeNull();
  });

  it("ignores another project's localStorage entry", async () => {
    stubDocument();
    stubStorage({
      "sb-other-auth-token": session("Z"),
      "sb-ref-auth-token": session("B"),
    });

    expect((await import("./account")).storedSessionAccountId()).toBe("B");
  });

  it("prefers the base auth cookie over chunks", async () => {
    stubDocument([
      cookie("sb-ref-auth-token", "base64-" + stringToBase64URL(session("A"))),
      cookie("sb-ref-auth-token.0", "junk"),
    ]);
    stubStorage();

    expect((await import("./account")).storedSessionAccountId()).toBe("A");
  });

  it("stops at a gap in the auth cookie chunks", async () => {
    const value = "base64-" + stringToBase64URL(session("A", "x".repeat(20_000)));
    const chunks = createChunks("sb-ref-auth-token", value);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    stubDocument([chunks[0], chunks[2]].map((chunk) => cookie(chunk.name, chunk.value)));
    stubStorage();

    expect((await import("./account")).storedSessionAccountId()).toBeNull();
  });

  it("ignores chunks after a gap", async () => {
    stubDocument([
      cookie("sb-ref-auth-token.0", "base64-" + stringToBase64URL(session("A"))),
      cookie("sb-ref-auth-token.2", "junk"),
    ]);
    stubStorage();

    expect((await import("./account")).storedSessionAccountId()).toBe("A");
  });

  it("returns null when the project URL is missing", async () => {
    delete mutableEnv.NEXT_PUBLIC_SUPABASE_URL;
    stubDocument([
      cookie("sb-ref-auth-token", "base64-" + stringToBase64URL(session("A"))),
    ]);
    stubStorage();

    expect((await import("./account")).storedSessionAccountId()).toBeNull();
  });

  it("returns null when no session can be read", async () => {
    const account = await import("./account");

    stubDocument();
    stubStorage();
    expect(account.storedSessionAccountId()).toBeNull();

    stubDocument([cookie("sb-ref-auth-token", "base64-!!!")]);
    expect(account.storedSessionAccountId()).toBeNull();

    stubDocument([
      cookie(
        "sb-ref-auth-token",
        "base64-" + stringToBase64URL(JSON.stringify({ access_token: "fixture" })),
      ),
    ]);
    expect(account.storedSessionAccountId()).toBeNull();

    vi.stubGlobal("document", undefined);
    expect(account.storedSessionAccountId()).toBeNull();
  });

  // The account is known only when everything stored says the same.
  it("the sign-in is the account and the id its token keeps; a token of somebody else, half a session or junk names nobody", async () => {
    const account = await import("./account");
    const signIn = (id: string, sub: string, session_id: string, renewal = 0) => JSON.stringify({
      access_token: `h.${stringToBase64URL(JSON.stringify({ sub, session_id, renewal }))}.s`,
      user: { id, user_metadata: { pad: "x".repeat(9_000) } },
    });
    const put = (raw: string, take = (cookies: string[]) => cookies) => {
      stubDocument(take(createChunks("sb-ref-auth-token", "base64-" + stringToBase64URL(raw)).map((chunk) => cookie(chunk.name, chunk.value))));
      stubStorage();
      return account.storedSignIn();
    };
    const first = put(signIn("A", "A", "s1"));
    expect(first).toEqual({ account: "A", session: "s1" });
    expect(account.sameSignIn(first, put(signIn("A", "A", "s1", 1)))).toBe(true);
    expect(account.sameSignIn(first, put(signIn("A", "A", "s2")))).toBe(false);
    expect(account.sameSignIn(first, put(signIn("B", "B", "s1")))).toBe(false);
    const nobodyForSure = { account: null, session: null };
    expect(put(signIn("A", "B", "s2"))).toEqual(nobodyForSure);
    expect(account.storedSessionAccountId()).toBeNull();
    expect(put(signIn("A", "A", "s1"), (cookies) => cookies.slice(0, 1))).toEqual(nobodyForSure);
    expect(put("junk")).toEqual(nobodyForSure);
    // A token that doesn't say keeps nobody out.
    expect(put(session("A"))).toEqual({ account: "A", session: null });
    stubDocument();
    expect(account.storedSignIn()).toBeNull();
    expect([account.sameSignIn(null, null), account.sameSignIn(nobodyForSure, null), account.sameSignIn(first, null)]).toEqual([true, false, false]);
  });
});

describe("getSession failures", () => {
  async function failingRead(error: Record<string, unknown>) {
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
    mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    vi.stubGlobal("document", { cookie: "sb-ref-auth-token=abc" });
    mocks.getSession.mockResolvedValue({ data: { session: null }, error });
    const { getSession } = await import("./account");
    return getSession().catch((caught: unknown) => caught);
  }

  it("keeps a failed refresh that never reached the server retryable", async () => {
    await expect(
      failingRead({ name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 }),
    ).resolves.toMatchObject({ name: "AccountError", retryable: true });
  });

  it("marks a refresh the server rejected as not retryable", async () => {
    await expect(
      failingRead({ name: "AuthApiError", message: "Invalid Refresh Token", status: 400, code: "refresh_token_not_found" }),
    ).resolves.toMatchObject({ name: "AccountError", retryable: false, code: "refresh_token_not_found" });
  });
});

describe("accountsConfigured", () => {
  it("is false unless both public Supabase variables are present", async () => {
    delete mutableEnv.NEXT_PUBLIC_SUPABASE_URL;
    delete mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const { accountsConfigured } = await import("./account");

    expect(accountsConfigured()).toBe(false);
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
    expect(accountsConfigured()).toBe(false);
    mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    expect(accountsConfigured()).toBe(true);
  });
});

describe("account auth wrappers", () => {
  beforeEach(() => {
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
    mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  });

  it("signs up through Supabase and inserts the user's profile", async () => {
    const user = { id: "user-1" };
    mocks.signUp.mockResolvedValue({ data: { user, session: {} }, error: null });
    mocks.upsert.mockResolvedValue({ error: null });
    const { signUp } = await import("./account");

    await expect(signUp("reader@example.com", "long-pass", "forest_reader"))
      .resolves.toMatchObject({ user });
    expect(mocks.signUp).toHaveBeenCalledWith({
      email: "reader@example.com",
      password: "lon" + "g-pass",
      options: { data: { username: "forest_reader" } },
    });
    expect(mocks.from).toHaveBeenCalledWith("profiles");
    expect(mocks.upsert).toHaveBeenCalledWith(
      { id: "user-1", username: "forest_reader" },
      { ignoreDuplicates: true, onConflict: "id" }
    );
  });

  it("supports confirmation-required signup without attempting an unauthenticated profile write", async () => {
    const user = { id: "user-1" };
    mocks.signUp.mockResolvedValue({ data: { user, session: null }, error: null });
    const { signUp } = await import("./account");

    await expect(signUp("reader@example.com", "long-pass", "forest_reader"))
      .resolves.toMatchObject({ user, session: null });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("wraps sign in, session reads, auth subscriptions, and sign out", async () => {
    const session = { access_token: "token" };
    const subscription = { unsubscribe: vi.fn() };
    const callback = vi.fn();
    mocks.signInWithPassword.mockResolvedValue({ data: { session }, error: null });
    mocks.getSession.mockResolvedValue({ data: { session }, error: null });
    mocks.onAuthStateChange.mockReturnValue({ data: { subscription } });
    mocks.signOut.mockResolvedValue({ error: null });
    const { getSession, onAuthStateChange, signIn, signOut } = await import("./account");

    await expect(signIn("reader@example.com", "long-pass")).resolves.toMatchObject({ session });
    // Without a stored sign-in the answer is "no session" without asking Supabase.
    vi.stubGlobal("document", { cookie: "" });
    mocks.getSession.mockClear();
    await expect(getSession()).resolves.toBeNull();
    expect(mocks.getSession).not.toHaveBeenCalled();
    vi.stubGlobal("document", { cookie: "theme=dark; sb-ref-auth-token=abc" });
    await expect(getSession()).resolves.toBe(session);
    vi.unstubAllGlobals();
    // The subscription attaches once the lazily loaded client is ready, and
    // unsubscribing reaches the Supabase subscription.
    const handle = onAuthStateChange(callback);
    await vi.waitFor(() => expect(mocks.onAuthStateChange).toHaveBeenCalledWith(callback));
    handle.unsubscribe();
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    await expect(signOut()).resolves.toBeUndefined();
    // This device only: the account's other devices stay signed in.
    expect(mocks.signOut.mock.calls).toEqual([[{ scope: "local" }]]);
  });

  describe("account export", () => {
    const profile = {
      id: "user-1",
      username: "forest_reader",
      is_admin: false,
      created_at: "2026-07-20T10:00:00.000Z",
    };

    let account: typeof import("./account");
    let compatibility: typeof import("./reportCompatibility");
    let namespace: typeof import("./localNamespace") | null = null;

    beforeEach(async () => {
      namespace = await import("./localNamespace");
      account = await import("./account");
      compatibility = await import("./reportCompatibility");
      namespace.setActiveAccountId("user-1");
      mocks.rpc.mockReset();
    });

    afterEach(() => {
      if (namespace) namespace.setActiveAccountId(namespace.ANONYMOUS_ACCOUNT_ID);
      mocks.rpc.mockReset();
    });

    function mockProfiles(data: unknown = profile) {
      const single = vi.fn().mockResolvedValue({ data, error: null });
      const eq = vi.fn(() => ({ single }));
      const select = vi.fn(() => ({ eq }));
      const eventRange = vi.fn().mockResolvedValue({ data: [], error: null });
      const eventOrder = vi.fn(() => ({ range: eventRange }));
      const eventSelect = vi.fn(() => ({ order: eventOrder }));
      mocks.from.mockImplementation((table: string) =>
        table === "profiles" ? { select } : { select: eventSelect }
      );
      return { single, eq, select };
    }

    function dataClient() {
      return { from: mocks.from, rpc: mocks.rpc };
    }

    function pageOf(ids: Array<number | string>, userId = "user-1") {
      return ids.map((id) => ({ id, user_id: userId }));
    }

    function exportOnce(pageSize = 2) {
      return account.collectAccountExport(
        dataClient(),
        { id: "user-1", email: "reader@example.com" },
        "2026-07-20T12:00:00.000Z",
        pageSize
      );
    }

    async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
      try {
        await promise;
      } catch (error) {
        return error;
      }
      throw new Error("Expected the export promise to reject.");
    }

    it("exports the authenticated profile and every paged event row", async () => {
      const profileMocks = mockProfiles();
      const firstPage = [
        {
          id: 1,
          user_id: "user-1",
          instance: "lab",
          device_id: "device-a",
          event_ulid: "01J0000000" + "000000000000000B",
          payload: { type: "review" },
          created_at: "2026-07-20T10:01:00.000Z",
        },
        {
          id: 2,
          user_id: "user-1",
          instance: "ykipolku",
          device_id: "device-b",
          event_ulid: "01J0000000" + "000000000000000C",
          payload: { type: "attempt" },
          created_at: "2026-07-20T10:02:00.000Z",
        },
      ];
      const secondPage = [
        {
          id: 3,
          user_id: "user-1",
          instance: "lab",
          device_id: "device-a",
          event_ulid: "01J0000000" + "000000000000000D",
          payload: { type: "mark_known" },
          created_at: "2026-07-20T10:03:00.000Z",
        },
      ];
      mocks.rpc
        .mockResolvedValueOnce({ data: firstPage, error: null })
        .mockResolvedValueOnce({ data: secondPage, error: null });

      const result = await exportOnce(2);

      expect(result).toEqual({
        version: 1,
        exported_at: "2026-07-20T12:00:00.000Z",
        account: { id: "user-1", email: "reader@example.com" },
        profile,
        events: [...firstPage, ...secondPage],
      });
      expect(profileMocks.select).toHaveBeenCalledWith("*");
      expect(profileMocks.eq).toHaveBeenCalledWith("id", "user-1");
      expect(mocks.from.mock.calls).toEqual([["profiles"]]);
      expect(mocks.rpc.mock.calls).toEqual([
        ["export_events_v1", { p_after_id: "0", p_limit: 2, p_report_protocol: "tb2-reports-v1" }],
        ["export_events_v1", { p_after_id: "2", p_limit: 2, p_report_protocol: "tb2-reports-v1" }],
      ]);
    });

    it("uses the admitted export RPC and never reads the events table directly", async () => {
      mockProfiles();
      mocks.rpc.mockResolvedValueOnce({
        data: [{ id: 1, user_id: "user-1", instance: "lab" }],
        error: null,
      });

      const result = await exportOnce(2);

      expect(result.events).toHaveLength(1);
      expect(mocks.rpc).toHaveBeenCalledWith("export_events_v1", {
        p_after_id: "0",
        p_limit: 2,
        p_report_protocol: "tb2-reports-v1",
      });
      expect(mocks.from.mock.calls).toEqual([["profiles"]]);
      expect(mocks.from).not.toHaveBeenCalledWith("events");
    });

    it("exports an empty history when the first page is empty", async () => {
      mockProfiles();
      mocks.rpc.mockResolvedValueOnce({ data: [], error: null });

      const result = await exportOnce(1000);

      expect(result.events).toEqual([]);
      expect(mocks.rpc.mock.calls).toEqual([
        ["export_events_v1", { p_after_id: "0", p_limit: 1000, p_report_protocol: "tb2-reports-v1" }],
      ]);
      expect(mocks.from.mock.calls).toEqual([["profiles"]]);
    });

    it("requests the next page after an exact full page and stops on an empty page", async () => {
      mockProfiles();
      mocks.rpc
        .mockResolvedValueOnce({ data: pageOf([1, 2]), error: null })
        .mockResolvedValueOnce({ data: [], error: null });

      const result = await exportOnce(2);

      expect(result.events.map((event) => event.id)).toEqual([1, 2]);
      expect(mocks.rpc.mock.calls).toEqual([
        ["export_events_v1", { p_after_id: "0", p_limit: 2, p_report_protocol: "tb2-reports-v1" }],
        ["export_events_v1", { p_after_id: "2", p_limit: 2, p_report_protocol: "tb2-reports-v1" }],
      ]);
    });

    it("clamps the wire limit to 1000 and pages through a larger caller page size", async () => {
      mockProfiles();
      const fullWirePage = Array.from({ length: 1000 }, (_, index) => ({
        id: index + 1,
        user_id: "user-1",
        instance: "lab",
      }));
      mocks.rpc
        .mockResolvedValueOnce({ data: fullWirePage, error: null })
        .mockResolvedValueOnce({
          data: [{ id: 1001, user_id: "user-1", instance: "lab" }],
          error: null,
        });

      const result = await exportOnce(2500);

      expect(result.events).toHaveLength(1001);
      expect(mocks.rpc.mock.calls).toEqual([
        ["export_events_v1", { p_after_id: "0", p_limit: 1000, p_report_protocol: "tb2-reports-v1" }],
        ["export_events_v1", { p_after_id: "1000", p_limit: 1000, p_report_protocol: "tb2-reports-v1" }],
      ]);
    });

    it("rejects an invalid page size before making any request", async () => {
      mockProfiles();
      for (const pageSize of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        mocks.from.mockClear();
        mocks.rpc.mockClear();
        const error = await rejectionOf(
          account.collectAccountExport(
            dataClient(),
            { id: "user-1" },
            undefined,
            pageSize
          )
        );
        expect(error).toBeInstanceOf(account.AccountError);
        expect((error as Error).message).toBe("Invalid account export page size.");
        expect(mocks.from).not.toHaveBeenCalled();
        expect(mocks.rpc).not.toHaveBeenCalled();
      }
    });

    it("advances a bigint string cursor above 2^53 without changing the exported id", async () => {
      mockProfiles();
      const firstId = "9007199254740993";
      const secondId = "9007199254740995";
      mocks.rpc
        .mockResolvedValueOnce({
          data: [
            { id: firstId, user_id: "user-1", instance: "lab" },
            { id: secondId, user_id: "user-1", instance: "ykipolku" },
          ],
          error: null,
        })
        .mockResolvedValueOnce({ data: [], error: null });

      const result = await exportOnce(2);

      expect(result.events.map((event) => event.id)).toEqual([firstId, secondId]);
      expect(mocks.rpc.mock.calls[1][1]).toEqual({
        p_after_id: secondId,
        p_limit: 2,
        p_report_protocol: "tb2-reports-v1",
      });
    });

    it("rejects a profile response for a different account before reading events", async () => {
      mockProfiles({ ...profile, id: "user-2" });

      const error = await rejectionOf(exportOnce(2));

      expect(error).toBeInstanceOf(account.AccountError);
      expect((error as { code?: string }).code).toBe("export_scope_mismatch");
      expect(mocks.rpc).not.toHaveBeenCalled();
      expect(mocks.from.mock.calls).toEqual([["profiles"]]);
    });

    it("rejects a page containing another account's event without returning partial data", async () => {
      mockProfiles();
      mocks.rpc.mockResolvedValueOnce({
        data: [
          { id: 1, user_id: "user-1", instance: "lab" },
          { id: 2, user_id: "user-2", instance: "lab" },
        ],
        error: null,
      });

      const error = await rejectionOf(exportOnce(2));

      expect(error).toBeInstanceOf(account.AccountError);
      expect((error as { code?: string }).code).toBe("export_scope_mismatch");
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
      expect(mocks.from.mock.calls).toEqual([["profiles"]]);
    });

    it("rejects when the active namespace changes during the profile request", async () => {
      const profileMocks = mockProfiles();
      profileMocks.single.mockImplementationOnce(async () => {
        namespace!.setActiveAccountId("user-2");
        return { data: profile, error: null };
      });

      const error = await rejectionOf(exportOnce(2));

      expect(error).toBeInstanceOf(account.AccountError);
      expect((error as { code?: string }).code).toBe("account_changed");
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

    it("rejects when the active namespace changes while an event page is pending", async () => {
      mockProfiles();
      mocks.rpc.mockImplementationOnce(async () => {
        namespace!.setActiveAccountId("user-2");
        return {
          data: [{ id: 1, user_id: "user-1", instance: "lab" }],
          error: null,
        };
      });

      const error = await rejectionOf(exportOnce(2));

      expect(error).toBeInstanceOf(account.AccountError);
      expect((error as { code?: string }).code).toBe("account_changed");
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
      expect(mocks.from.mock.calls).toEqual([["profiles"]]);
    });

    it("rejects malformed, null, and oversized success pages", async () => {
      const cases: unknown[] = [null, { rows: [] }, pageOf([1, 2, 3])];
      for (const data of cases) {
        mocks.from.mockClear();
        mocks.rpc.mockReset();
        mockProfiles();
        mocks.rpc.mockResolvedValueOnce({ data, error: null });

        const error = await rejectionOf(exportOnce(2));

        expect(error).toBeInstanceOf(account.AccountError);
        expect((error as { code?: string }).code).toBe("invalid_export_page");
        expect(mocks.rpc).toHaveBeenCalledTimes(1);
        expect(mocks.from.mock.calls).toEqual([["profiles"]]);
      }
    });

    it("rejects malformed, negative, and non-integer event ids", async () => {
      const badIds: unknown[] = [
        "-1",
        "1.5",
        "1e3",
        "abc",
        "0",
        "01",
        1.5,
        -1,
        0,
        2 ** 53,
      ];
      for (const badId of badIds) {
        mocks.from.mockClear();
        mocks.rpc.mockReset();
        mockProfiles();
        mocks.rpc.mockResolvedValueOnce({
          data: [{ id: badId, user_id: "user-1", instance: "lab" }],
          error: null,
        });

        const error = await rejectionOf(exportOnce(2));

        expect(error).toBeInstanceOf(account.AccountError);
        expect((error as { code?: string }).code).toBe("invalid_export_cursor");
        expect(mocks.rpc).toHaveBeenCalledTimes(1);
      }
    });

    it("rejects duplicate, non-advancing, and out-of-order event ids", async () => {
      const row = (id: number) => ({ id, user_id: "user-1", instance: "lab" });
      const cases: Array<Array<Array<{ id: number; user_id: string; instance: string }>>> = [
        [[row(1), row(1)]],
        [[row(2), row(1)]],
        [[row(1), row(2)], [row(2), row(3)]],
        [[row(1), row(2)], [row(1), row(3)]],
      ];
      for (const pages of cases) {
        mocks.from.mockClear();
        mocks.rpc.mockReset();
        mockProfiles();
        for (const page of pages) {
          mocks.rpc.mockResolvedValueOnce({ data: page, error: null });
        }

        const error = await rejectionOf(exportOnce(2));

        expect(error).toBeInstanceOf(account.AccountError);
        expect((error as { code?: string }).code).toBe("invalid_export_cursor");
        expect(mocks.rpc).toHaveBeenCalledTimes(pages.length);
      }
    });

    it("turns P4U01 on the first export page into a non-retryable protocol update error", async () => {
      mockProfiles();
      mocks.rpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: "P4U01",
          message: "report sync update required",
          details: "private-detail",
          hint: "private-hint",
        },
      });

      const error = await rejectionOf(exportOnce(2));

      expect(error).toBeInstanceOf(compatibility.ReportUpdateRequiredError);
      const update = error as {
        code: string;
        retryable: boolean;
        reason: string;
        message: string;
      };
      expect(update.code).toBe("report_update_required");
      expect(update.retryable).toBe(false);
      expect(update.reason).toBe("protocol");
      expect(update.message).not.toContain("private-detail");
      expect(update.message).not.toContain("private-hint");
      expect(update.message).not.toContain("report sync update required");
      expect((update as unknown as Record<string, unknown>).details).toBeUndefined();
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
      expect(mocks.from.mock.calls).toEqual([["profiles"]]);
    });

    it("turns PGRST202 on a later export page into a non-retryable server update error", async () => {
      mockProfiles();
      mocks.rpc
        .mockResolvedValueOnce({ data: pageOf([1, 2]), error: null })
        .mockResolvedValueOnce({
          data: null,
          error: {
            code: "PGRST202",
            message: "Could not find the function public.export_events_v1",
            details: "private-detail",
            hint: "private-hint",
          },
        });

      const error = await rejectionOf(exportOnce(2));

      expect(error).toBeInstanceOf(compatibility.ReportUpdateRequiredError);
      const update = error as {
        code: string;
        retryable: boolean;
        reason: string;
        message: string;
      };
      expect(update.code).toBe("report_update_required");
      expect(update.retryable).toBe(false);
      expect(update.reason).toBe("server");
      expect(update.message).not.toContain("private-detail");
      expect(update.message).not.toContain("Could not find");
      expect(mocks.rpc).toHaveBeenCalledTimes(2);
      expect(mocks.from.mock.calls).toEqual([["profiles"]]);
    });

    it("classifies PGRST202 on the first page and P4U01 on a later page the same safe way", async () => {
      const scenarios = [
        { code: "PGRST202", later: false, reason: "server" },
        { code: "P4U01", later: true, reason: "protocol" },
      ] as const;
      for (const scenario of scenarios) {
        mocks.from.mockClear();
        mocks.rpc.mockReset();
        mockProfiles();
        const providerError = {
          code: scenario.code,
          message: "provider message",
          details: "provider details",
          hint: "provider hint",
        };
        if (scenario.later) {
          mocks.rpc
            .mockResolvedValueOnce({ data: pageOf([1, 2]), error: null })
            .mockResolvedValueOnce({ data: null, error: providerError });
        } else {
          mocks.rpc.mockResolvedValueOnce({ data: null, error: providerError });
        }

        const error = await rejectionOf(exportOnce(2));

        expect(error).toBeInstanceOf(compatibility.ReportUpdateRequiredError);
        const update = error as {
          code: string;
          retryable: boolean;
          reason: string;
          message: string;
        };
        expect(update.reason).toBe(scenario.reason);
        expect(update.code).toBe("report_update_required");
        expect(update.retryable).toBe(false);
        expect(update.message).not.toContain("provider message");
        expect(update.message).not.toContain("provider details");
        expect(mocks.rpc).toHaveBeenCalledTimes(scenario.later ? 2 : 1);
        expect(mocks.from.mock.calls).toEqual([["profiles"]]);
      }
    });

    it("keeps ordinary network, auth, validation, and rate-limit failures as ordinary AccountError", async () => {
      const cases = [
        {
          error: { message: "Failed to fetch", name: "AuthRetryableFetchError" },
          retryable: true,
        },
        {
          error: { message: "report sync requires an authenticated user", code: "28000" },
          retryable: false,
        },
        {
          error: { message: "invalid event limit", code: "22023" },
          retryable: false,
        },
        {
          error: { message: "Too many requests", code: "P4290" },
          retryable: false,
        },
      ];
      for (const item of cases) {
        mocks.from.mockClear();
        mocks.rpc.mockReset();
        mockProfiles();
        mocks.rpc.mockResolvedValueOnce({ data: null, error: item.error });

        const error = await rejectionOf(exportOnce(2));

        expect(error).toBeInstanceOf(account.AccountError);
        expect(error).not.toBeInstanceOf(compatibility.ReportUpdateRequiredError);
        expect((error as { retryable?: boolean }).retryable).toBe(item.retryable);
        expect((error as { message?: string }).message).toBe(item.error.message);
        expect(mocks.rpc).toHaveBeenCalledTimes(1);
        expect(mocks.from.mock.calls).toEqual([["profiles"]]);
      }
    });
  });

  it("requires the exact username before deleting and clears local state before local sign-out", async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: "user-1", email: "reader@example.com" }, access_token: "token-" + "user-1" } },
      error: null,
    });
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    mocks.clearDeletedAccountLocalData.mockResolvedValue(undefined);
    mocks.signOut.mockResolvedValue({ error: null });
    const { deleteOwnAccount } = await import("./account");

    await expect(deleteOwnAccount("user-1", "forest_reader", "Forest_Reader"))
      .rejects.toMatchObject({ code: "confirmation_mismatch" });
    expect(mocks.rpc).not.toHaveBeenCalled();

    await expect(deleteOwnAccount("user-1", "forest_reader", "forest_reader"))
      .resolves.toBeUndefined();
    expect(mocks.rpc).toHaveBeenCalledWith("delete_own_account");
    expect(mocks.clearDeletedAccountLocalData).toHaveBeenCalledWith("user-1");
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(mocks.clearDeletedAccountLocalData.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.signOut.mock.invocationCallOrder[0]);
  });
});

describe("signup validation", () => {
  it("requires a valid email, an eight-character password, and a normalized username", async () => {
    const { validateSignUp } = await import("./account");

    expect(validateSignUp("not-email", "short", "Two Words")).toEqual({
      email: "Enter a valid email address.",
      password: "Use at least 8 characters.",
      username: "Use 3–32 lowercase letters, numbers, or underscores.",
    });
    expect(validateSignUp("reader@example.com", "12345678", "reader_2")).toEqual({});
  });
});

describe("D1 closed sign-up", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refuses sign-up before any Supabase call when the product has it closed", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
    vi.resetModules();
    vi.doMock("./product", async (importOriginal) => {
      const actual = await importOriginal<typeof import("./product")>();
      return { ...actual, PRODUCT: { ...actual.PRODUCT, flags: { ...actual.PRODUCT.flags, signUp: false } } };
    });
    mocks.signUp.mockClear();
    const { signUp } = await import("./account");
    await expect(signUp("reader@example.com", "long-pass", "forest_reader")).rejects.toThrow(
      "New accounts are not available yet."
    );
    expect(mocks.signUp).not.toHaveBeenCalled();
    vi.doUnmock("./product");
  });

  it("offers sign-up on YKIPolku", async () => {
    vi.stubEnv("NEXT_PUBLIC_POLKU_PRODUCT", "ykipolku");
    vi.resetModules();
    const { PRODUCT } = await import("./product");
    expect(PRODUCT.flags.signUp).toBe(true);
  });
});

describe("password recovery code take", () => {
  const ORIGIN = "https://polku.example";
  const HISTORY_STATE = { from: "router" };
  let location: { href: string };
  let replaceState: ReturnType<typeof vi.fn>;
  let built: string[];

  function openAt(path: string, removal: "works" | "throws" = "works") {
    location = { href: `${ORIGIN}${path}` };
    replaceState = vi.fn();
    replaceState.mockImplementation((_state: unknown, _unused: string, url: string | URL) => {
      if (removal === "throws") throw new Error("SecurityError");
      location.href = String(url);
    });
    vi.stubGlobal("window", { location, history: { state: HISTORY_STATE, replaceState } });
  }

  beforeEach(() => {
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://ref.supabase.co";
    mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    built = [];
    mocks.createBrowserClient.mockImplementation(() => {
      built.push(location.href);
      return { auth: {} };
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("takes the code before the SDK client is built, keeps the mode, and gives the code once", async () => {
    openAt("/login?mode=resetPassword&code=X");
    const account = await import("./account");
    expect(account.PASSWORD_RECOVERY_CALLBACK).toEqual({ path: "/login", mode: "resetPassword" });

    await account.getAccountClient();

    expect(built).toEqual([`${ORIGIN}/login?mode=resetPassword`]);
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState.mock.calls[0][0]).toBe(HISTORY_STATE);
    expect(replaceState.mock.calls[0][1]).toBe("");
    expect(account.consumeRecoveryCode()).toBe("X");
    expect(account.consumeRecoveryCode()).toBeNull();

    await account.getAccountClient();
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(mocks.createBrowserClient).toHaveBeenCalledTimes(1);
  });

  it.each([
    "/login?code=X",
    "/?code=X",
    "/login?mode=resetPassword",
    "/login?mode=resetPassword&code=",
    "/login?mode=resetRequest&code=X",
    "/account?mode=resetPassword&code=X",
  ])("takes nothing from %s and leaves the address unchanged", async (path) => {
    openAt(path);
    const account = await import("./account");

    await account.getAccountClient();

    expect(location.href).toBe(`${ORIGIN}${path}`);
    expect(built).toEqual([`${ORIGIN}${path}`]);
    expect(replaceState).not.toHaveBeenCalled();
    expect(account.consumeRecoveryCode()).toBeNull();
  });

  it("keeps nothing and does not throw when the address cannot be changed", async () => {
    openAt("/login?mode=resetPassword&code=X", "throws");
    const account = await import("./account");

    await expect(account.getAccountClient()).resolves.toBeDefined();

    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(account.consumeRecoveryCode()).toBeNull();
    expect(built).toEqual([`${ORIGIN}/login?mode=resetPassword&code=X`]);
  });
});

describe("Unconfirmed email", () => {
  beforeEach(() => {
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
    mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("maps unconfirmed, cooldown, rate-limit and connection failures to fixed messages", async () => {
    const { AccountError, friendlyAccountError, isEmailNotConfirmed } = await import("./account");
    const unconfirmed = new AccountError("Email not confirmed", "email_not_confirmed");
    expect(isEmailNotConfirmed(unconfirmed)).toBe(true);
    expect(isEmailNotConfirmed(new Error("Email not confirmed"))).toBe(true);
    expect(isEmailNotConfirmed(new AccountError("Invalid login credentials", "invalid_credentials"))).toBe(false);
    expect(friendlyAccountError(unconfirmed)).toBe(
      "Confirm your email first. Check your inbox and spam folder for the link."
    );
    expect(friendlyAccountError(new AccountError("x", "resend_cooldown"))).toBe(
      "Wait a minute before asking for another email."
    );
    expect(friendlyAccountError(new AccountError("email rate limit exceeded", "over_email_send_rate_limit"))).toBe(
      "Too many attempts. Wait a few minutes, then try again."
    );
    expect(friendlyAccountError(new AccountError("Failed to fetch", undefined, true))).toBe(
      "Could not reach the account service. Check your connection and try again."
    );
    expect(friendlyAccountError(new AccountError("Invalid login credentials", "invalid_credentials"))).toBe(
      "Email or password is incorrect."
    );
  });

  it("keeps the provider code when sign-in is refused for an unconfirmed email", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { name: "AuthApiError", message: "Email not confirmed", code: "email_not_confirmed", status: 400 },
    });
    const { friendlyAccountError, signIn } = await import("./account");
    const failure = await signIn("reader@example.com", "long-pass").catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "email_not_confirmed" });
    expect(friendlyAccountError(failure)).toBe(
      "Confirm your email first. Check your inbox and spam folder for the link."
    );
  });

  it("resends the sign-up confirmation through auth.resend at most once per cooldown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T09:00:00Z"));
    mocks.resend.mockResolvedValue({ data: { user: null, session: null }, error: null });
    const { RESEND_COOLDOWN_MS, resendConfirmation } = await import("./account");
    expect(RESEND_COOLDOWN_MS).toBe(60_000);

    await expect(resendConfirmation(" reader@example.com ")).resolves.toBeUndefined();
    expect(mocks.resend).toHaveBeenCalledWith({ type: "signup", email: "reader@example.com" });
    await expect(resendConfirmation("reader@example.com")).rejects.toMatchObject({ code: "resend_cooldown" });
    vi.setSystemTime(new Date("2026-11-28T09:00:59Z"));
    await expect(resendConfirmation("reader@example.com")).rejects.toMatchObject({ code: "resend_cooldown" });
    expect(mocks.resend).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-11-28T09:01:00Z"));
    await expect(resendConfirmation("reader@example.com")).resolves.toBeUndefined();
    expect(mocks.resend).toHaveBeenCalledTimes(2);
  });

  it("starts the cooldown even when the provider refuses the email", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T09:00:00Z"));
    mocks.resend.mockResolvedValue({
      data: { user: null, session: null },
      error: { name: "AuthApiError", message: "email rate limit exceeded", code: "over_email_send_rate_limit", status: 429 },
    });
    const { friendlyAccountError, resendConfirmation } = await import("./account");
    const failure = await resendConfirmation("reader@example.com").catch((error: unknown) => error);
    expect(friendlyAccountError(failure)).toBe("Too many attempts. Wait a few minutes, then try again.");
    await expect(resendConfirmation("reader@example.com")).rejects.toMatchObject({ code: "resend_cooldown" });
    expect(mocks.resend).toHaveBeenCalledTimes(1);
  });
});

describe("confirmation return addresses", () => {
  beforeEach(() => {
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
    mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["https://app.omalang.com/login?mode=signUp", "https://app.omalang.com/login"],
    ["https://localhost", undefined],
    ["https://127.0.0.1", undefined],
    ["https://app.localhost", undefined],
    ["https://[::1]", undefined],
    ["https://intranet", undefined],
  ])("signs up from %s", async (url, emailRedirectTo) => {
    vi.stubGlobal("window", { location: new URL(url) });
    mocks.signUp.mockResolvedValue({ data: { user: { id: "user-1" }, session: null }, error: null });
    const { signUp } = await import("./account");
    await signUp("reader@example.com", "long-pass", "forest_reader");
    expect(mocks.signUp.mock.calls[0][0].options).toStrictEqual({
      data: { username: "forest_reader" },
      ...(emailRedirectTo ? { emailRedirectTo } : {}),
    });
  });

  it.each([
    ["https://app.ykipolku.com", "https://app.ykipolku.com/login"],
    ["http://localhost:3000", undefined],
    ["https://localhost", undefined],
  ])("resends from %s", async (url, emailRedirectTo) => {
    vi.stubGlobal("window", { location: new URL(url) });
    mocks.resend.mockResolvedValue({ error: null });
    const { resendConfirmation } = await import("./account");
    await resendConfirmation("reader@example.com");
    expect(mocks.resend.mock.calls[0][0]).toStrictEqual({
      type: "signup",
      email: "reader@example.com",
      ...(emailRedirectTo ? { options: { emailRedirectTo } } : {}),
    });
  });
});

describe("bounded Reader fetches", () => {
  it.each([[35000,true],[60001,false],[8001,false],[100,false]] as const)(
    "applies the Reader deadline or prior cancellation at %i ms",async (ms,ok)=>{
      vi.useFakeTimers();
      try {
        vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","https://fixture.invalid");
        vi.spyOn(AbortSignal,"timeout").mockImplementation(delay=>{
          const c=new AbortController();
          setTimeout(()=>c.abort(),delay);
          return c.signal;
        });
        const fetcher=vi.fn((_input:unknown,init:RequestInit)=>new Promise((resolve,reject)=>{
          init.signal!.addEventListener("abort",()=>reject(new Error("cancelled")));
          setTimeout(()=>resolve("ok"),ms);
        }));
        vi.stubGlobal("fetch",fetcher);
        const {supabaseFetch}=await import("./account");
        const controller=new AbortController();
        const path=ms===8001?"library_documents":"rpc/import_reader_text_v1";
        const result=supabaseFetch("https://fixture.invalid/rest/v1/"+path,
          {method:ms===8001?"GET":"POST",signal:controller.signal}).catch(()=>null);
        if(ms===100)controller.abort();
        await vi.advanceTimersByTimeAsync(ms);
        expect(await result).toBe(ok?"ok":null);
        expect(fetcher.mock.calls[0][1]).toMatchObject({cache:"no-store",redirect:"error"});
      } finally {
        vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();
      }
    });
});

describe("#727 G: a sign-out by this browser is told apart", () => {
  it("is said before the session ends, and taken back when that fails", async () => {
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "invented";
    const { signOut } = await import("./account");
    mocks.signOut.mockImplementation(async () => {
      expect(mocks.noteOwnSignOut.mock.calls).toEqual([[undefined]]);
      expect(mocks.finishOwnSignOut).not.toHaveBeenCalled();
      return { error: null };
    });
    await signOut();
    expect(mocks.finishOwnSignOut).toHaveBeenCalledTimes(1);
    expect(mocks.dropOwnSignOut).not.toHaveBeenCalled();
    mocks.signOut.mockResolvedValue({ error: { message: "offline", name: "AuthRetryableFetchError" } });
    await expect(signOut()).rejects.toMatchObject({ retryable: true });
    expect(mocks.dropOwnSignOut).toHaveBeenCalledTimes(1);
    mocks.signOut.mockRejectedValue(new Error("broken"));
    await expect(signOut()).rejects.toThrow("broken");
    expect(mocks.dropOwnSignOut).toHaveBeenCalledTimes(2);
  });
});

it("the private alpha: while its session is stored, only the one question whose it is gets the known answer, once", async () => {
  mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://ref.supabase.co";
  mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  const session = { access_token: "one", refresh_token: "two", user: { id: "user-1" } };
  const reached: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit) => {
    reached.push([init.method, input]);
    return Response.json({ id: "from the service" });
  }));
  const USER = "https://ref.supabase.co/auth/v1/user";
  const answers: unknown[] = [];
  const setSession = vi.fn(async () => {
    const ask = mocks.createBrowserClient.mock.calls[0][2].global.fetch as typeof fetch;
    for (const [method, url] of [["PUT", USER], ["GET", `${USER}?again=1`], ["GET", USER], ["GET", USER]]) {
      answers.push((await (await ask(url, { method, headers: { Authorization: "Bearer one" } })).json()).id);
    }
    return { error: null };
  });
  mocks.createBrowserClient.mockReturnValue({ auth: { setSession } });
  mocks.createClient.mockReturnValue({ auth: { verifyOtp: async () => ({ data: { session }, error: null }) } });
  try {
    const { signInWithAlphaToken } = await import("./account");
    expect(await signInWithAlphaToken("hash", () => true)).toBe(true);
    expect(setSession).toHaveBeenCalledExactlyOnceWith(session);
    expect(answers).toEqual(["from the service", "from the service", "user-1", "from the service"]);
    expect(reached).toEqual([["PUT", USER], ["GET", `${USER}?again=1`], ["GET", USER]]);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("#727 H: verifyAccountPassword", () => {
  const second = {
    signInWithPassword: vi.fn(),
    signOut: vi.fn(),
    _removeSession: vi.fn(),
  };
  const password = "invent" + "ed-pass-727H";

  beforeEach(() => {
    mutableEnv.NEXT_PUBLIC_SUPABASE_URL = "https://ref.supabase.co";
    mutableEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    mocks.createClient.mockReset();
    mocks.createClient.mockReturnValue({ auth: second });
    second.signInWithPassword.mockReset();
    second.signOut.mockReset();
    second.signOut.mockResolvedValue({ error: null });
    second._removeSession.mockReset();
    second._removeSession.mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { onLine: true });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function verify() {
    const { verifyAccountPassword } = await import("./account");
    return verifyAccountPassword("ada@example.test", password, "user-1");
  }

  it("signs in on a second client that stores nothing, confirms the id, and signs it out locally", async () => {
    second.signInWithPassword.mockResolvedValue({
      data: { user: { id: "user-1", email: "ada@example.test" }, session: { access_token: "temp" } },
      error: null,
    });
    await expect(verify()).resolves.toBeUndefined();
    expect(mocks.createClient).toHaveBeenCalledWith(
      "https://ref.supabase.co",
      "anon-key",
      {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { fetch: expect.any(Function) },
      }
    );
    expect(second.signInWithPassword).toHaveBeenCalledWith({ email: "ada@example.test", password });
    expect(second.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(mocks.createBrowserClient).not.toHaveBeenCalled();
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });

  it("refuses a wrong password without a trace and never says the password", async () => {
    second.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { name: "AuthApiError", message: "Invalid login credentials", code: "invalid_credentials", status: 400 },
    });
    const failure = await verify().catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "AccountError", code: "wrong_password" });
    expect(JSON.stringify(failure)).not.toContain(password);
    expect((failure as Error).stack ?? "").not.toContain(password);
    expect(second.signOut).not.toHaveBeenCalled();
    expect(mocks.createBrowserClient).not.toHaveBeenCalled();
  });

  it("refuses an empty password before any client or request", async () => {
    const { verifyAccountPassword } = await import("./account");
    await expect(verifyAccountPassword("ada@example.test", "", "user-1")).rejects.toMatchObject({
      code: "wrong_password",
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(second.signInWithPassword).not.toHaveBeenCalled();
  });

  it("is offline before any client or request when the device is offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    await expect(verify()).rejects.toMatchObject({ code: "offline" });
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(second.signInWithPassword).not.toHaveBeenCalled();
  });

  it("shows the provider's too-many-tries text for its limit, never the wrong-password reason", async () => {
    second.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: {
        name: "AuthApiError",
        message: "Request rate limit reached",
        code: "over_request_rate_limit",
        status: 429,
      },
    });
    const failure = await verify().catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "AccountError",
      code: "rate_limited",
      message: "Too many attempts. Wait a few minutes, then try again.",
    });
    expect((failure as Error).message).not.toBe("That password isn’t right. Nothing was deleted.");
    expect(second.signOut).not.toHaveBeenCalled();
  });

  it("refuses another account's user id for the account shown and signs the second client out", async () => {
    second.signInWithPassword.mockResolvedValue({
      data: { user: { id: "user-2", email: "other@example.test" }, session: { access_token: "temp" } },
      error: null,
    });
    const failure = await verify().catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "AccountError", code: "account_unconfirmed" });
    expect(second.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect((failure as Error).message).not.toContain(password);
  });

  it("answers a provider that does not answer with request_failed, without the password", async () => {
    second.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 },
    });
    const failure = await verify().catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "AccountError",
      code: "request_failed",
      message: "Could not complete that request. Try again.",
    });
    expect(second.signOut).not.toHaveBeenCalled();
    expect(JSON.stringify(failure)).not.toContain(password);
  });

  it("waits on the app's own sign-in backoff after a wrong try, then resets it on success", async () => {
    second.signInWithPassword.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { name: "AuthApiError", message: "Invalid login credentials", code: "invalid_credentials", status: 400 },
    });
    await expect(verify()).rejects.toMatchObject({ code: "wrong_password" });
    const delays: number[] = [];
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...args: unknown[]) => void, ms?: number) => {
      delays.push(ms ?? 0);
      fn();
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);
    second.signInWithPassword.mockResolvedValue({
      data: { user: { id: "user-1", email: "ada@example.test" }, session: { access_token: "temp" } },
      error: null,
    });
    await expect(verify()).resolves.toBeUndefined();
    expect(delays.length).toBe(1);
    expect(delays[0]).toBeGreaterThan(0);
    expect(delays[0]).toBeLessThanOrEqual(500);
    await expect(verify()).resolves.toBeUndefined();
    expect(delays.length).toBe(1);
    timer.mockRestore();
  });


  it.each([
    ["returned error", { error: { message: "logout failed", code: "unexpected_failure", name: "AuthApiError" } }],
    ["thrown error", { throws: new Error("logout broke") }],
  ] as const)("refuses request_failed and drops the temporary session when sign-out has a %s", async (_label, ending) => {
    second.signInWithPassword.mockResolvedValue({
      data: { user: { id: "user-1", email: "ada@example.test" }, session: { access_token: "temp" } },
      error: null,
    });
    if ("error" in ending) second.signOut.mockResolvedValue(ending);
    else second.signOut.mockRejectedValue(ending.throws);
    await expect(verify()).rejects.toMatchObject({
      name: "AccountError",
      code: "request_failed",
      message: "Could not complete that request. Try again.",
    });
    expect(second._removeSession).toHaveBeenCalledTimes(1);
    expect(mocks.createBrowserClient).not.toHaveBeenCalled();
  });

  it.each([
    ["returned error", { error: { message: "logout failed", code: "unexpected_failure", name: "AuthApiError" } }],
    ["thrown error", { throws: new Error("logout broke") }],
  ] as const)("keeps account_unconfirmed and drops the temporary session when another account's id meets a %s sign-out", async (_label, ending) => {
    second.signInWithPassword.mockResolvedValue({
      data: { user: { id: "user-2", email: "other@example.test" }, session: { access_token: "temp" } },
      error: null,
    });
    if ("error" in ending) second.signOut.mockResolvedValue(ending);
    else second.signOut.mockRejectedValue(ending.throws);
    await expect(verify()).rejects.toMatchObject({
      name: "AccountError",
      code: "account_unconfirmed",
    });
    expect(second._removeSession).toHaveBeenCalledTimes(1);
    expect(second.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("never prints the password to the console or stores it while checking, wrong then right", async () => {
    const logs: string[] = [];
    for (const method of ["log", "warn", "error", "info", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((arg) => String(arg)).join(" "));
      });
    }
    const written: string[] = [];
    const store = {
      getItem: () => null,
      setItem: (key: string, value: string) => { written.push(key + "=" + value); },
      removeItem: () => undefined,
    };
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("sessionStorage", store);
    second.signInWithPassword.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { name: "AuthApiError", message: "Invalid login credentials", code: "invalid_credentials", status: 400 },
    });
    await expect(verify()).rejects.toMatchObject({ code: "wrong_password" });
    second.signInWithPassword.mockResolvedValueOnce({
      data: { user: { id: "user-1", email: "ada@example.test" }, session: { access_token: "temp" } },
      error: null,
    });
    await expect(verify()).resolves.toBeUndefined();
    expect(logs.filter((line) => line.includes(password))).toEqual([]);
    expect(written.filter((line) => line.includes(password))).toEqual([]);
    expect(written).toEqual([]);
  });
});
