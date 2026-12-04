const baseUrl = process.env.NEXT_PUBLIC_SITE_URL || 
    (process.env.NODE_ENV === "production" ? "https://www.junkremovals.co.nz" : "http://localhost:3000");
    const siteName = "Junk Removals"

// bundle analyzer e
const withBundleAnalyzer = require('@next/bundle-analyzer')({
    enabled: process.env.ANALYZE === 'true',
})

/** @type {import('next').NextConfigp} */
const nextConfig = {
    async redirects() {
        return [{
            source: "/rubbish-removal-cost-auckland",
            destination: "/rubbish-removal-auckland",
            permanent: false, // Temporary while the pricing page is withdrawn.
        }];
    },
    // Keep verification builds from overwriting the running development server.
    distDir: process.env.NODE_ENV === "development" ? ".next-dev" : ".next",

    compiler: {
        // Enables the styled-components SWC transform
        styledComponents: true
    },
    images: {
        remotePatterns: [{
            protocol: 'https',
            hostname: 'data.webduel.co.nz',
            port: '',
            pathname: '/**'
        },
        {
            protocol: 'https',
            hostname: 'lh3.googleusercontent.com',
            port: '',
            pathname: '/**'
        }
        
    ],
    },
    env: {
        url: "https://data.webduel.co.nz",
        siteUrl: baseUrl,
        siteName: siteName,
        EMAIL_ADDRESS: process.env.EMAIL_ADDRESS,
        ADDRESS: process.env.ADDRESS,
    },

}

module.exports = withBundleAnalyzer(nextConfig)
