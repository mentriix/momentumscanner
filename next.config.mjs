/** @type {import('next').NextConfig} */
const nextConfig = {
  // Static export — the Electron main process serves ./out over a loopback
  // HTTP server, so there is no Node server in production.
  output: 'export',
  distDir: '.next',
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
