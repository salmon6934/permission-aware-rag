import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { EmbeddingProvider } from './types.js';

interface PendingJob {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface TransformersEmbedderOptions {
  maxQueueSize?: number;
  jobTimeoutMs?: number;
}

export class TransformersEmbedder implements EmbeddingProvider {
  public readonly dimensions: number = 384;
  public readonly modelName: string = 'Xenova/all-MiniLM-L6-v2';
  private readonly maxQueueSize: number;
  private readonly jobTimeoutMs: number;
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingJob>();

  constructor(options: TransformersEmbedderOptions = {}) {
    this.maxQueueSize = options.maxQueueSize ?? 64;
    this.jobTimeoutMs = options.jobTimeoutMs ?? 30000;
  }

  public get activeQueueSize(): number {
    return this.pending.size;
  }

  public get hasActiveWorker(): boolean {
    return this.worker !== null;
  }

  private getWorker(): Worker {
    if (this.worker) {
      return this.worker;
    }

    const localJsUrl = new URL('./embeddingWorker.js', import.meta.url);
    const distJsUrl = new URL('../../../dist/src/services/embedding/embeddingWorker.js', import.meta.url);
    const tsUrl = new URL('./embeddingWorker.ts', import.meta.url);

    let workerUrl = localJsUrl;
    let execArgv: string[] | undefined;

    if (fs.existsSync(fileURLToPath(localJsUrl))) {
      workerUrl = localJsUrl;
    } else if (fs.existsSync(fileURLToPath(distJsUrl))) {
      workerUrl = distJsUrl;
    } else if (fs.existsSync(fileURLToPath(tsUrl))) {
      workerUrl = tsUrl;
      const require = createRequire(import.meta.url);
      const tsxLoaderUrl = pathToFileURL(require.resolve('tsx')).href;
      execArgv = ['--import', tsxLoaderUrl];
    }

    const worker = new Worker(workerUrl, execArgv ? { execArgv } : undefined);
    // Allow process to exit cleanly if no embedding jobs are in flight
    worker.unref();

    worker.on('message', (msg: { id: number; ok?: boolean; embeddings?: number[][]; error?: string }) => {
      const job = this.pending.get(msg.id);
      if (!job) return;
      clearTimeout(job.timer);
      this.pending.delete(msg.id);

      if (this.pending.size === 0) {
        worker.unref();
      }

      if (msg.error) {
        job.reject(new Error(msg.error));
      } else if (msg.embeddings !== undefined) {
        job.resolve(msg.embeddings);
      } else {
        job.resolve(msg.ok);
      }
    });

    worker.on('error', (err) => {
      for (const [, job] of this.pending) {
        clearTimeout(job.timer);
        job.reject(err);
      }
      this.pending.clear();
      this.worker = null;
    });

    worker.on('exit', (code) => {
      if (code !== 0 && this.pending.size > 0) {
        for (const [, job] of this.pending) {
          clearTimeout(job.timer);
          job.reject(new Error(`Embedding worker exited unexpectedly with code ${code}`));
        }
        this.pending.clear();
      }
      this.worker = null;
    });

    this.worker = worker;
    return worker;
  }

  private dispatch<T>(payload: { type: 'init' | 'embed'; texts?: string[] }): Promise<T> {
    if (this.pending.size >= this.maxQueueSize) {
      const err = new Error(
        `Embedding worker queue capacity exceeded (maxQueueSize=${this.maxQueueSize})`
      ) as Error & { statusCode?: number };
      err.statusCode = 503;
      return Promise.reject(err);
    }

    const worker = this.getWorker();
    const id = this.nextId++;
    worker.ref();

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          if (this.pending.size === 0) {
            this.worker?.unref();
          }
          const err = new Error(`Embedding worker job ${id} timed out after ${this.jobTimeoutMs}ms`) as Error & {
            statusCode?: number;
          };
          err.statusCode = 503;
          reject(err);
        }
      }, this.jobTimeoutMs);

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      worker.postMessage({
        id,
        modelName: this.modelName,
        ...payload,
      });
    });
  }

  public async init(): Promise<void> {
    await this.dispatch<boolean>({ type: 'init' });
  }

  public async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    return await this.dispatch<number[][]>({ type: 'embed', texts });
  }

  public async terminate(): Promise<void> {
    for (const [, job] of this.pending) {
      clearTimeout(job.timer);
      job.reject(new Error('Embedding worker terminated'));
    }
    this.pending.clear();
    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
    }
  }
}
