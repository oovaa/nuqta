import { defineConfig, loadEnv } from 'vite';
import { resolve } from 'path';
import { cpSync, existsSync } from 'node:fs';

function copyAssetsPlugin() {
  return {
    name: 'copy-vanilla-assets',
    closeBundle() {
      const dirs = ['js', 'images', 'products'];
      for (const dir of dirs) {
        const src = resolve(__dirname, dir);
        const dest = resolve(__dirname, 'dist', dir);
        if (existsSync(src)) {
          cpSync(src, dest, { recursive: true, force: true });
        }
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  // api.js is copied verbatim into dist, so inject the env value via its existing window hooks.
  const env = loadEnv(mode, __dirname, 'VITE_');
  const apiBase = (env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '');
  const proxyTarget = env.VITE_API_PROXY_TARGET || 'http://localhost:4000';

  return {
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
          // The backend accepts login from this address only, so preview needs it too
          headers: { origin: 'http://localhost:5173' },
        },
      },
    },
    plugins: [
      {
        name: 'inject-api-base',
        transformIndexHtml() {
          return [
            {
              tag: 'script',
              injectTo: 'head-prepend',
              children: `window.__API_BASE__=${JSON.stringify(apiBase)};window.__MEDIA_BASE__=${JSON.stringify(apiBase + '/media')};`,
            },
          ];
        },
      },
      copyAssetsPlugin(),
    ],
    build: {
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'index.html'),
          shop: resolve(__dirname, 'shop.html'),
          product: resolve(__dirname, 'product.html'),
          cart: resolve(__dirname, 'cart.html'),
          checkout: resolve(__dirname, 'checkout.html'),
          payment: resolve(__dirname, 'payment.html'),
          track: resolve(__dirname, 'track.html'),
          account: resolve(__dirname, 'account.html'),
          login: resolve(__dirname, 'login.html'),
          register: resolve(__dirname, 'register.html'),
          about: resolve(__dirname, 'about.html'),
          policies: resolve(__dirname, 'policies.html'),
          tradeIn: resolve(__dirname, 'trade-in.html'),
          adminMain: resolve(__dirname, 'admin/index.html'),
          adminProducts: resolve(__dirname, 'admin/products.html'),
          adminCategories: resolve(__dirname, 'admin/categories.html'),
          adminOrders: resolve(__dirname, 'admin/orders.html'),
          adminShipping: resolve(__dirname, 'admin/shipping.html'),
          adminPayments: resolve(__dirname, 'admin/payments.html'),
          adminUsers: resolve(__dirname, 'admin/users.html'),
          adminParts: resolve(__dirname, 'admin/parts.html'),
          adminTradeIns: resolve(__dirname, 'admin/trade-ins.html'),
          adminReviews: resolve(__dirname, 'admin/reviews.html'),
        },
      },
    },
  };
});
