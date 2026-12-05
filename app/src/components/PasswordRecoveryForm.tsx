"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import styles from "@/components/ForestUtility.module.css";
import lg from "@/components/LakelandLogin.module.css";
import { PasswordInput } from "@/components/PasswordInput";
import {
  INVALID_EMAIL_MESSAGE,
  passwordRecoveryErrorMessage,
  recoverySnapshot,
  requestPasswordReset,
  saveRecoveredPassword,
  startRecovery,
  subscribeRecovery,
  validRecoveryEmail,
  validateNewPassword,
  type NewPasswordErrors,
  type RecoveryFinalPhase,
} from "@/lib/passwordRecovery";

export type RecoveryLook = "lakeland" | "forest";

// Password recovery (AC3) in both current looks, drawn with each look's
// existing sign-in classes; no new CSS.
const SKIN = {
  lakeland: {
    form: lg.form,
    title: lg.title,
    text: lg.text,
    fields: lg.fields,
    field: lg.field,
    label: lg.fieldLabel,
    input: lg.input,
    fieldError: lg.fieldError,
    primary: lg.primary,
    formError: lg.formError,
    notice: lg.formNotice,
    link: lg.quiet,
  },
  forest: {
    form: [styles.accountCard, styles.form].join(" "),
    title: styles.pageTitle,
    text: undefined,
    fields: styles.form,
    field: styles.fieldGroup,
    label: styles.fieldLabel,
    input: styles.input,
    fieldError: styles.fieldError,
    primary: styles.primaryButton,
    formError: styles.formError,
    notice: styles.formNotice,
    link: styles.guestContinue,
  },
};

function Shell({ look, children }: { look: RecoveryLook; children: ReactNode }) {
  return look === "lakeland" ? (
    <main className={lg.page} data-lk-screen="login">
      <div className={lg.column}>{children}</div>
    </main>
  ) : (
    <main className={[styles.page, styles.loginPage].join(" ")}>
      <div aria-hidden className={styles.loginGlow} />
      {children}
    </main>
  );
}

export function ResetRequestView({
  look,
  initialEmail = "",
  onBack,
}: {
  look: RecoveryLook;
  initialEmail?: string;
  onBack: () => void;
}) {
  const s = SKIN[look];
  const [email, setEmail] = useState(initialEmail);
  const [emailError, setEmailError] = useState("");
  const [formError, setFormError] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const alive = useRef(true);
  const emailErrorId = `${useId()}-email-error`;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current) return;
    setFormError("");
    const address = email.trim();
    if (!validRecoveryEmail(address)) {
      setEmailError(INVALID_EMAIL_MESSAGE);
      return;
    }
    setEmailError("");
    busyRef.current = true;
    setBusy(true);
    try {
      await requestPasswordReset(address);
      if (alive.current) setSentTo(address);
    } catch (error) {
      if (alive.current) setFormError(passwordRecoveryErrorMessage(error, "request"));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <Shell look={look}>
        <section className={s.form}>
          <h1 className={s.title}>Check your email</h1>
          <p role="status" className={s.notice}>
            If an account uses {sentTo}, you will get an email with a link to choose a new password.
          </p>
          <p className={s.text}>
            Open the link in this browser on this device. Nothing after a few minutes? Check your spam
            folder and the address above, then try again.
          </p>
          <button type="button" className={s.primary} onClick={() => setSentTo("")}>
            Change email or try again
          </button>
          <button type="button" className={s.link} onClick={onBack}>
            Back to sign in
          </button>
        </section>
      </Shell>
    );
  }

  return (
    <Shell look={look}>
      <form onSubmit={submit} noValidate className={s.form}>
        <h1 className={s.title}>Reset your password</h1>
        <p className={s.text}>
          Enter the email address you sign in with and we will send a link for choosing a new password.
        </p>
        <div className={s.fields}>
          <label className={s.field}>
            <span className={s.label}>Email</span>
            <input
              type="email"
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              aria-invalid={Boolean(emailError)}
              aria-describedby={emailError ? emailErrorId : undefined}
              className={s.input}
            />
            {emailError && (
              <span id={emailErrorId} className={s.fieldError}>{emailError}</span>
            )}
          </label>
        </div>
        <button type="submit" disabled={busy} className={s.primary}>
          {busy ? "Working…" : "Send reset link"}
        </button>
        {formError && (
          <p role="alert" className={s.formError}>{formError}</p>
        )}
        <button type="button" className={s.link} onClick={onBack}>
          Back to sign in
        </button>
      </form>
    </Shell>
  );
}

const BLOCKED: Record<Exclude<RecoveryFinalPhase, "done">, string> = {
  invalid:
    "This reset link is invalid, has expired, or was opened in a different browser. Request a new link and open it in this browser.",
  failed: "We could not check your reset link. Check your connection, then request a new link.",
  unavailable: "Password reset is not available on this deployment.",
  lost: "Your reset session ended before a new password was saved. Request a new link to try again.",
  lostWhileSaving:
    "Your reset session ended while your new password was being saved, so it may have been saved. Try signing in with it; if that does not work, request a new link.",
};

