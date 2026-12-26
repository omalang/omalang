import { redirect } from "next/navigation";

/**
 * Keep /home as a permanent redirect to / for old bookmarks.
 */
export default function HomeRedirect() {
  redirect("/");
}
