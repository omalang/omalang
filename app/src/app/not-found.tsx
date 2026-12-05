import { RouteErrorView } from "@/components/RouteErrorView";

export default function NotFound() {
  return (
    <RouteErrorView eyebrow="Not found" title="Page unavailable" />
  );
}
