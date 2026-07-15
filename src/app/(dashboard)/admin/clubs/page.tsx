"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ClipboardCheck } from "lucide-react";

import { ClubCreateDialog } from "@/components/admin/club-create-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

interface ClubListItem {
  id: string;
  slug: string;
  name: string;
  shortName: string | null;
  isActive: boolean;
  displayOrder: number;
}

export default function AdminClubsPage() {
  const [clubs, setClubs] = useState<ClubListItem[] | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/clubs");
      const body = await res.json();
      if (res.ok) {
        setClubs(body.data ?? []);
      } else {
        setClubs([]);
      }
    } catch {
      setClubs([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-6 px-4 lg:px-6">
      <PageHeader
        eyebrow="业务管理"
        title="社团管理"
        description="管理社团基础信息、联系方式与社团管理员绑定关系。"
        actions={
          <div className="flex gap-2">
            <Button variant="outline" size="sm" asChild>
              <Link href="/admin/clubs/reviews">
                <ClipboardCheck className="mr-1 size-4" />
                内容审核队列
              </Link>
            </Button>
            <ClubCreateDialog onCreated={load} />
          </div>
        }
      />

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
      ) : !clubs || clubs.length === 0 ? (
        <EmptyState
          title="暂无社团"
          description="点击右上角“新建社团”创建第一个社团。"
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {clubs.map((club) => (
            <Link key={club.id} href={`/admin/clubs/${club.id}`}>
              <Card className="h-full transition-colors hover:border-primary/50">
                <CardContent className="p-5">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate text-sm font-semibold">
                      {club.name}
                    </h3>
                    <Badge variant={club.isActive ? "outline" : "secondary"}>
                      {club.isActive ? "已启用" : "已停用"}
                    </Badge>
                  </div>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    /clubs/{club.slug}
                  </p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
