"use client";

import { useState } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import styles from "./ForestSettings.module.css";
import lk from "./LakelandSettings.module.css";

function deletionConfirmationMatches(
  confirmation: string,
  username: string
): boolean {
  return confirmation === username;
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
  onDelete?: (confirmation: string) => void | Promise<void>;
}) {
  const nextBuild = useNextBuild();
  const [busy, setBusy] = useState<"signout" | "export" | "delete" | null>(null);
  const [confirmingDeletion, setConfirmingDeletion] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);

  function runAction(
    action: Exclude<typeof busy, null>,
    task: () => void | Promise<void>
  ) {
    setBusy(action);
    setError(null);
    void Promise.resolve()
      .then(task)
      .catch(() => setError("Could not complete that request. Try again."))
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
            <p className={lk.accountUsername}>
              @{username}
              {isAdmin && (
                <span className={lk.accountBadge}>
                  Admin
                </span>
              )}
            </p>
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
              This permanently deletes your account and synced learning history.
            </p>
            <label
              htmlFor="delete-account-confirmation"
              className={lk.accountLabel}
            >
              Type <span className={lk.dialogWord}>{username}</span> to confirm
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
            <div className={lk.actions}>
              <button
                type="button"
                disabled={
                  busy !== null ||
                  !deletionConfirmationMatches(confirmation, username)
                }
                onClick={() => runAction("delete", () => onDelete(confirmation))}
                className={lk.accountConfirm}
              >
                {busy === "delete" ? "Deleting..." : "Permanently delete"}
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => {
                  setConfirmation("");
                  setConfirmingDeletion(false);
                  setError(null);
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
            This permanently deletes your account and synced learning history.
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
          <div className={styles.accountConfirmActions}>
            <button
              type="button"
              disabled={
                busy !== null ||
                !deletionConfirmationMatches(confirmation, username)
              }
              onClick={() => runAction("delete", () => onDelete(confirmation))}
              className={styles.accountConfirm}
            >
              {busy === "delete" ? "Deleting..." : "Permanently delete"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setConfirmation("");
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
