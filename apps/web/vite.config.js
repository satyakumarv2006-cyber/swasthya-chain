import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [VitePWA({
    registerType: 'autoUpdate',
    manifest: {
      name: 'SwasthyaChain',
      short_name: 'SwasthyaChain',
      display: 'standalone',
      theme_color: '#095d56',
      background_color: '#ffffff',
      icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' }],
    },
  })],
  server: { proxy: { '/api': 'http://localhost:3000' } },
})
