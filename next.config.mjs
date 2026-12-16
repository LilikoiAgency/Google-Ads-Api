/** @type {import('next').NextConfig} */
const nextConfig = {
    serverRuntimeConfig: {
      timeout: 60000, // 60 seconds timeout
    },
    async headers() {
      // The connector approval page must not be framed by another site.
      return [{ source: '/connect/:path*', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }];
    }
  };
  
  export default nextConfig;
  