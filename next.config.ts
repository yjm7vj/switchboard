import type { NextConfig } from 'next';

const config: NextConfig = {
  // Pin the root so Next does not pick up lockfiles from parent folders.
  turbopack: { root: import.meta.dirname },
};

export default config;
