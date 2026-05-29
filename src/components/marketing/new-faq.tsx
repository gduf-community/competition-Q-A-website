import { FadeInOnScroll } from "@/components/motion/fade-in-on-scroll";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { DashedLine } from "@/components/ui/dashed-line";
import type { HomepageFaqRecord } from "@/server/repositories/homepage-repository";

interface NewFaqProps {
  faqs: HomepageFaqRecord[];
}

export function NewFaq({ faqs }: NewFaqProps) {
  return (
    <section id="home-faq" className="py-16 sm:py-20">
      <div className="mx-auto max-w-[1100px] px-4 md:px-6">
        <FadeInOnScroll direction="up">
          <div className="mb-10 space-y-3 text-center">
            <p className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">
              常见问题
            </p>
            <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
              报名前先看这里
            </h2>
            <p className="mx-auto max-w-2xl text-base leading-relaxed text-muted-foreground">
              先把最常见的问题在首页说清楚，减少重复咨询和来回确认成本。
            </p>
          </div>
        </FadeInOnScroll>

        <DashedLine className="mb-8" />

        {faqs.length > 0 ? (
          <FadeInOnScroll direction="up" delay={0.08}>
            <Accordion
              type="single"
              collapsible
              className="glass-3 rounded-xl border border-border/50 px-6"
            >
              {faqs.map((item, index) => (
                <AccordionItem key={item.id} value={`faq-${index + 1}`}>
                  <AccordionTrigger className="text-left text-base font-medium text-foreground hover:no-underline">
                    <div className="space-y-1">
                      <span>{item.question}</span>
                      <p className="text-xs text-muted-foreground">{item.competitionTitle}</p>
                    </div>
                  </AccordionTrigger>
                  <AccordionContent className="text-sm leading-7 text-muted-foreground">
                    {item.answer}
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </FadeInOnScroll>
        ) : (
          <FadeInOnScroll direction="up">
            <div className="glass-2 rounded-xl border border-dashed border-border px-6 py-10 text-center">
              <p className="font-medium text-foreground">当前暂无首页 FAQ</p>
              <p className="mt-1 text-sm text-muted-foreground">
                比赛问题补充后会自动出现在首页与比赛详情页。
              </p>
            </div>
          </FadeInOnScroll>
        )}
      </div>
    </section>
  );
}

