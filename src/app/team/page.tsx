import { Crown, Shield, Mail } from "lucide-react";

import { PortalNavbar } from "@/components/marketing/portal-navbar";
import { PortalFooter } from "@/components/marketing/portal-footer";
import { Section } from "@/components/marketing/section";
import { Card, CardContent } from "@/components/ui/card";
import { auth } from "@/lib/auth/auth";

const founder = {
  name: "平台管理员",
  title: "创世主",
  role: "全站管理员 · 平台创始人",
  bio: "负责平台整体规划、技术架构和运营方向，推动学院竞赛信息化建设。",
  email: "super@college.example",
  college: "信息中心",
};

const admins = [
  {
    name: "王老师",
    title: "管理员",
    role: "比赛管理员",
    responsibility: "负责数学建模竞赛的报名审核、训练营组织和资料维护。",
    email: "wang@college.example",
    college: "数学学院",
  },
  {
    name: "赵老师",
    title: "管理员",
    role: "内容编辑",
    responsibility: "负责智能制造学院相关赛事的通知发布和 FAQ 维护。",
    email: "zhao@college.example",
    college: "智能制造学院",
  },
];

export default async function TeamPage() {
  const session = await auth();
  const currentUser = session?.user
    ? { name: session.user.name ?? "未命名用户", role: session.user.role }
    : null;

  return (
    <div className="min-h-screen bg-background">
      <PortalNavbar currentUser={currentUser} />
      <Section className="pb-16">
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
      <PortalFooter />
    </div>
  );
}
