import type { Metadata } from 'next';
import './globals.css';
import { AppShell } from '@/components/app-shell';
import { AuthProvider } from '@/components/auth-provider';
import { WorkspaceTabsProvider } from '@/components/workspace-tabs-provider';

export const metadata: Metadata = {
  title: '时光序保租房管理系统',
  description: '时光序保租房管理系统 —— 房源、合同、账单、租客一体化管理',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="mw-workspace-bg">
        <AuthProvider>
          <WorkspaceTabsProvider>
            <AppShell>{children}</AppShell>
          </WorkspaceTabsProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
