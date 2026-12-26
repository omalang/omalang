import { NoticeCard } from "./NoticeCard";
import { TRY_AGAIN } from "@/lib/learnerTerms";

/**
 * The error boundary and missing page share one notice. It explains what happened and
 * offers a retry and a way home.
 */
export function RouteErrorView({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry?: () => void;
}) {
  const home = { label: "Go to Home", href: "/" };
  return (
    <main className="mx-auto w-full max-w-md px-6 pb-8">
      <NoticeCard
        data-settled="route-error"
        role={onRetry ? "alert" : undefined}
        heading="h1"
        title={title}
        line={message}
        primary={onRetry ? { label: TRY_AGAIN, onClick: onRetry } : home}
        second={onRetry ? home : undefined}
      />
    </main>
  );
}
