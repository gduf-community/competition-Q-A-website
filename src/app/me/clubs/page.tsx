import Link from "next/link";
import { ArrowRight, Users2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { clubsData } from "@/lib/data/clubs";
import { getSessionUser } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/config";
import { isPlatformAdminRole } from "@/server/permissions/club-permissions";
import { getManagedClubSlugsForUser } from "@/server/repositories/club-repository";

export default async function MyClubsPage() {
  const sessionUser = await getSessionUser();

  if (!isDatabaseConfigured()) {
    return (
      <div className="space-y-8">
        <PageHeader
          eyebrow="个人中心"
          title="社团管理"
          description="管理你所负责社团的招新信息、近期活动与公告。"
        />
        <EmptyState
          title="数据库未配置"
          description="社团管理功能需要数据库支持，请联系管理员完成配置。"
        />
      </div>
    );
  }

  let managedSlugs: string[] = [];
  try {
    managedSlugs = isPlatformAdminRole(sessionUser)
      ? clubsData.map((club) => club.id)
      : await getManagedClubSlugsForUser(sessionUser.id!);
  } catch {
    // 数据表可能尚未创建（迁移未执行）。
  }

  const managedClubs = clubsData.filter((club) =>
    managedSlugs.includes(club.id),
  );

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="个人中心"
        title="社团管理"
        description="管理你所负责社团的招新信息、近期活动、公告与往期活动回顾。"
      />

      {managedClubs.length === 0 ? (
        <EmptyState
          title="暂无可管理的社团"
          description="如果你是社团负责人，请联系平台管理员将你绑定为对应社团的管理员。"
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {managedClubs.map((club) => (
            <Card key={club.id}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users2 className="size-4 text-muted-foreground" />
                  {club.name}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="mb-4 text-sm text-muted-foreground">
                  {club.slogan}
                </p>
                <Button size="sm" asChild>
                  <Link href={`/me/clubs/${club.id}`}>
                    管理内容
                    <ArrowRight className="ml-1 size-3.5" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
