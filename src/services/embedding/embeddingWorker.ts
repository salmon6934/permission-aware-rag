import { parentPort } from 'node:worker_threads';
import { pipeline, env as transformersEnv } from '@xenova/transformers';

if (process.env.TRANSFORMERS_CACHE) {
  transformersEnv.cacheDir = process.env.TRANSFORMERS_CACHE;
}

interface WorkerRequest {
  id: number;
  type: 'init' | 'embed';
  modelName: string;
  texts?: string[];
}

let pipe: Awaited<ReturnType<typeof pipeline>> | null = null;
let initPromise: Promise<void> | null = null;

async function ensureInitialized(modelName: string): Promise<void> {
  if (pipe) return;
  if (!initPromise) {
    initPromise = (async () => {
      pipe = await pipeline('feature-extraction', modelName);
    })();
  }
  await initPromise;
}

if (parentPort) {
  parentPort.on('message', async (msg: WorkerRequest) => {
    try {
      await ensureInitialized(msg.modelName);
      if (!pipe) {
        throw new Error('Embedder pipeline failed to initialize in worker');
      }

      if (msg.type === 'init') {
        parentPort!.postMessage({ id: msg.id, ok: true });
        return;
      }

      const texts = msg.texts ?? [];
      const embeddings: number[][] = [];
      for (const text of texts) {
        const output = await (pipe as (t: string, opts?: unknown) => Promise<{ data: Float32Array }>)(
          text,
          { pooling: 'mean', normalize: true }
        );
        embeddings.push(Array.from(output.data).slice(0, 384));
      }

      parentPort!.postMessage({ id: msg.id, embeddings });
    } catch (err) {
      parentPort!.postMessage({
        id: msg.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
