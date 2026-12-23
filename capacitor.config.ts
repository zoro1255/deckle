import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.zoro1255.deckle',
  appName: 'Deckle',
  webDir: 'dist',
  backgroundColor: '#191715',
  server: {
    androidScheme: 'https',
  },
};

export default config;
