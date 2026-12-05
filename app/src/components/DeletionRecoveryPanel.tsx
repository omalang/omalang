"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import {
  DELETION_COPY,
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

/** Pure markup: no state, no effects. */
export function DeletionRecoveryPanelView({
  model,
  nextBuild,
  onAction,
}: {
  model: PanelModel;
  nextBuild: boolean;
  onAction: (action: PanelAction) => void;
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
      }
    : {
        panel: styles.accountDeletePanel,
        label: styles.accountLabel,
        warning: styles.accountWarning,
        actions: styles.accountConfirmActions,
        button: styles.accountSecondary,
        error: styles.accountError,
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
      {model.actions.length > 0 && (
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
      )}
    </div>
  );
}

/** Thin wrapper: the controller's snapshot, one auto-check on mount. */
export function DeletionRecoveryPanel({
  recovery,
  signedInAccountId,
}: {
  recovery: DeletionRecovery;
  signedInAccountId: string | null;
}) {
  const nextBuild = useNextBuild();
  const snapshot = useSyncExternalStore(
    recovery.subscribe,
    recovery.getSnapshot,
    recovery.getSnapshot
  );

  useEffect(() => {
    void recovery.load({ autoCheck: true }).catch(() => undefined);
  }, [recovery]);

  function onAction(action: PanelAction): void {
    let task: Promise<unknown> | null = null;
    switch (action) {
      case "check":
        task = recovery.check();
        break;
      case "retry":
        // panelModel offers retry only with a non-null signed-in ID.
        if (signedInAccountId !== null) task = recovery.submit(signedInAccountId);
        break;
      case "dismiss":
        task = recovery.dismiss();
        break;
      case "clearNow":
        task = recovery.retryCleanup();
        break;
    }
    if (task !== null) void task.catch(() => undefined);
  }

  return (
    <DeletionRecoveryPanelView
      model={panelModel(snapshot, signedInAccountId)}
      nextBuild={nextBuild}
      onAction={onAction}
    />
  );
}
