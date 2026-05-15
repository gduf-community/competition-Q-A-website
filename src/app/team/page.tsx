import { Crown, Shield, Mail } from "lucide-react";

import { NewFooter } from "@/components/marketing/new-footer";
import { NewNavbar } from "@/components/marketing/new-navbar";
import { Section } from "@/components/marketing/section";
import { Card, CardContent } from "@/components/ui/card";
import { auth } from "@/lib/auth/auth";

const founder = {
  name: "李炫良",
  title: "创世主",
  role: "平台创始人 · 平台负责人",
  bio: "负责平台整体规划、技术架构和运营方向，推动学院竞赛信息化建设。",
  email: "19210109091@163.com",
  college: "量化投资工作室",
};

const admins = [
  {
    name: "徐鹏程老师",
    title: "管理员",
    role: "学院竞赛总负责人",
    responsibility: "负责学院竞赛相关事务的统筹管理，包括赛事发布、报名审核、通知公告、赛程安排、结果公示及平台日常维护。",
    email: "topoxu@gduf.edu.cn",
    college: "大数据与人工智能学院",
  },
  {
    name: "林昭漫",
    title: "管理员",
    role: "内容编辑",
    responsibility: "负责学院相关赛事的通知发布和 FAQ 维护。",
    email: "15807670828@163.com",
    college: "大数据与人工智能学院",
  },
];

export default async function TeamPage() {
  const session = await auth();
  const currentUser = session?.user
    ? { name: session.user.name ?? "未命名用户", role: session.user.role }
    : null;

  return (
    <div className="relative min-h-screen bg-background">
      <NewNavbar currentUser={currentUser} />
      <Section className="pt-28 pb-16 sm:pt-32">
        <div className="mx-auto max-w-4xl space-y-10">
          <div className="space-y-3 text-center">
            <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
              网站团队
            </h1>
            <p className="text-sm text-muted-foreground sm:text-base">
              学院竞赛管理与问答平台的建设与运营团队
            </p>
          </div>

          <div className="space-y-4">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Crown className="size-5 text-amber-600" />
              创始人
            </h2>
            <Card className="border-border/70 bg-[linear-gradient(135deg,rgba(183,140,64,0.04),rgba(17,24,39,0.02))]">
              <CardContent className="p-6">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-6">
                  <div className="flex size-16 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-800">
                    <Crown className="size-7" />
                  </div>
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-xl font-semibold">{founder.name}</h3>
                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                        {founder.title}
                      </span>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {founder.role} · {founder.college}
                    </p>
                    <p className="text-sm leading-6 text-slate-700">
                      {founder.bio}
                    </p>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Mail className="size-3.5" />
                      {founder.email}
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="space-y-4">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Shield className="size-5 text-indigo-600" />
              管理员团队
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              {admins.map((admin) => (
                <Card key={admin.email} className="border-border/70">
                  <CardContent className="p-5">
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold">{admin.name}</h3>
                        <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-700">
                          {admin.title}
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {admin.role} · {admin.college}
                      </p>
                      <p className="text-sm leading-6 text-slate-600">
                        {admin.responsibility}
                      </p>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Mail className="size-3.5" />
                        {admin.email}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>
        </div>
      </Section>
      <NewFooter />
    </div>
  );
}
