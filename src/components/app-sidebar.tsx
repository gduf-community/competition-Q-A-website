"use client";

import * as React from "react";
import {
  Activity,
  Award,
  BookOpenCheck,
  Calendar,
  ClipboardCheck,
  FileSpreadsheet,
  Home,
  LayoutDashboard,
  ListFilter,
  Megaphone,
  Settings2,
  ShieldCheck,
  Trophy,
  Users,
} from "lucide-react";
import Link from "next/link";

import { Logo } from "@/components/logo";
import { NavMain } from "@/components/nav-main";
import { NavUser } from "@/components/nav-user";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

interface SidebarUser {
  name: string;
  email: string;
  avatar: string;
}

const fallbackUser: SidebarUser = {
  name: "管理用户",
  email: "unknown@local",
  avatar: "",
};

const navGroups = [
  {
    label: "总览",
    items: [
      {
        title: "后台首页",
        url: "/admin",
        icon: LayoutDashboard,
      },
      {
        title: "门户首页",
        url: "/",
        icon: Home,
      },
    ],
  },
  {
    label: "数据看板",
    items: [
      {
        title: "看板总览",
        url: "/admin/analytics",
        icon: Activity,
      },
      {
        title: "赛事分析",
        url: "/admin/analytics/competitions",
        icon: Trophy,
      },
      {
        title: "转化漏斗",
        url: "/admin/analytics/funnel",
        icon: ListFilter,
      },
      {
        title: "用户分析",
        url: "/admin/analytics/users",
        icon: Users,
      },
      {
        title: "通知分析",
        url: "/admin/analytics/notifications",
        icon: Megaphone,
      },
      {
        title: "风险预警",
        url: "/admin/analytics/risk",
        icon: ShieldCheck,
      },
    ],
  },
  {
    label: "安全中心",
    items: [
      {
        title: "事件列表",
        url: "/admin/security/events",
        icon: Activity,
      },
      {
        title: "告警中心",
        url: "/admin/security/alerts",
        icon: ShieldCheck,
      },
      {
        title: "动作执行",
        url: "/admin/security/actions",
        icon: Settings2,
      },
    ],
  },
  {
    label: "业务管理",
    items: [
      {
        title: "比赛管理",
        url: "/admin/competitions",
        icon: Trophy,
      },
      {
        title: "报名审核",
        url: "/admin/applications",
        icon: ClipboardCheck,
      },
      {
        title: "通知管理",
        url: "/admin/notices",
        icon: Megaphone,
      },
      {
        title: "用户管理",
        url: "/admin/users",
        icon: Users,
      },
      {
        title: "赛程安排",
        url: "/admin/schedule",
        icon: Calendar,
      },
      {
        title: "名人堂管理",
        url: "/admin/hall-of-fame",
        icon: Award,
      },
      {
        title: "经验文章审核",
        url: "/admin/experience-reviews",
        icon: BookOpenCheck,
      },
    ],
  },
  {
    label: "工具与视图",
    items: [
      {
        title: "我的报名",
        url: "/me/applications",
        icon: FileSpreadsheet,
      },
      {
        title: "公共页面",
        url: "#",
        icon: ListFilter,
        items: [
          {
            title: "比赛列表",
            url: "/competitions",
          },
          {
            title: "登录页",
            url: "/sign-in",
          },
          {
            title: "通知公告",
            url: "/admin/notices",
          },
        ],
      },
      {
        title: "平台管理",
        url: "#",
        icon: Settings2,
        items: [
          {
            title: "管理员账户",
            url: "/admin/users",
          },
          {
            title: "比赛配置",
            url: "/admin/competitions",
          },
          {
            title: "通知中心",
            url: "/admin/notices",
          },
        ],
      },
    ],
  },
];

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const [user, setUser] = React.useState<SidebarUser>(fallbackUser);

  React.useEffect(() => {
    let cancelled = false;

    const loadSessionUser = async () => {
      try {
        const response = await fetch("/api/me/session", {
          cache: "no-store",
        });
        if (!response.ok) {
          return;
        }
        const payload = (await response.json()) as {
          user?: {
            name?: string;
            email?: string;
            image?: string | null;
          };
        };
        if (cancelled || !payload.user) {
          return;
        }
        setUser({
          name: payload.user.name?.trim() || fallbackUser.name,
          email: payload.user.email?.trim() || fallbackUser.email,
          avatar: payload.user.image ?? "",
        });
      } catch {
        // keep fallback user
      }
    };

    void loadSessionUser();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Sidebar {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link href="/admin">
                <div className="flex aspect-square size-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
                  <Logo size={24} className="text-current" />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">学院竞赛平台</span>
                  <span className="truncate text-xs">管理工作台</span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {navGroups.map((group) => (
          <NavMain key={group.label} label={group.label} items={group.items} />
        ))}
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
    </Sidebar>
  );
}
