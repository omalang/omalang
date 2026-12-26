"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { referenceHref, referenceLanguage } from "@/lib/grammarReferenceLinks";
import { LANGUAGE_NAMES } from "@/lib/productConfig";
import { visitorEnabled } from "@/lib/reader/readerAccess";
import { PRODUCT } from "@/lib/product";
import { guestAccessEnabled } from "@/lib/guestAccess";
import {
  accountsConfigured,
  friendlyAccountError,
  isEmailNotConfirmed,
  resendConfirmation,
  signIn,
  signUp,
  validateSignUp,
  type SignUpValidationErrors,
} from "@/lib/account";
import styles from "@/components/ForestUtility.module.css";
import { useNextBuild } from "@/hooks/useNextBuild";
import { goOnWithoutSignIn } from "@/components/AccountLocalStateBoundary";
import lg from "@/components/LakelandLogin.module.css";
import controls from "@/components/LakelandControls.module.css";
import { PasswordInput } from "@/components/PasswordInput";
import { getStoredAudioAutoplay, setStoredAudioAutoplay } from "@/lib/audio/autoplayPreference";
import { speechBuildEnabled, speechOffOnDevice } from "@/lib/audio/browserSpeech";
import { SignUpAudioOffer } from "@/components/SignUpAudioOffer";
import { PasswordRecoveryForm } from "@/components/PasswordRecoveryForm";
import { LegalLinks } from "@/components/LegalLinks";
import { AlphaEntry } from "@/components/AlphaEntry";
import { alphaEntry } from "@/lib/alphaEntry";
import { prefetchLessonOnes } from "@/lib/lessonOne";

/** The privacy and terms links sit under the form in every login state. */
const LAKELAND_LEGAL = "flex flex-wrap justify-center gap-x-2";
const FOREST_LEGAL = "flex flex-wrap justify-center gap-x-4";

function GrammarReferenceLinks({ className }: { className: string }) {
  return PRODUCT.languageAllowlist.map((raw) => {
    const code = referenceLanguage(raw);
    const href = code && referenceHref(code);
    return code && href ? (
      <a key={code} className={className} href={href}>{LANGUAGE_NAMES[code]} grammar reference</a>
    ) : null;
  });
}

type AuthMode = "signIn" | "signUp";
/** Password recovery views live at /login. The query only picks a view
 *  and grants nothing: the new-password view asks the account SDK for a session. */
type LoginMode = AuthMode | "resetRequest" | "resetPassword";

export function accountLoginModeFromSearch(
  search: string,
  signUpOpen: boolean = PRODUCT.flags.signUp
): LoginMode {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  const requested = new URLSearchParams(raw).get("mode");
  if (requested === "resetRequest" || requested === "resetPassword") return requested;
  if (!signUpOpen) return "signIn";
  return requested === "signUp" ? "signUp" : "signIn";
}

/** The first render opens no recovery view (the server rendered sign-in);
 *  the mount effect below switches to it, so hydration matches. */
function readAccountLoginMode(): AuthMode {
  if (typeof window === "undefined") return "signIn";
  return accountLoginModeFromSearch(window.location.search) === "signUp" ? "signUp" : "signIn";
}

// Add providers here after enabling each provider in the Supabase dashboard.
const oauthProviders: readonly { id: string; label: string }[] = [];

