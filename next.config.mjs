/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    // UploadThing serves files from utfs.io or from <appId>.ufs.sh
    remotePatterns: [
      { protocol: 'https', hostname: 'utfs.io' },
      { protocol: 'https', hostname: '*.ufs.sh' },
    ],
  },
};

export default nextConfig;
