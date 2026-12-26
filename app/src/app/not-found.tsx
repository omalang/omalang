import { RouteErrorView } from "@/components/RouteErrorView";

export default function NotFound() {
  return (
    <RouteErrorView title="Page unavailable" message="The link may be old." />
  );
}
