import { redirect } from "next/navigation";

import { isAdminRole } from "@/lib/auth/authorization";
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

  if (!isAdminRole(sessionUser)) {
    redirect("/admin");
  }

  return <>{children}</>;
}
