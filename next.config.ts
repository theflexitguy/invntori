import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Silence firebase/undici warnings during build
  serverExternalPackages: [],
  async headers() {
    return [
      {
        // The bot Connect page must never be framed (clickjacking on Allow) or cached.
        source: "/oauth/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "Cache-Control", value: "no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default nextConfig;
