import { redirect } from "next/navigation";

import { getSessionUser } from "@/lib/auth/session";
import { isClubContentReviewerRole } from "@/server/permissions/club-permissions";

/** 内容审核页仅平台管理员可访问（含 business_admin）。 */
export default async function AdminClubReviewsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const sessionUser = await getSessionUser();
  if (!isClubContentReviewerRole(sessionUser)) {
    redirect("/errors/forbidden");
  }

  return children;
}
