import { redirect } from "next/navigation";

import { isSuperAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";

export default async function HallOfFameAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const sessionUser = await getSessionUser();

  if (!sessionUser.id) {
    redirect("/sign-in?callbackUrl=/admin/hall-of-fame");
  }

  if (!isSuperAdminRole(sessionUser)) {
    redirect("/admin");
  }

  return <>{children}</>;
}
