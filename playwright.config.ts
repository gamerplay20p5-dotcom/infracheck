import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const port = 4317;
const dataDir = path.join(os.tmpdir(), `infracheck-e2e-${Date.now()}`);

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  workers: 1,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${port}`, locale: 'pt-BR', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  projects: [
    { name: 'computador', use: { viewport: { width: 1366, height: 900 } } },
    { name: 'celular', use: { ...devices['Pixel 7'] } },
  ],
  // Usa a versão compilada: rode `npm run build` antes.
  webServer: {
    command: 'node dist/server/server/index.js',
    url: `http://127.0.0.1:${port}/api/health`,
    env: { PORT: String(port), DATA_DIR: dataDir, ALLOW_SIGNUP: 'true', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_PROFILE: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '', LOCAL_AI_BASE_URL: '', OCR_ENGINE: '', DATABASE_URL: '' },
    reuseExistingServer: false,
  },
});