export function NewPasswordView({
  look,
  onBack,
  onRequestNew,
  onContinue,
}: {
  look: RecoveryLook;
  onBack: () => void;
  onRequestNew: () => void;
  onContinue: () => void;
}) {
  const s = SKIN[look];
  // The recovery module owns the phase; this view shows it and keeps only what
  // the person typed. A remounted view reads the same recovery.
  const { phase, message } = useSyncExternalStore(subscribeRecovery, recoverySnapshot, recoverySnapshot);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [errors, setErrors] = useState<NewPasswordErrors>({});
  const ids = useId();
  const passwordId = `${ids}-new-password`;
  const confirmId = `${ids}-confirm-password`;
  const formOpen = phase === "ready" || phase === "saving";

  useEffect(() => {
    void startRecovery();
  }, []);

  useEffect(() => {
    if (formOpen) return;
    setPassword("");
    setConfirmation("");
  }, [formOpen]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (recoverySnapshot().phase !== "ready") return;
    const nextErrors = validateNewPassword(password, confirmation);
    setErrors(nextErrors);
    if (nextErrors.password || nextErrors.confirmation) return;
    await saveRecoveredPassword(password);
  }

  if (phase !== "ready" && phase !== "saving") {
    const calm = phase === "checking" || phase === "done";
    const text =
      phase === "checking"
        ? "Checking your reset link…"
        : phase === "done"
          ? "Your new password is saved. Use it the next time you sign in."
          : BLOCKED[phase];
    return (
      <Shell look={look}>
        <section className={s.form}>
          <h1 className={s.title}>{phase === "done" ? "Password changed" : "Choose a new password"}</h1>
          <p role={calm ? "status" : "alert"} className={calm ? s.notice : s.formError}>{text}</p>
          {phase === "done" && (
            <button type="button" className={s.primary} onClick={onContinue}>Continue</button>
          )}
          {(phase === "invalid" || phase === "failed" || phase === "lost" || phase === "lostWhileSaving") && (
            <button type="button" className={s.primary} onClick={onRequestNew}>Request a new link</button>
          )}
          {phase !== "done" && (
            <button type="button" className={s.link} onClick={onBack}>Back to sign in</button>
          )}
        </section>
      </Shell>
    );
  }

  const busy = phase === "saving";
  return (
    <Shell look={look}>
      <form onSubmit={submit} noValidate className={s.form}>
        <h1 className={s.title}>Choose a new password</h1>
        <p className={s.text}>Your new password needs 8 or more characters.</p>
        <div className={s.fields}>
          <div className={s.field}>
            <label htmlFor={passwordId} className={s.label}>New password</label>
            <PasswordInput
              id={passwordId}
              autoComplete="new-password"
              value={password}
              onChange={setPassword}
              placeholder="8 characters minimum"
              invalid={Boolean(errors.password)}
              describedBy={errors.password ? `${passwordId}-error` : undefined}
              inputClassName={s.input}
            />
            {errors.password && (
              <span id={`${passwordId}-error`} className={s.fieldError}>{errors.password}</span>
            )}
          </div>
          <div className={s.field}>
            <label htmlFor={confirmId} className={s.label}>Confirm new password</label>
            <PasswordInput
              id={confirmId}
              autoComplete="new-password"
              value={confirmation}
              onChange={setConfirmation}
              placeholder="Type it again"
              invalid={Boolean(errors.confirmation)}
              describedBy={errors.confirmation ? `${confirmId}-error` : undefined}
              inputClassName={s.input}
            />
            {errors.confirmation && (
              <span id={`${confirmId}-error`} className={s.fieldError}>{errors.confirmation}</span>
            )}
          </div>
        </div>
        <button type="submit" disabled={busy} className={s.primary}>
          {busy ? "Saving…" : "Save new password"}
        </button>
        {message && (
          <p role="alert" className={s.formError}>{message}</p>
        )}
        <button type="button" className={s.link} onClick={onBack}>
          Back to sign in
        </button>
      </form>
    </Shell>
  );
}

/** One recovery form for both looks: the email request or the new password. */
export function PasswordRecoveryForm({
  step,
  look,
  initialEmail,
  onBack,
  onRequestNew,
  onContinue,
}: {
  step: "request" | "update";
  look: RecoveryLook;
  initialEmail?: string;
  onBack: () => void;
  onRequestNew: () => void;
  onContinue: () => void;
}) {
  return step === "request" ? (
    <ResetRequestView look={look} initialEmail={initialEmail} onBack={onBack} />
  ) : (
    <NewPasswordView look={look} onBack={onBack} onRequestNew={onRequestNew} onContinue={onContinue} />
  );
}
