import { redirect } from "next/navigation";

/**
 * Back-compat redirect (task 18 route swap): "/home" used to be the
 * dashboard; the dashboard now lives at "/" (the app's default first page,
 * per owner feedback). This route is kept as a permanent redirect purely
 * for muscle memory / old bookmarks / anyone who typed the old URL.
 */
export default function HomeRedirect() {
  redirect("/");
}
