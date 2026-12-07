import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@sgx/domain-rules'],
  eslint: {
    // 根目录 `pnpm lint` 才是 lint 闸门。Next 构建内置的 linter 读不到扁平配置里的
    // Next 插件，且已被官方标记为废弃，这里关掉避免两套结果不一致。
    ignoreDuringBuilds: true,
  },
  async rewrites() {
    const apiTarget = process.env.API_INTERNAL_URL || 'http://127.0.0.1:4000';
    return [
      {
        source: '/api/:path*',
        destination: `${apiTarget}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
