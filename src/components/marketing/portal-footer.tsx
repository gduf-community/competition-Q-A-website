import Link from "next/link";

import { FadeInOnScroll } from "@/components/motion/fade-in-on-scroll";

export function PortalFooter() {
  return (
    <footer className="border-t border-slate-200/70 bg-[linear-gradient(180deg,#faf8f2_0%,#f5f1e8_100%)]">
      <FadeInOnScroll direction="up" className="mx-auto grid max-w-[1400px] gap-10 px-4 py-12 md:grid-cols-[1.5fr_1fr_1fr] md:px-6">
        <div className="space-y-3">
          <p className="text-xs font-semibold tracking-[0.24em] text-slate-500 uppercase">
            学院竞赛门户
          </p>
          <h3
            className="text-2xl font-semibold tracking-tight text-slate-950"
            style={{
              fontFamily:
                '"Noto Serif SC","Source Han Serif SC","Songti SC","STSong",serif',
            }}
          >
            学院竞赛管理与问答平台
          </h3>
          <p className="max-w-xl text-sm leading-7 text-slate-600">
            为广金学子提供从赛事发现、报名参赛到备赛交流的一站式服务平台。
          </p>
        </div>
        <div className="space-y-3">
          <h4 className="text-sm font-semibold text-slate-950">平台入口</h4>
          <div className="flex flex-col gap-2 text-sm text-slate-600">
            <Link href="/competitions">比赛列表</Link>
            <Link href="/notifications">通知公告</Link>
            <Link href="/#hall-of-fame">名人堂</Link>
            <Link href="/team">网站团队</Link>
            <Link href="/me">个人中心</Link>
          </div>
        </div>
        <div className="space-y-3">
          <h4 className="text-sm font-semibold text-slate-950">联系与说明</h4>
          <div className="flex flex-col gap-2 text-sm text-slate-600">
            <span>学院竞赛办公室</span>
            <span>邮箱：241615220@m.gduf.edu.cn</span>
            <span>工作日：09:00 - 17:30</span>
          </div>
        </div>
      </FadeInOnScroll>
      <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-1 pb-6 text-xs text-slate-500">
        <a
          href="http://beian.miit.gov.cn/"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-slate-900 transition"
        >
          粤ICP备05008840号
        </a>
        <a
          href="http://www.beian.gov.cn/"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-slate-900 transition"
        >
          粤公网安备44010602001127号
        </a>
      </div>
    </footer>
  );
}
