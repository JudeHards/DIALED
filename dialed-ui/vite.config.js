import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  // Consume shared TypeScript directly in Vite; Express uses its compiled CommonJS build.
  resolve: { alias: { '@dialed/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)) } },
  build: { rollupOptions: { output: { manualChunks: { supabase: ['@supabase/supabase-js'] } } } },
  test: { environment: 'node', include: ['test/**/*.test.{js,jsx}', 'src/**/*.test.{js,jsx}'] },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      workbox: { importScripts: ['push-sw.js'], navigateFallbackDenylist: [/^\/api(?:\/|$)/, /^\/health(?:\/|$)/] },
      includeAssets: ['icon-192.svg', 'icon-512.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Dialed - Workout Tracker',
        short_name: 'Dialed',
        description: 'Your training, simplified. Track workouts and manage routines.',
        theme_color: '#0b1114',
        background_color: '#0b1114',
        // A stable identity: the installed app survives start_url or hosting changes.
        id: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait-primary',
        start_url: '/',
        categories: ['health', 'fitness', 'sports'],
        // Icons and launch screens come from scripts/generate-pwa-assets.mjs.
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          // Full-bleed with the mark inside the 80% safe zone, for adaptive icon masks.
          { src: 'icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ],
        // Long-press menu on the home-screen icon (Android and desktop installs;
        // iOS does not read manifest shortcuts yet, so this is pure enhancement).
        shortcuts: [
          { name: 'Start a workout', short_name: 'Start', url: '/start-workout', icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }] },
          { name: 'Routines', url: '/routines', icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }] },
          { name: 'Workout history', short_name: 'History', url: '/workout', icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }] }
        ]
      }
    })
  ],
})
