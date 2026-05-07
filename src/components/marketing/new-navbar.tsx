"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Menu, LogOut, ScrollText, Trophy } from "lucide-react";
import { getSession, signOut } from "next-auth/react";

import type { UserRole } from "@/lib/mock-data";
import { Button } from "@/components/ui/button";
import { NotificationBell } from "@/components/notifications/notification-bell";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

const navLinks = [
  { href: "/competitions", label: "比赛列表" },
  { href: "/#featured-competitions", label: "重点赛事" },
  { href: "/#latest-notices", label: "通知公告" },
  { href: "/team", label: "网站团队" },
];

interface PortalCurrentUser {
  name: string;
  role: UserRole;
}

interface NewNavbarProps {
  currentUser?: PortalCurrentUser | null;
}

function canAccessAdmin(role: UserRole) {
  return role === "super_admin" || role === "competition_admin" || role === "content_editor";
}

function NavLink({
  href,
  label,
  className,
}: {
  href: string;
  label: string;
  className: string;
}) {
  if (href.includes("#")) {
    return (
      <a href={href} className={className}>
        {label}
      </a>
    );
  }
  return (
    <Link href={href} className={className}>
      {label}
    </Link>
  );
}

export function NewNavbar({ currentUser }: NewNavbarProps) {
  const [clientUser, setClientUser] = useState<PortalCurrentUser | null>(null);
  const resolvedUser = currentUser === undefined ? clientUser : currentUser;
  const showAdminEntry = resolvedUser ? canAccessAdmin(resolvedUser.role) : false;

  useEffect(() => {
    let active = true;
    if (currentUser !== undefined) {
      return () => { active = false; };
    }
    void getSession().then((session) => {
      if (!active) return;
      const sessionUser = session?.user;
      const role = (sessionUser as { role?: UserRole } | undefined)?.role;
      if (!sessionUser?.name || !role) {
        setClientUser(null);
        return;
      }
      setClientUser({ name: sessionUser.name, role });
    });
    return () => { active = false; };
  }, [currentUser]);

  async function handleSignOut() {
    await signOut({ callbackUrl: "/" });
  }

  return (
    <header className="fixed top-4 left-1/2 z-50 w-[calc(100%-2rem)] max-w-5xl -translate-x-1/2 md:w-auto">
      <nav className="flex items-center gap-2 rounded-full border border-border/50 bg-background/70 px-4 py-2 shadow-lg backdrop-blur-md dark:bg-background/80">
        {/* Logo */}
        <Link href="/" className="flex items-center gap-2 pr-2">
          <div className="flex size-8 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <Trophy className="size-4" />
          </div>
          <span className="hidden text-sm font-semibold sm:inline">学院竞赛中心</span>
        </Link>

        {/* Desktop nav */}
        <div className="hidden items-center gap-1 md:flex">
          {navLinks.map((link) => (
            <NavLink
              key={link.href}
              href={link.href}
              label={link.label}
              className="rounded-full px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            />
          ))}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <NotificationBell />
          {resolvedUser ? (
            <>
              <div className="hidden items-center gap-2 rounded-full border border-border/50 bg-card/80 px-3 py-1.5 lg:flex">
                <div className="flex size-6 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <ScrollText className="size-3" />
                </div>
                <span className="text-xs font-medium">{resolvedUser.name}</span>
              </div>
              <Button variant="ghost" size="sm" asChild className="rounded-full text-xs">
                <Link href="/me">个人中心</Link>
              </Button>
              {showAdminEntry && (
                <Button variant="ghost" size="sm" asChild className="rounded-full text-xs">
                  <Link href="/admin">管理台</Link>
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="rounded-full text-xs text-muted-foreground"
                onClick={() => void handleSignOut()}
              >
                <LogOut className="size-3" />
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" size="sm" asChild className="rounded-full text-xs">
                <Link href="/sign-in">登录</Link>
              </Button>
              <Button size="sm" asChild className="rounded-full text-xs">
                <Link href="/competitions">查看比赛</Link>
              </Button>
            </>
          )}
        </div>

        {/* Mobile menu */}
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8 rounded-full md:hidden">
              <Menu className="size-4" />
            </Button>
          </SheetTrigger>
          <SheetContent side="right" className="w-[300px]">
            <SheetTitle>学院竞赛中心</SheetTitle>
            <div className="mt-8 flex flex-col gap-4">
              {navLinks.map((link) => (
                <NavLink
                  key={link.href}
                  href={link.href}
                  label={link.label}
                  className="text-base font-medium text-foreground"
                />
              ))}
              <Link
                href={resolvedUser ? "/me" : "/sign-in"}
                className="text-base font-medium text-foreground"
              >
                {resolvedUser ? "个人中心" : "登录"}
              </Link>
              {showAdminEntry && (
                <Link href="/admin" className="text-base font-medium text-foreground">
                  管理台
                </Link>
              )}
              <div className="mt-4 flex flex-col gap-3">
                {resolvedUser ? (
                  <Button
                    variant="outline"
                    className="w-full"
                    onClick={() => void handleSignOut()}
                  >
                    退出登录
                  </Button>
                ) : (
                  <>
                    <Button variant="outline" asChild className="w-full">
                      <Link href="/sign-in">登录</Link>
                    </Button>
                    <Button asChild className="w-full">
                      <Link href="/competitions">查看全部比赛</Link>
                    </Button>
                  </>
                )}
              </div>
            </div>
          </SheetContent>
        </Sheet>
      </nav>
    </header>
  );
}
