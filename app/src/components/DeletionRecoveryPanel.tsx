"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import { verifyAccountPassword } from "@/lib/account";
import { alphaEntry, alphaLogoutHref, confirmFreshAlphaLogin } from "@/lib/alphaEntry";
import {
  DELETION_COPY,
  newCodeFirst,
  panelModel,
  type PanelAction,
  type PanelModel,
} from "@/lib/polku1136/deletionCopy";
import type { DeletionRecovery } from "@/lib/polku1136/deletionRecovery";
import styles from "./ForestSettings.module.css";
import lk from "./LakelandSettings.module.css";

const ACTION_LABEL: Record<PanelAction, string> = {
  check: DELETION_COPY.buttonCheck,
  retry: DELETION_COPY.buttonRetry,
  dismiss: DELETION_COPY.buttonDismiss,
  clearNow: DELETION_COPY.buttonClearNow,
};

export interface RecoveryPasswordAsk {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  error: string | null;
  disabled: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}

function passwordFailure(error: unknown): {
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

/** Pure markup: no state, no effects. */
export function DeletionRecoveryPanelView({
  model,
  nextBuild,
  onAction,
  passwordAsk,
  freshFailure = null,
}: {
  model: PanelModel;
  nextBuild: boolean;
  onAction: (action: PanelAction) => void;
  passwordAsk?: RecoveryPasswordAsk;
  /** The private alpha: why "Try again" sent nothing. */
  freshFailure?: { text: string; newCode: boolean } | null;
}) {
  if (!model.visible) return null;

  const c = nextBuild
    ? {
        panel: lk.accountDeletePanel,
        label: lk.accountLabel,
        warning: lk.accountWarning,
        actions: lk.actions,
        button: lk.secondary,
        error: lk.accountError,
        input: lk.accountInput,
      }
    : {
        panel: styles.accountDeletePanel,
        label: styles.accountLabel,
        warning: styles.accountWarning,
        actions: styles.accountConfirmActions,
        button: styles.accountSecondary,
        error: styles.accountError,
        input: styles.accountInput,
      };

  return (
    <div className={c.panel}>
      <p className={c.label}>{model.heading}</p>
      <p role="status" aria-live="polite" className={c.warning}>
        {model.status ?? ""}
      </p>
      {model.hint !== null && <p className={c.label}>{model.hint}</p>}
      {model.notice !== null && (
        <p role="alert" className={c.error}>
          {model.notice}
        </p>
      )}
      {freshFailure !== null && (
        <p role="alert" className={c.error}>
          {freshFailure.text}
        </p>
      )}
      {freshFailure?.newCode && (
        <a id="alpha-new-code" href={alphaLogoutHref("/settings")} className={c.button}>
          {DELETION_COPY.newCode}
        </a>
      )}
      {passwordAsk ? (
        <>
          <label
            htmlFor="delete-recovery-password"
            className={c.label}
          >
            {DELETION_COPY.password}
          </label>
          <input
            id="delete-recovery-password"
            ref={passwordAsk.inputRef}
            type="password"
            autoComplete="current-password"
            autoFocus
            value={passwordAsk.value}
            onChange={(event) => passwordAsk.onChange(event.target.value)}
            className={c.input}
          />
          {passwordAsk.error !== null && (
            <p role="alert" className={c.error}>
              {passwordAsk.error}
            </p>
          )}
          <div className={c.actions}>
            <button
              type="button"
              disabled={
                model.disabled ||
                passwordAsk.disabled ||
                passwordAsk.value.length === 0
              }
              onClick={passwordAsk.onSubmit}
              className={c.button}
            >
              {DELETION_COPY.buttonRetry}
            </button>
            <button
              type="button"
              disabled={model.disabled}
              onClick={passwordAsk.onCancel}
              className={c.button}
            >
              {DELETION_COPY.cancel}
            </button>
          </div>
        </>
      ) : (
        model.actions.length > 0 && (
          <div className={c.actions}>
            {model.actions.map((action) => (
              <button
                key={action}
                type="button"
                disabled={model.disabled}
                onClick={() => onAction(action)}
                className={c.button}
              >
                {ACTION_LABEL[action]}
              </button>
            ))}
          </div>
        )
      )}
    </div>
  );
}

/** Thin wrapper: the controller's snapshot, one auto-check on mount. */
export function DeletionRecoveryPanel({
  recovery,
  signedInAccountId,
  signedInEmail,
}: {
  recovery: DeletionRecovery;
  signedInAccountId: string | null;
  signedInEmail: string | null;
}) {
  const nextBuild = useNextBuild();
  const snapshot = useSyncExternalStore(
    recovery.subscribe,
    recovery.getSnapshot,
    recovery.getSnapshot
  );
  const [askingAccountId, setAskingAccountId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [freshFailure, setFreshFailure] = useState<{ text: string; newCode: boolean } | null>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const attemptRef = useRef(0);
  const currentAccount = useRef({
    id: signedInAccountId,
    email: signedInEmail,
  });
  currentAccount.current = { id: signedInAccountId, email: signedInEmail };
  const model = panelModel(snapshot, signedInAccountId);
  const retryOffered = model.actions.includes("retry");
  const askingPassword =
    askingAccountId !== null &&
    askingAccountId === signedInAccountId &&
    retryOffered;

  useEffect(() => {
    void recovery.load({ autoCheck: true }).catch(() => undefined);
  }, [recovery]);

  useEffect(() => {
    if (!model.visible || !retryOffered) {
      setAskingAccountId(null);
      setPassword("");
      setPasswordError(null);
      setFreshFailure(null);
    }
  }, [model.visible, retryOffered]);

  useEffect(() => {
    attemptRef.current += 1;
    setAskingAccountId(null);
    setPassword("");
    setPasswordError(null);
    setVerifying(false);
    setFreshFailure(null);
  }, [signedInAccountId, signedInEmail]);

  useEffect(
    () => () => {
      attemptRef.current += 1;
    },
    []
  );

  function submitPassword(): void {
    if (
      verifying ||
      signedInAccountId === null ||
      signedInEmail === null ||
      password.length === 0
    ) {
      return;
    }
    const accountId = signedInAccountId;
    const email = signedInEmail;
    const entered = password;
    const attempt = (attemptRef.current += 1);
    setVerifying(true);
    setPasswordError(null);
    void (async () => {
      const stillCurrent = () =>
        attemptRef.current === attempt &&
        currentAccount.current.id === accountId &&
        currentAccount.current.email === email;
      try {
        await verifyAccountPassword(email, entered, accountId);
        if (!stillCurrent()) return;
        setPassword("");
        setPasswordError(null);
        setAskingAccountId(null);
        if (!stillCurrent()) return;
        try {
          await recovery.submit(accountId);
        } catch {
          // The controller keeps its own snapshot and notice.
        }
      } catch (failure) {
        if (!stillCurrent()) return;
        const failed = passwordFailure(failure);
        if (failed.wrongPassword) {
          if (!stillCurrent()) return;
          setPassword("");
          passwordInput.current?.focus();
        }
        if (!stillCurrent()) return;
        setPasswordError(failed.text);
      } finally {
        if (stillCurrent()) setVerifying(false);
      }
    })();
  }

  /** The private alpha: the fresh code is checked at once; no field. */
  async function retryWithFreshLogin(accountId: string, email: string): Promise<void> {
    if (verifying) return;
    const attempt = (attemptRef.current += 1);
    const stillCurrent = () =>
      attemptRef.current === attempt &&
      currentAccount.current.id === accountId &&
      currentAccount.current.email === email;
    setVerifying(true);
    setFreshFailure(null);
    try {
      await confirmFreshAlphaLogin(email);
      // The controller keeps its own snapshot and notice.
      if (stillCurrent()) await recovery.submit(accountId).catch(() => undefined);
    } catch (failure) {
      if (!stillCurrent()) return;
      const newCode = (failure as { code?: unknown } | null)?.code === "old_login";
      setFreshFailure({ text: newCode ? newCodeFirst(email) : passwordFailure(failure).text, newCode });
    } finally {
      if (stillCurrent()) setVerifying(false);
    }
  }

  function onAction(action: PanelAction): void {
    if (action === "retry") {
      if (signedInAccountId === null || signedInEmail === null) return;
      if (alphaEntry()) {
        void retryWithFreshLogin(signedInAccountId, signedInEmail);
        return;
      }
      setPassword("");
      setPasswordError(null);
      setAskingAccountId(signedInAccountId);
      return;
    }
    let task: Promise<unknown> | null = null;
    switch (action) {
      case "check":
        task = recovery.check();
        break;
      case "dismiss":
        attemptRef.current += 1;
        setAskingAccountId(null);
        setPassword("");
        setPasswordError(null);
        setVerifying(false);
        task = recovery.dismiss();
        break;
      case "clearNow":
        attemptRef.current += 1;
        setAskingAccountId(null);
        setPassword("");
        setPasswordError(null);
        setVerifying(false);
        task = recovery.retryCleanup();
        break;
    }
    if (task !== null) void task.catch(() => undefined);
  }

  return (
    <DeletionRecoveryPanelView
      model={model}
      nextBuild={nextBuild}
      onAction={onAction}
      freshFailure={freshFailure}
      passwordAsk={
        askingPassword
          ? {
              value: password,
              onChange: setPassword,
              onSubmit: submitPassword,
              onCancel: () => {
                attemptRef.current += 1;
                setAskingAccountId(null);
                setPassword("");
                setPasswordError(null);
                setVerifying(false);
              },
              error: passwordError,
              disabled: verifying,
              inputRef: passwordInput,
            }
          : undefined
      }
    />
  );
}
