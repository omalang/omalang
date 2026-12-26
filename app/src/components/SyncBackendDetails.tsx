import { PRODUCT } from "@/lib/product";
import type { SyncBackend } from "@/lib/sync";

export function SyncBackendDetails({
  backend,
  accountEmail,
  localOnly = false,
}: {
  backend: SyncBackend;
  accountEmail: string | null;
  localOnly?: boolean;
}) {
  if (localOnly) {
    return (
      <span>Saved on this device</span>
    );
  }

  if (backend === "account") {
    return (
      <span className="flex min-w-0 flex-col items-end text-right">
        <span className="text-xs font-extrabold text-(--color-text)">{PRODUCT.displayName} account</span>
        {accountEmail && (
          <span className="max-w-52 truncate text-[11px] font-semibold text-(--color-text-dim)">
            {accountEmail}
          </span>
        )}
      </span>
    );
  }

  return (
    <span className="text-xs font-extrabold text-(--color-text-dim)">
      {backend === "github" ? "GitHub sync" : backend === "psp1" ? `${PRODUCT.displayName} account` : "Not configured"}
    </span>
  );
}
