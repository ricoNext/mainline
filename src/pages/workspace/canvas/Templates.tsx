import { Icon } from "../../../icons";
import type { ProjectKind } from "../../../types";

interface TemplateProps {
  /** 预览设备是否为手机（对应原型的 .frame--mobile 样式） */
  mobile: boolean;
}

export function LandingTemplate({ mobile }: TemplateProps) {
  return (
    <div className="flex flex-col gap-5">
      <div
        className={`grid items-center gap-6 rounded-xl border border-border-soft bg-[linear-gradient(180deg,#f8fafc_0%,#f4f6f9_100%)] ${
          mobile ? "grid-cols-1 gap-5 p-5" : "grid-cols-[1.06fr_.94fr] px-7 pt-[30px] pb-7"
        }`}
      >
        <div>
          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-[.08em] text-accent">
            Mainline 设计工作台
          </span>
          <h1
            className={`my-3 font-bold leading-[1.16] tracking-[-.025em] text-fg ${
              mobile ? "text-[26px]" : "text-[34px] max-[560px]:text-[26px]"
            }`}
          >
            把想法，
            <br />
            变成可预览的
            <br />
            设计。
          </h1>
          <p className="mb-5 max-w-[30ch] text-base leading-[1.65] text-muted">
            用一句话描述你的需求，AI 直接给你能打开的界面，而不是一段等待实现的文字。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-accent bg-accent px-[18px] text-base font-semibold text-white transition-[background-color,transform] duration-[180ms] ease-out hover:bg-accent-hover active:scale-[.97] active:bg-accent-press"
            >
              开始设计
            </button>
            <button
              type="button"
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-border bg-white px-[18px] text-base font-semibold text-accent transition-[background-color,border-color,transform] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm active:scale-[.97]"
            >
              查看示例
            </button>
          </div>
        </div>
        <div
          aria-hidden="true"
          className="flex flex-col gap-3 rounded-xl border border-border bg-white px-4 py-[18px] shadow-card"
        >
          <div className="flex items-center gap-2">
            <span className="h-[7px] w-[7px] flex-none rounded-full bg-accent" />
            <span className="h-[9px] flex-auto rounded-full bg-border-soft" />
            <span className="h-[9px] flex-[.42_1_auto] rounded-full bg-border-soft" />
          </div>
          <div className="flex h-[104px] items-center justify-center rounded-lg border border-border bg-surface-warm text-sm text-muted">
            设计实时生成
          </div>
          <div className="flex items-center gap-2">
            <span className="h-[7px] w-[7px] flex-none rounded-full bg-accent" />
            <span className="h-[9px] flex-auto rounded-full bg-border-soft" />
          </div>
          <div className="flex items-center gap-2">
            <span className="h-[7px] w-[7px] flex-none rounded-full bg-accent" />
            <span className="h-[9px] flex-[.42_1_auto] rounded-full bg-border-soft" />
          </div>
        </div>
      </div>

      <div className={`grid gap-3 ${mobile ? "grid-cols-1" : "grid-cols-3"}`}>
        <div className="rounded-[10px] border border-border bg-white px-[18px] pb-[18px] pt-5">
          <div className="mb-3 flex h-[34px] w-[34px] items-center justify-center rounded-lg bg-accent-soft text-accent">
            <Icon name="spark" size={16} />
          </div>
          <p className="mb-1 text-base font-semibold text-fg">对话即生成</p>
          <p className="text-sm leading-[1.6] text-muted">描述需求，直接得到可点击的界面。</p>
        </div>
        <div className="rounded-[10px] border border-border bg-white px-[18px] pb-[18px] pt-5">
          <div className="mb-3 flex h-[34px] w-[34px] items-center justify-center rounded-lg bg-accent-soft text-accent">
            <Icon name="layout" size={16} />
          </div>
          <p className="mb-1 text-base font-semibold text-fg">多端预览</p>
          <p className="text-sm leading-[1.6] text-muted">桌面、平板、手机一键切换。</p>
        </div>
        <div className="rounded-[10px] border border-border bg-white px-[18px] pb-[18px] pt-5">
          <div className="mb-3 flex h-[34px] w-[34px] items-center justify-center rounded-lg bg-accent-soft text-accent">
            <Icon name="check" size={16} />
          </div>
          <p className="mb-1 text-base font-semibold text-fg">随时再改</p>
          <p className="text-sm leading-[1.6] text-muted">接着说，方案立刻更新。</p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border-soft pt-4 text-xs text-muted">
        <span>© Mainline</span>
        <span className="flex gap-4">
          <span>产品</span>
          <span>文档</span>
          <span>联系</span>
        </span>
      </div>
    </div>
  );
}

