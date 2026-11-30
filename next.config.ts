import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  serverExternalPackages: ['impit'],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
