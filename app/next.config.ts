import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: { root: __dirname },
  agentRules: false,
  // The standalone demo creates durable session checkpoints from mount effects.
  reactStrictMode: false,
  poweredByHeader: false,
  env: {
    NEXT_PUBLIC_POLKU_PRODUCT: "omalang",
    NEXT_PUBLIC_POLKU_BUILD_ID: "open-1",
    NEXT_PUBLIC_OMALANG_SAMPLE: "1",
  },
  async rewrites() {
    return [{ source: "/content/qaa/:asset*", destination: "/sample-pack/:asset*" }];
  },
};

export default nextConfig;
