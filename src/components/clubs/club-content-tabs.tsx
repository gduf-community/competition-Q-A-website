import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ClubContentList } from "@/components/clubs/club-content-list";
import type { ClubContentSummaryRow } from "@/server/repositories/club-repository";

interface ClubContentTabsProps {
  clubSlug: string;
  recruitment: ClubContentSummaryRow[];
  activity: ClubContentSummaryRow[];
  announcement: ClubContentSummaryRow[];
  eventSummary: ClubContentSummaryRow[];
}

export function ClubContentTabs({
  clubSlug,
  recruitment,
  activity,
  announcement,
  eventSummary,
}: ClubContentTabsProps) {
  return (
    <Tabs defaultValue="recruitment" className="gap-6">
      <TabsList className="h-auto w-full flex-wrap justify-start gap-2 rounded-xl bg-muted/50 p-2">
        <TabsTrigger
          value="recruitment"
          className="rounded-lg px-3 py-2 text-sm data-[state=active]:bg-background"
        >
          招新信息
          {recruitment.length > 0 ? `（${recruitment.length}）` : ""}
        </TabsTrigger>
        <TabsTrigger
          value="activity"
          className="rounded-lg px-3 py-2 text-sm data-[state=active]:bg-background"
        >
          近期活动
          {activity.length > 0 ? `（${activity.length}）` : ""}
        </TabsTrigger>
        <TabsTrigger
          value="announcement"
          className="rounded-lg px-3 py-2 text-sm data-[state=active]:bg-background"
        >
          社团公告
          {announcement.length > 0 ? `（${announcement.length}）` : ""}
        </TabsTrigger>
        <TabsTrigger
          value="event_summary"
          className="rounded-lg px-3 py-2 text-sm data-[state=active]:bg-background"
        >
          往期活动
          {eventSummary.length > 0 ? `（${eventSummary.length}）` : ""}
        </TabsTrigger>
      </TabsList>

      <TabsContent value="recruitment">
        <ClubContentList
          clubSlug={clubSlug}
          items={recruitment}
          emptyText="暂无招新信息，请关注社团后续发布。"
        />
      </TabsContent>
      <TabsContent value="activity">
        <ClubContentList
          clubSlug={clubSlug}
          items={activity}
          emptyText="暂无近期活动，敬请期待。"
        />
      </TabsContent>
      <TabsContent value="announcement">
        <ClubContentList
          clubSlug={clubSlug}
          items={announcement}
          emptyText="暂无社团公告。"
        />
      </TabsContent>
      <TabsContent value="event_summary">
        <ClubContentList
          clubSlug={clubSlug}
          items={eventSummary}
          emptyText="暂无往期活动回顾。"
        />
      </TabsContent>
    </Tabs>
  );
}
