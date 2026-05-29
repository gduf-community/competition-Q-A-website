import { redirect } from "next/navigation";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const sessionUser = await getSessionUser();
  if (!sessionUser.id || sessionUser.source === "anonymous") {
    redirect("/sign-in?callbackUrl=/admin");
  }

  if (!canAccessDashboard(sessionUser.role)) {
    redirect("/errors/forbidden");
  }

  return children;
}
