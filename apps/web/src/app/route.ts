/**
 * 根路径重定向（Issue #294 测试环境真实登录冒烟依赖）。
 *
 * 为什么不用 `app/page.tsx` + `redirect()`：App Router 的预渲染/初始 RSC 渲染在
 * `NEXT_PUBLIC_PROTOTYPE_MODE=false` 构建下返回 200 + 客户端跳转，部署冒烟检测不到
 * 307。这里用根路由处理器直接返回 307，并显式带上防收录响应头。
 */
export const dynamic = 'force-dynamic';

export function GET() {
  return new Response(null, {
    status: 307,
    headers: {
      location: '/dashboard',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}
