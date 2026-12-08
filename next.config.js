/**
 * @type {import('next').NextConfig}
 */
module.exports = {
  env: {
    commitTag: process.env.COMMIT_TAG || 'local',
  },
  // The UI never uses the optimiser; a non-default loader makes /_next/image 404.
  images: {
    loader: 'custom',
    unoptimized: true,
  },
  webpack(config, { isServer }) {
    config.module.rules.push({
      test: /\.svg$/,
      issuer: /\.(js|ts)x?$/,
      use: ['@svgr/webpack'],
    });

    // Fix for Konva in Next.js client-side bundle
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
      };
    }

    return config;
  },
  // Fork image builds skip Next's own type check and lint: they run before
  // every push, and here they doubled the image build time
  typescript: {
    ignoreBuildErrors: process.env.SKIP_NEXT_CHECKS === '1',
  },
  eslint: {
    ignoreDuringBuilds: process.env.SKIP_NEXT_CHECKS === '1',
  },
  experimental: {
    scrollRestoration: true,
    largePageDataBytes: 256000,
  },
};
