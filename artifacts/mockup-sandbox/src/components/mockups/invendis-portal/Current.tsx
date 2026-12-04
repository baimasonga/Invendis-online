import "./_group.css";
import { Layout } from "./_CurrentLayout";
import { CurrentDashboard } from "./_CurrentDashboard";
import { PreviewNotice } from "./_fixtures";

export function Current() {
  return (
    <div className="invendis-portal flex h-screen w-full bg-background">
      <Layout>
        <CurrentDashboard />
      </Layout>
      <span className="pointer-events-none absolute right-3 top-2 z-[60] rounded-full border border-slate-200 bg-white/90 px-2 py-1 text-[10px] font-medium text-slate-500 shadow-sm">
        Example data · preview only
      </span>
      <PreviewNotice />
    </div>
  );
}
