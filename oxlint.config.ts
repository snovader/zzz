import oxlint from '@snovader/oxc-config/oxlint';
import preact from '@snovader/oxc-config/oxlint/preact';
import { defineConfig } from 'oxlint';

export default defineConfig({
    extends: [oxlint, preact],
    ignorePatterns: ['dist'],
    rules: {
        // Messages go to workers and a BroadcastChannel, whose `postMessage`
        // takes no target origin. Nothing posts to a window.
        'unicorn/require-post-message-target-origin': 'off',
        // Vite bundles a stylesheet that is imported for its effect
        'import/no-unassigned-import': ['error', { allow: ['**/*.css'] }]
    },
    overrides: [
        {
            // node:test's `test` returns a promise, which its runner awaits
            files: ['tests/**/*.test.mjs'],
            rules: {
                'typescript/no-floating-promises': 'off'
            }
        },
        {
            // The tests and the development script are JavaScript, whose
            // parameters have no annotations, so their values are typed `any`
            files: ['**/*.mjs'],
            rules: {
                'typescript/no-unsafe-argument': 'off',
                'typescript/no-unsafe-assignment': 'off',
                'typescript/no-unsafe-call': 'off',
                'typescript/no-unsafe-member-access': 'off',
                'typescript/no-unsafe-return': 'off'
            }
        }
    ]
});
