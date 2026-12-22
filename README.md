# CartPress

**An image optimization and asset management workspace for e-commerce.**

CartPress helps developers and Shopify merchants optimize storefront images, evaluate compression quality, generate responsive assets and manage media through a unified web interface.

## Features

- Batch image optimization with configurable size and quality targets.
- WebP, AVIF, JPEG and PNG output formats.
- Adaptive quality selection and dimension reduction.
- Original and optimized image comparison with PSNR-based fidelity estimation.
- Responsive image variants for multiple viewport sizes.
- ZIP exports containing optimized images, asset manifests and responsive HTML snippets.
- Shopify integration through OAuth and the Admin GraphQL API.
- Remote image fetching with SSRF protection and download limits.

## Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Tailwind CSS |
| Backend | Node.js, Express |
| Image Processing | Sharp, libvips |
| Integration | Shopify Admin GraphQL API, OAuth |
| Build Tools | Vite, npm |
| Export | JSZip |

## Architecture

```mermaid
flowchart TD
    A[React Workspace] --> B[Express API]
    B --> C[Image Optimization Engine]
    B --> D[Shopify Integration]
    C --> E[Safe Remote Fetching]
    C --> F[Image Cache]
    F --> G[Preview and ZIP Export]
    D --> H[Shopify Admin API]
    F --> D
```

## Getting Started

### Prerequisites

- Node.js 24 LTS
- npm
- Shopify application credentials for optional store integration

### Installation

```bash
git clone https://github.com/rakes-dev/cartpress.git
cd cartpress
npm ci
npm run dev
```

Open http://localhost:3000.

Local image uploads, optimization and ZIP exports are available without Shopify credentials.

## Shopify Configuration

Copy `.env.example` to `.env` and configure:

```env
SHOPIFY_CLIENT_ID=your_client_id
SHOPIFY_CLIENT_SECRET=your_client_secret
APP_URL=http://localhost:3000
```

Register the following OAuth callback URL in your Shopify application:

```text
http://localhost:3000/api/shopify/oauth/callback
```

Connect a store through the CartPress workspace.

Never commit application credentials or access tokens.

## Optimization Workflow

1. Upload images or import media from Shopify.
2. Configure the optimization policy.
3. Process selected assets.
4. Inspect image quality and file-size savings.
5. Export optimized files or upload them to a connected Shopify store.

## Project Structure

```text
cartpress/
├── src/
│   ├── components/
│   ├── utils/
│   ├── App.tsx
│   └── types.ts
├── server/
│   ├── optimizer.ts
│   ├── shopify.ts
│   ├── shopifyAdmin.ts
│   └── ssrf.ts
├── server.ts
├── package.json
└── vite.config.ts
```

## Build

```bash
npm run lint
npm run build
```

Start the production-mode server with `NODE_ENV=production` and `npm start`.

## Current Limitations

- Optimized assets are stored in an in-memory cache.
- Animated and multipage images are unsupported.
- PSNR provides an approximate fidelity measurement.
- Public deployments require additional authentication, rate limiting and resource controls.
- Shopify write operations should be tested against a development store before production use.

## Roadmap

- Persistent object storage and asset ownership.
- Background processing and bounded job queues.
- Automated unit and integration tests.
- CI/CD and containerized deployment.
- Optimization benchmarks and performance monitoring.

## Author

Rakesh Sardar

[GitHub](https://github.com/rakes-dev) · [LinkedIn](https://linkedin.com/in/rakesh-sardar-763a40217)
