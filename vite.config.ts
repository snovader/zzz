import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

const proxy = { '/api': 'http://127.0.0.1:8765' };
// Google authorization uses a popup that must communicate with its opener.
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin-allow-popups' };
export default defineConfig({
    plugins: [preact()],
    server: {
        host: '127.0.0.1',
        port: 5173,
        strictPort: true,
        proxy,
        headers,
        fs: {
            strict: true,
            deny: ['.env', '.env.*', '**/.git/**', '**/data/**', '**/.venv/**'],
        },
    },
    preview: {
        host: '127.0.0.1',
        port: 5173,
        strictPort: true,
        proxy,
        headers,
    },
});
