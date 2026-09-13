import type { SearchRequest } from './search.ts';
import { allocate } from './search.ts';

self.onmessage = (event: MessageEvent<SearchRequest>) => {
    try {
        const result = allocate(
            event.data,
            (progress) => self.postMessage({ type: 'progress', progress }),
            (result) => self.postMessage({ type: 'candidate', result }),
        );
        self.postMessage({ type: 'result', result });
    } catch {
        self.postMessage({
            type: 'error',
            message:
                'The search could not finish. Your imported builds have not changed.',
        });
    }
};