function AccountLoginPage() {
  const [mode, setMode] = useState<LoginMode>(readAccountLoginMode);
  useEffect(() => {
    setMode(accountLoginModeFromSearch(window.location.search));
    let off = false;
    try { off = speechOffOnDevice(window.localStorage); } catch { /* storage blocked: not off */ }
    setAudioOffer(speechBuildEnabled() && !off);
    setAutoplayAudio(getStoredAudioAutoplay());
  }, []);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [errors, setErrors] = useState<SignUpValidationErrors>({});
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState("");
  const [audioOffer, setAudioOffer] = useState(false);
  const [autoplayAudio, setAutoplayAudio] = useState(false);
  const router = useRouter();
  const nextBuild = useNextBuild();
  const fieldIds = useId();
  const passwordId = `${fieldIds}-password`;
  const passwordErrorId = `${fieldIds}-password-error`;

  const signUpOpen = PRODUCT.flags.signUp;

  function changeMode(next: LoginMode) {
    if (next === "signUp" && !signUpOpen) return;
    setMode(next);
    setErrors({});
    setFormError("");
    setNotice("");
    setUnconfirmedEmail("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError("");
    setNotice("");
    setUnconfirmedEmail("");
    if (mode === "signUp") {
      const nextErrors = validateSignUp(email, password, username);
      setErrors(nextErrors);
      if (Object.keys(nextErrors).length > 0) return;
    } else {
      const nextErrors: SignUpValidationErrors = {};
      if (!email.trim()) nextErrors.email = "Enter your email address.";
      if (!password) nextErrors.password = "Enter your password.";
      setErrors(nextErrors);
      if (Object.keys(nextErrors).length > 0) return;
    }

    if (mode === "signUp" && !signUpOpen) {
      setFormError("New accounts are not available yet. Sign in with an existing account.");
      return;
    }

    setBusy(true);
    try {
      if (mode === "signUp") {
        const result = await signUp(email, password, username);
        if (audioOffer) setStoredAudioAutoplay(autoplayAudio);
        if (!result.session) {
          setNotice("Check your email to confirm your account, then sign in.");
          return;
        }
      } else {
        await signIn(email, password);
      }
      router.replace("/");
      router.refresh();
    } catch (error) {
      if (mode === "signIn" && isEmailNotConfirmed(error)) setUnconfirmedEmail(email.trim());
      setFormError(friendlyAccountError(error));
    } finally {
      setBusy(false);
    }
  }

  // Send the confirmation email again, only to the address whose
  // sign-in was just refused as unconfirmed.
  async function resendConfirmationEmail() {
    if (!unconfirmedEmail || busy) return;
    setFormError("");
    setNotice("");
    setBusy(true);
    try {
      await resendConfirmation(unconfirmedEmail);
      setNotice("A new confirmation link is on its way. Check your inbox and spam folder.");
    } catch (error) {
      setFormError(friendlyAccountError(error));
    } finally {
      setBusy(false);
    }
  }

  // Password recovery: one shared form in either look.
  if (mode === "resetRequest" || mode === "resetPassword") {
    return (
      <PasswordRecoveryForm
        step={mode === "resetRequest" ? "request" : "update"}
        look={nextBuild ? "lakeland" : "forest"}
        initialEmail={email}
        onBack={() => changeMode("signIn")}
        onRequestNew={() => changeMode("resetRequest")}
        onContinue={() => {
          router.replace("/");
          router.refresh();
        }}
      />
    );
  }

  // The Lakeland look (next build): a threshold on the canvas with no card;
  // the same form, fields, checks, messages and way out.
  if (nextBuild) {
    return (
      <main className={lg.page} data-lk-screen="login">
        <div className={lg.column}>
          <form onSubmit={submit} className={lg.form}>
            <h1 className={lg.title}>{PRODUCT.displayName}</h1>

            {signUpOpen && (
            <div
              className={controls.segmented}
              role="tablist"
              aria-label="Account access"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === "signIn"}
                onClick={() => changeMode("signIn")}
                className={`${controls.segment} ${controls.segmentWide}`}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "signUp"}
                onClick={() => changeMode("signUp")}
                className={`${controls.segment} ${controls.segmentWide}`}
              >
                Create account
              </button>
            </div>
            )}

            <div className={lg.fields}>
              <label className={lg.field}>
                <span className={lg.fieldLabel}>Email</span>
                <input
                  type="email"
                  autoComplete="email"
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  aria-invalid={Boolean(errors.email)}
                  className={lg.input}
                />
                {errors.email && (
                  <span className={lg.fieldError}>{errors.email}</span>
                )}
              </label>

              {mode === "signUp" && (
                <label className={lg.field}>
                  <span className={lg.fieldLabel}>Username</span>
                  <input
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value.toLowerCase())}
                    placeholder="forest_reader"
                    aria-invalid={Boolean(errors.username)}
                    className={lg.input}
                  />
                  {errors.username && (
                    <span className={lg.fieldError}>{errors.username}</span>
                  )}
                </label>
              )}

              <div className={lg.field}>
                <label htmlFor={passwordId} className={lg.fieldLabel}>Password</label>
                <PasswordInput
                  id={passwordId}
                  autoComplete={mode === "signUp" ? "new-password" : "current-password"}
                  value={password}
                  onChange={setPassword}
                  placeholder={mode === "signUp" ? "8 characters minimum" : "Password"}
                  invalid={Boolean(errors.password)}
                  describedBy={errors.password ? passwordErrorId : undefined}
                  inputClassName={lg.input}
                />
                {errors.password && (
                  <span id={passwordErrorId} className={lg.fieldError}>{errors.password}</span>
                )}
              </div>
              {mode === "signUp" && audioOffer && <SignUpAudioOffer checked={autoplayAudio} onChange={setAutoplayAudio} className={lg.check} />}
            </div>

            <button
              type="submit"
              disabled={busy}
              className={lg.primary}
            >
              {busy ? "Working…" : mode === "signUp" ? "Create account" : "Sign in"}
            </button>

            {mode === "signIn" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => changeMode("resetRequest")}
                className={lg.quiet}
              >
                Forgot password?
              </button>
            )}

            {formError && (
              <p role="alert" className={lg.formError}>
                {formError}
              </p>
            )}
            {notice && (
              <p role="status" className={lg.formNotice}>
                {notice}
              </p>
            )}
            {mode === "signIn" && unconfirmedEmail && (
              <button
                type="button"
                disabled={busy}
                onClick={resendConfirmationEmail}
                className={lg.quiet}
              >
                Resend confirmation email
              </button>
            )}

            {oauthProviders.map((provider) => (
              <button key={provider.id} type="button" className={lg.secondary}>
                Continue with {provider.label}
              </button>
            ))}
          </form>
          {guestAccessEnabled() ? (
            <Link href="/" className={lg.quiet} onClick={goOnWithoutSignIn}>
              Continue without signing in
            </Link>
          ) : null}
          {mode === "signIn" && visitorEnabled(accountsConfigured()) && (
            <Link href="/reader/library" prefetch={false} className={lg.quiet}>Read public texts</Link>
          )}
          <GrammarReferenceLinks className={lg.quiet} />
          <LegalLinks className={LAKELAND_LEGAL} linkClassName={lg.quiet} />
        </div>
      </main>
    );
  }

  const fieldClass = styles.input;

  return (
    <main className={[styles.page, styles.loginPage].join(" ")}>
      <div aria-hidden className={styles.loginGlow} />
      <form
        onSubmit={submit}
        className={[styles.accountCard, styles.form].join(" ")}
      >
        <div className={styles.loginHeader}>
          <h1 className={styles.pageTitle}>{PRODUCT.displayName}</h1>
        </div>

        {signUpOpen && (
        <div
          className={styles.tabList}
          role="tablist"
          aria-label="Account access"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "signIn"}
            onClick={() => changeMode("signIn")}
            className={[styles.tab, mode === "signIn" ? styles.tabActive : ""].join(" ")}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "signUp"}
            onClick={() => changeMode("signUp")}
            className={[styles.tab, mode === "signUp" ? styles.tabActive : ""].join(" ")}
          >
            Create account
          </button>
        </div>
        )}

        <div className={styles.form}>
          <label className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>Email</span>
            <input
              type="email"
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              aria-invalid={Boolean(errors.email)}
              className={fieldClass}
            />
            {errors.email && (
              <span className={styles.fieldError}>{errors.email}</span>
            )}
          </label>

          {mode === "signUp" && (
            <label className={styles.fieldGroup}>
              <span className={styles.fieldLabel}>Username</span>
              <input
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase())}
                placeholder="forest_reader"
                aria-invalid={Boolean(errors.username)}
                className={fieldClass}
              />
              {errors.username && (
                <span className={styles.fieldError}>{errors.username}</span>
              )}
            </label>
          )}

          <div className={styles.fieldGroup}>
            <label htmlFor={passwordId} className={styles.fieldLabel}>Password</label>
            <PasswordInput
              id={passwordId}
              autoComplete={mode === "signUp" ? "new-password" : "current-password"}
              value={password}
              onChange={setPassword}
              placeholder={mode === "signUp" ? "8 characters minimum" : "Password"}
              invalid={Boolean(errors.password)}
              describedBy={errors.password ? passwordErrorId : undefined}
              inputClassName={fieldClass}
            />
            {errors.password && (
              <span id={passwordErrorId} className={styles.fieldError}>{errors.password}</span>
            )}
          </div>
          {mode === "signUp" && audioOffer && <SignUpAudioOffer checked={autoplayAudio} onChange={setAutoplayAudio} className="flex min-h-[44px] items-center gap-3 text-sm font-bold text-(--color-text)" inputClassName="h-5 w-5" />}
        </div>

        <button
          type="submit"
          disabled={busy}
          className={styles.primaryButton}
        >
          {busy ? "Working…" : mode === "signUp" ? "Create account" : "Sign in"}
        </button>

        {mode === "signIn" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => changeMode("resetRequest")}
            className={styles.guestContinue}
          >
            Forgot password?
          </button>
        )}

        {formError && (
          <p role="alert" className={styles.formError}>
            {formError}
          </p>
        )}
        {notice && (
          <p role="status" className={styles.formNotice}>
            {notice}
          </p>
        )}
        {mode === "signIn" && unconfirmedEmail && (
          <button
            type="button"
            disabled={busy}
            onClick={resendConfirmationEmail}
            className={styles.guestContinue}
          >
            Resend confirmation email
          </button>
        )}

        {oauthProviders.map((provider) => (
          <button key={provider.id} type="button">
            Continue with {provider.label}
          </button>
        ))}
      </form>
      {guestAccessEnabled() ? (
        <Link href="/" className={styles.guestContinue} onClick={goOnWithoutSignIn}>
          Continue without signing in
        </Link>
      ) : null}
      {mode === "signIn" && visitorEnabled(accountsConfigured()) && (
        <Link href="/reader/library" prefetch={false} className={styles.guestContinue}>Read public texts</Link>
      )}
      <GrammarReferenceLinks className={styles.guestContinue} />
      <LegalLinks className={FOREST_LEGAL} linkClassName={styles.guestContinue} />
    </main>
  );
}

