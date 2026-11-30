# CartPress

CartPress is a web app for optimizing product and storefront images. Upload local images or connect a Shopify store, process assets in batches, compare results, and export a ZIP or push optimized images back to Shopify.

## Features

- **Batch optimization** with configurable file-size targets, maximum dimensions, encoder quality, and metadata stripping. Choose WebP, AVIF, JPEG, PNG, or Auto mode, which compares WebP and AVIF.
- **Fidelity inspection** with original and optimized previews, dimensions, file sizes, and a PSNR comparison.
- **Responsive exports** with optional 480w, 960w, and 1600w variants where the optimized image is wide enough. The ZIP includes an asset manifest and HTML snippets.
- **Shopify integration** with OAuth and the Admin GraphQL API. Import media from products, collections, and Content > Files, then send optimized images to a supported destination.

## Run locally

Use Node.js 24 LTS and npm. From the repository root, run:

```sh
npm install
npm run dev
```

Open **http://localhost:3000**. Local uploads and ZIP export are available without Shopify credentials.

1. Open **Fetcher** and choose **Upload Local**, or connect Shopify and fetch store media.
2. Set an optimization policy, then process individual assets or a batch from **Batch Queue**.
3. Compare the results in **Inspector**. Select optimized assets for **Export ZIP**, or use **Shopify Pipeline** to push them to a connected store.

Local uploads accept up to 50 files at a time, with a 25 MiB limit per file. Animated and multipage images are unsupported. Optimized files live in an in-memory cache, so download or export them before restarting the server.

## Connect Shopify

1. Copy `.env.example` to `.env` in the repository root.
2. Set `SHOPIFY_CLIENT_ID` and `SHOPIFY_CLIENT_SECRET` to your Shopify app credentials. Set `APP_URL` to the exact origin where you open CartPress. The local default is `http://localhost:3000`.
3. Register the CartPress callback in your Shopify app's allowed redirect URLs. For the local default, use `http://localhost:3000/api/shopify/oauth/callback`.
4. Restart CartPress. In **Fetcher**, enter your store's `myshopify.com` domain and select **Connect Shopify Store**.

CartPress requests `read_products`, `write_products`, `read_files`, and `write_files`. Keep credentials in `.env`, which Git ignores.

## Build and run

```sh
npm run lint
npm run build
```

Run the Express server with `NODE_ENV=production` so it serves the built frontend from `dist/`. Set `PORT` to override port 3000.

**PowerShell**

```powershell
$env:NODE_ENV = 'production'
npm start
```

**Bash**

```bash
NODE_ENV=production npm start
```

## Project layout

| Path | Purpose |
| --- | --- |
| [`src/`](src/) | React and TypeScript workspace UI |
| [`server.ts`](server.ts) | Express API, ZIP export, and frontend serving |
| [`server/optimizer.ts`](server/optimizer.ts) | Sharp encoding, fidelity scoring, and image cache |
| [`server/shopifyAdmin.ts`](server/shopifyAdmin.ts) | Shopify OAuth, GraphQL imports, and media uploads |
| [`server/ssrf.ts`](server/ssrf.ts) | Public URL validation and bounded remote downloads |
