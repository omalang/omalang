"use client";

import { useRef, useState } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import { alphaEntry, alphaLogoutHref } from "@/lib/alphaEntry";
import { DELETION_COPY, newCodeFirst } from "@/lib/polku1136/deletionCopy";
import styles from "./ForestSettings.module.css";
import lk from "./LakelandSettings.module.css";

function deletionConfirmationMatches(
  confirmation: string,
  username: string
): boolean {
  return confirmation === username;
}

function deletionFailure(error: unknown): {
  text: string;
  wrongPassword: boolean;
} {
  const record =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown; message?: unknown })
      : null;
  if (record?.code === "wrong_password") {
    return { text: DELETION_COPY.wrongPassword, wrongPassword: true };
  }
  if (record?.code === "offline") {
    return { text: DELETION_COPY.offlineSubmit, wrongPassword: false };
  }
  if (record?.code === "account_unconfirmed") {
    return { text: DELETION_COPY.accountUnconfirmed, wrongPassword: false };
  }
  if (record?.code === "rate_limited" && typeof record.message === "string") {
    return { text: record.message, wrongPassword: false };
  }
  return { text: DELETION_COPY.requestFailed, wrongPassword: false };
}

export function AccountSettingsRow({
  email,
  username,
  isAdmin = false,
  onSignOut,
  onExport,
  onDelete,
}: {
  email: string;
  username: string;
  isAdmin?: boolean;
  onSignOut: () => void | Promise<void>;
  onExport?: () => void | Promise<void>;
  onDelete?: (confirmation: string, password: string) => void | Promise<void>;
}) {
  const nextBuild = useNextBuild();
  const [busy, setBusy] = useState<"signout" | "export" | "delete" | null>(null);
  const [confirmingDeletion, setConfirmingDeletion] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [newCodeNeeded, setNewCodeNeeded] = useState(false);
  // The private alpha: no username and no password; the address is typed, and a fresh code is needed.
  const alpha = alphaEntry();
  const toType = alpha ? email : username;
  const typed = alpha
    ? confirmation.trim().toLowerCase() === email.toLowerCase()
    : deletionConfirmationMatches(confirmation, username);
  const passwordInput = useRef<HTMLInputElement>(null);

  function runAction(
    action: Exclude<typeof busy, null>,
    task: () => void | Promise<void>
  ) {
    setBusy(action);
    setError(null);
    setNewCodeNeeded(false);
    void Promise.resolve()
      .then(task)
      .catch((failure) => {
        if (action !== "delete") {
          setError(DELETION_COPY.requestFailed);
          return;
        }
        if ((failure as { code?: unknown } | null)?.code === "old_login") {
          setError(newCodeFirst(email));
          setNewCodeNeeded(true);
          return;
        }
        const failed = deletionFailure(failure);
        setError(failed.text);
        if (failed.wrongPassword) {
          setPassword("");
          passwordInput.current?.focus();
        }
      })
      .finally(() => setBusy(null));
  }

  // The Lakeland look (next build): the account as a block of the Lakeland
  // Settings, the same actions and the same deletion steps.
  if (nextBuild) {
    return (
      <div className={lk.account}>
        <div className={lk.accountHead}>
          <div className={lk.accountIdentity}>
            <p className={lk.accountEmail}>{email}</p>
            {(!alpha || isAdmin) && (
              <p className={lk.accountUsername}>
                {!alpha && <>@{username}</>}
                {isAdmin && (
                  <span className={lk.accountBadge}>
                    Admin
                  </span>
                )}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runAction("signout", onSignOut)}
            className={lk.secondary}
          >
            {busy === "signout" ? "Signing out..." : "Sign out"}
          </button>
        </div>

        {(onExport || onDelete) && (
          <div className={lk.actions}>
            {onExport && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => runAction("export", onExport)}
                className={lk.secondary}
              >
                {busy === "export" ? "Exporting..." : "Export my data"}
              </button>
            )}
            {onDelete && !confirmingDeletion && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => {
                  setPassword("");
                  setError(null);
                  setConfirmingDeletion(true);
                }}
                className={`${lk.textAction} ${lk.dangerText}`}
              >
                Delete account
              </button>
            )}
          </div>
        )}

        {onDelete && confirmingDeletion && (
          <div className={lk.accountDeletePanel}>
            <p className={lk.accountWarning}>
              {DELETION_COPY.deleteWarning}
            </p>
            <label
              htmlFor="delete-account-confirmation"
              className={lk.accountLabel}
            >
              Type <span className={lk.dialogWord}>{toType}</span> to confirm
            </label>
            <input
              id="delete-account-confirmation"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              className={lk.accountInput}
            />
            {!alpha && (
              <>
                <label
                  htmlFor="delete-account-password"
                  className={lk.accountLabel}
                >
                  {DELETION_COPY.password}
                </label>
                <input
                  id="delete-account-password"
                  ref={passwordInput}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className={lk.accountInput}
                />
              </>
            )}
            <div className={lk.actions}>
              <button
                type="button"
                disabled={
                  busy !== null ||
                  !typed ||
                  (!alpha && password.length === 0)
                }
                onClick={() =>
                  runAction("delete", async () => {
                    await onDelete(alpha ? toType : confirmation, password);
                    setPassword("");
                  })
                }
                className={lk.accountConfirm}
              >
                {busy === "delete" ? "Deleting..." : "Permanently delete"}
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => {
                  setConfirmation("");
                  setPassword("");
                  setConfirmingDeletion(false);
                  setError(null);
                  setNewCodeNeeded(false);
                }}
                className={lk.secondary}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className={lk.accountError}>
            {error}
          </p>
        )}
        {alpha && newCodeNeeded && (
          <a id="alpha-new-code" href={alphaLogoutHref("/settings")} className={lk.secondary}>
            {DELETION_COPY.newCode}
          </a>
        )}
      </div>
    );
  }

  return (
    <div className={styles.accountPanel}>
      <div className={styles.accountHeader}>
        <div className={styles.accountIdentity}>
          <p className={styles.accountEmail}>{email}</p>
          <p className={styles.accountUsername}>
            @{username}
            {isAdmin && (
              <span className={styles.accountBadge}>
                Admin
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => runAction("signout", onSignOut)}
          className={styles.accountSignOut}
        >
          {busy === "signout" ? "Signing out..." : "Sign out"}
        </button>
      </div>

      {(onExport || onDelete) && (
        <div className={styles.accountActions}>
          {onExport && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => runAction("export", onExport)}
              className={styles.accountSecondary}
            >
              {busy === "export" ? "Exporting..." : "Export my data"}
            </button>
          )}
          {onDelete && !confirmingDeletion && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setPassword("");
                setError(null);
                setConfirmingDeletion(true);
              }}
              className={styles.accountDelete}
            >
              Delete account
            </button>
          )}
        </div>
      )}

      {onDelete && confirmingDeletion && (
        <div className={styles.accountDeletePanel}>
          <p className={styles.accountWarning}>
            {DELETION_COPY.deleteWarning}
          </p>
          <label
            htmlFor="delete-account-confirmation"
            className={styles.accountLabel}
          >
            Type <span className="font-extrabold text-(--color-text)">{username}</span> to confirm
          </label>
          <input
            id="delete-account-confirmation"
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            className={styles.accountInput}
          />
          <label
            htmlFor="delete-account-password"
            className={styles.accountLabel}
          >
            {DELETION_COPY.password}
          </label>
          <input
            id="delete-account-password"
            ref={passwordInput}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className={styles.accountInput}
          />
          <div className={styles.accountConfirmActions}>
            <button
              type="button"
              disabled={
                busy !== null ||
                !deletionConfirmationMatches(confirmation, username) ||
                password.length === 0
              }
              onClick={() =>
                runAction("delete", async () => {
                  await onDelete(confirmation, password);
                  setPassword("");
                })
              }
              className={styles.accountConfirm}
            >
              {busy === "delete" ? "Deleting..." : "Permanently delete"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setConfirmation("");
                setPassword("");
                setConfirmingDeletion(false);
                setError(null);
              }}
              className={styles.accountSecondary}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className={styles.accountError}>
          {error}
        </p>
      )}
    </div>
  );
}
