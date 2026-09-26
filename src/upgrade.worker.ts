import type { UpgradeRequest } from './upgrade-potential.ts';
import { suggestUpgrades } from './upgrade-potential.ts';

self.onmessage = (event: MessageEvent<UpgradeRequest>) => {
    try {
        const result = suggestUpgrades(event.data, (message) =>
            self.postMessage({ type: 'progress', message }),
        );
        self.postMessage({ type: 'result', result });
    } catch {
        self.postMessage({
            type: 'error',
            message: 'Upgrade analysis could not finish. Try fewer agents.',
        });
    }
};
