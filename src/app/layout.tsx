import type { Metadata } from "next";
import "./globals.css";
import { Sidebar } from "@/components/Sidebar";
import { TopBar } from "@/components/TopBar";
import { listWorkspaces, currentWorkspaceId } from "@/lib/workspace";
import { getSetting } from "@/lib/settings";

export const metadata: Metadata = { title: "SERP Whale", description: "Local-first SEO toolkit powered by DataForSEO" };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const workspaces = listWorkspaces();
  const wsId = await currentWorkspaceId();
  const dfsReady = Boolean(getSetting("dfs_login") && getSetting("dfs_password"));
  return (
    <html lang="en">
      <body className="min-h-screen">
        <div className="flex min-h-screen">
          <Sidebar />
          <div className="flex-1 min-w-0 flex flex-col">
            <TopBar workspaces={workspaces} current={wsId} dfsReady={dfsReady} />
            <main className="flex-1 p-5 max-w-[1600px] w-full mx-auto">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
