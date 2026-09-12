import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  transpilePackages: ["@amz/db"],
  experimental: { serverActions: { bodySizeLimit: "1mb" } },
};
export default nextConfig;