export function MobileTemplate() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between px-0.5 text-xs font-semibold text-fg">
        <span>9:41</span>
        <span aria-hidden="true">
          <Icon name="spark" size={12} />
        </span>
      </div>
      <div className="rounded-2xl border border-border-soft bg-[linear-gradient(180deg,#f6f9fc_0%,#f1f5fa_100%)] p-4">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-[.08em] text-accent">
          本月支出
        </span>
        <h1 className="mb-1 mt-1.5 text-[22px] font-bold leading-[1.25] tracking-[-.01em] text-fg">¥2,480</h1>
        <p className="mb-3 text-sm text-muted">比上月少花 12%，继续保持。</p>
        <button
          type="button"
          className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-md border border-accent bg-accent px-[18px] text-base font-semibold text-white transition-[background-color,transform] duration-[180ms] ease-out hover:bg-accent-hover active:scale-[.97] active:bg-accent-press"
        >
          记一笔
        </button>
      </div>
      <div className="flex h-[38px] items-center gap-2 rounded-[10px] border border-border bg-white px-3 text-sm text-meta">
        <Icon name="search" size={14} />
        <span>搜索账单</span>
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3 rounded-xl border border-border-soft bg-white p-3">
          <span className="flex h-10 w-10 flex-none items-center justify-center rounded-[10px] bg-accent-soft text-accent">
            <Icon name="check" size={14} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-md font-semibold text-fg">午餐</span>
            <span className="block text-xs text-muted">今日 · 餐饮</span>
          </span>
          <span className="whitespace-nowrap text-md font-semibold text-fg">-¥38</span>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-border-soft bg-white p-3">
          <span className="flex h-10 w-10 flex-none items-center justify-center rounded-[10px] bg-accent-soft text-accent">
            <Icon name="layout" size={14} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-md font-semibold text-fg">地铁</span>
            <span className="block text-xs text-muted">今日 · 出行</span>
          </span>
          <span className="whitespace-nowrap text-md font-semibold text-fg">-¥6</span>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-border-soft bg-white p-3">
          <span className="flex h-10 w-10 flex-none items-center justify-center rounded-[10px] bg-accent-soft text-accent">
            <Icon name="spark" size={14} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-md font-semibold text-fg">工资</span>
            <span className="block text-xs text-muted">12 日 · 收入</span>
          </span>
          <span className="whitespace-nowrap text-md font-semibold text-[#178a2d]">+¥12,000</span>
        </div>
      </div>
      <div aria-hidden="true" className="flex items-center justify-around border-t border-border-soft pb-1 pt-2.5">
        <span aria-current="true" className="flex flex-col items-center gap-0.5 text-[10px] text-accent">
          <Icon name="layout" size={15} />
          <span>首页</span>
        </span>
        <span className="flex flex-col items-center gap-0.5 text-[10px] text-meta">
          <Icon name="slide" size={15} />
          <span>图表</span>
        </span>
        <span className="flex flex-col items-center gap-0.5 text-[10px] text-meta">
          <Icon name="phone" size={15} />
          <span>我的</span>
        </span>
      </div>
    </div>
  );
}

export function SlideTemplate({ mobile }: TemplateProps) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex aspect-video flex-col justify-center gap-4 rounded-md border border-border-soft bg-[linear-gradient(180deg,#f8fafc_0%,#f4f6f9_100%)] p-6">
        <span className="text-xs font-bold uppercase tracking-[.12em] text-accent">2025 · 年度回顾</span>
        <span aria-hidden="true" className="h-0.5 w-11 rounded-sm bg-accent" />
        <h1
          className={`m-0 font-bold leading-[1.15] tracking-[-.02em] text-fg ${
            mobile ? "text-[24px]" : "text-[32px]"
          }`}
        >
          把一年的进展，
          <br />
          讲清楚。
        </h1>
        <p className="m-0 max-w-[46ch] text-md text-muted">
          一页讲结论，下一页讲数据。这套结构留给每页的标题与一幅主视觉。
        </p>
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-md border border-border bg-white p-3">
            <b className="block text-md text-fg">01 进展</b>
            <span className="block text-xs text-muted">关键节点的完成情况</span>
          </div>
          <div className="rounded-md border border-border bg-white p-3">
            <b className="block text-md text-fg">02 数据</b>
            <span className="block text-xs text-muted">三条最有说服力的曲线</span>
          </div>
          <div className="rounded-md border border-border bg-white p-3">
            <b className="block text-md text-fg">03 展望</b>
            <span className="block text-xs text-muted">明年的三个重点方向</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function TemplateView({ kind, mobile }: { kind: ProjectKind; mobile: boolean }) {
  if (kind === "mobile") return <MobileTemplate />;
  if (kind === "slide") return <SlideTemplate mobile={mobile} />;
  return <LandingTemplate mobile={mobile} />;
}
