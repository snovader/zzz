import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const children = [
    spawn('uv', ['run', '--locked', 'python', 'scripts/server.py'], {
        cwd,
        stdio: 'inherit'
    }),
    spawn(
        process.execPath,
        [
            'node_modules/vite/bin/vite.js',
            ...(process.argv.includes('--preview') ? ['preview'] : [])
        ],
        { cwd, stdio: 'inherit' }
    )
];
let stopping = false;
function stop(code = 0) {
    if (stopping) {
        return;
    }
    stopping = true;
    for (const child of children) {
        child.kill('SIGTERM');
    }
    process.exitCode = code;
}
for (const child of children) {
    child.on('exit', code => stop(code ?? 0));
    child.on('error', () => {
        console.error(
            'Could not start a local service. Check that uv and Node are installed.'
        );
        stop(1);
    });
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
