import Link from "next/link";
import { notFound } from "next/navigation";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/shared/page-header";
import { ClubContentManageList } from "@/components/clubs-admin/club-content-manage-list";
import { clubsData } from "@/lib/data/clubs";
import { getSessionUser } from "@/lib/auth/session";
import {
  buildClubPermissionActor,
  isClubManager,
} from "@/server/permissions/club-permissions";
import {
  getManagedClubSlugsForUser,
  listClubContents,
  type ClubContentRow,
} from "@/server/repositories/club-repository";

export default async function ManageClubContentsPage({
  params,
}: {
  params: Promise<{ clubSlug: string }>;
}) {
  const { clubSlug } = await params;

  const club = clubsData.find((c) => c.id === clubSlug);
  if (!club) {
    notFound();
  }

  const sessionUser = await getSessionUser();
  const actor = await buildClubPermissionActor(
    sessionUser,
    getManagedClubSlugsForUser,
  );

  if (!isClubManager(actor, clubSlug)) {
    notFound();
  }

  let contents: ClubContentRow[] = [];
  try {
    contents = await listClubContents(clubSlug);
  } catch {
    // 数据表可能尚未创建（迁移未执行）。
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="社团管理"
        title={club.name}
        description="管理社团的招新信息、近期活动、公告与往期活动回顾。"
        actions={
          <Button size="sm" asChild>
            <Link href={`/me/clubs/${clubSlug}/new`}>
              <Plus className="mr-1 size-4" />
              新建内容
            </Link>
          </Button>
        }
      />
      <ClubContentManageList clubId={clubSlug} contents={contents} />
    </div>
  );
}