/** Without accounts there is no sign-in; production serves 503 first. */
function SignInUnavailable() {
  const nextBuild = useNextBuild();
  if (nextBuild) {
    return (
      <main className={lg.page} data-lk-screen="login">
        <div className={lg.column}>
          <section className={lg.form}>
            <h1 className={lg.title}>{PRODUCT.displayName}</h1>
            <p className={lg.text}>Sign-in is not configured on this deployment.</p>
          </section>
          <GrammarReferenceLinks className={lg.quiet} />
          <LegalLinks className={LAKELAND_LEGAL} linkClassName={lg.quiet} />
        </div>
      </main>
    );
  }
  return (
    <main className={[styles.page, styles.loginPage].join(" ")}>
      <section className={[styles.accountCard, styles.form].join(" ")}>
        <h1 className={styles.pageTitle}>{PRODUCT.displayName}</h1>
        <p>Sign-in is not configured on this deployment.</p>
      </section>
      <GrammarReferenceLinks className={styles.guestContinue} />
      <LegalLinks className={FOREST_LEGAL} linkClassName={styles.guestContinue} />
    </main>
  );
}

/** The private alpha: one tap instead of the form, with only the legal links below it. */
function AlphaLoginPage() {
  useEffect(() => {
    void prefetchLessonOnes();
  }, []);
  return (
    <main className={lg.page} data-lk-screen="login">
      <div className={lg.column}>
        <AlphaEntry />
        <LegalLinks className={LAKELAND_LEGAL} linkClassName={lg.quiet} />
      </div>
    </main>
  );
}

export default function LoginPage() {
  if (accountsConfigured() && alphaEntry()) return <AlphaLoginPage />;
  return accountsConfigured() ? <AccountLoginPage /> : <SignInUnavailable />;
}
