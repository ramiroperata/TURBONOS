import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  outputFileTracingIncludes: {
    "/api/equity/company/*": [
      "./src/data/equity/us_financials.json",
      "./src/data/equity/foreign_financials.json",
    ],
    "/api/equity/statements/*": [
      "./src/data/equity/us_financials.json",
      "./src/data/equity/foreign_financials.json",
    ],
    "/api/equity/valuation/*": ["./src/data/equity/us_history.json"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
