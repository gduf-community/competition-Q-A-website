import type { Metadata } from "next";
import Link from "next/link";
import { NewFooter } from "@/components/marketing/new-footer";
import { businessOrigin } from "../lib/public-api";
import "./globals.css";
export const metadata: Metadata = { title: "学院竞赛综合服务中心", description: "学院竞赛、荣誉与社团公开门户" };
export default function Layout({ children }: { children: React.ReactNode }) {
  const business = businessOrigin();
  return <html lang="zh-CN"><body className="bg-background text-foreground">
    <nav className="absolute inset-x-0 top-0 z-50 flex flex-wrap justify-between gap-3 px-6 py-5 text-white" aria-label="主导航">
      <Link href="/">学院竞赛中心</Link><div className="flex flex-wrap gap-5">
        <Link href="/competitions">比赛</Link><Link href="/clubs">社团</Link><Link href="/awards">荣誉</Link><Link href="/hall-of-fame">名人堂</Link>
        <a href={business + "/sign-in"}>登录</a><a href={business + "/me"}>个人中心</a>
      </div></nav>{children}<NewFooter businessOrigin={business} />
  </body></html>;
}
