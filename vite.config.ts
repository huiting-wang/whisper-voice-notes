import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ command, isPreview }) => ({
  // GitHub Pages 的網址帶有 repo 名稱，改 repo 名稱時要一併修改
  base: command === 'build' || isPreview ? '/whisper-voice-notes/' : '/',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // 新版本等 app 完全關閉後才啟用；自動重新整理會清掉錄音與逐字稿
      registerType: 'prompt',
      injectRegister: 'script-defer',
      manifest: {
        name: '錄音轉逐字稿與摘要',
        short_name: '語音筆記',
        description: '在裝置上辨識語音並整理重點，錄音與文字不會上傳。',
        lang: 'zh-Hant',
        display: 'standalone',
        theme_color: '#ffffff',
        background_color: '#1231b8',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // 只預存介面；模型與 ONNX Runtime 由 Transformers.js 自行快取
        globPatterns: ['**/*.{js,css,html,svg,png}'],
        maximumFileSizeToCacheInBytes: 5_000_000,
      },
    }),
  ],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@huggingface/transformers'] },
}));
