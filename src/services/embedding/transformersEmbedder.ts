import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { EmbeddingProvider } from './types.js';

interface PendingJob {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

export class TransformersEmbedder implements EmbeddingProvider {
  public readonly dimensions: number = 384;
  public readonly modelName: string = 'Xenova/all-MiniLM-L6-v2';
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingJob>();

  private getWorker(): Worker {
    if (this.worker) {
      return this.worker;
    }

    const jsUrl = new URL('./embeddingWorker.js', import.meta.url);
    const tsUrl = new URL('./embeddingWorker.ts', import.meta.url);

    let workerUrl = jsUrl;
    let execArgv: string[] | undefined;

    if (!fs.existsSync(fileURLToPath(jsUrl)) && fs.existsSync(fileURLToPath(tsUrl))) {
      workerUrl = tsUrl;
      execArgv = ['--import', 'tsx'];
    }

    const worker = new Worker(workerUrl, execArgv ? { execArgv } : undefined);
    // Allow process to exit cleanly if no embedding jobs are in flight
    worker.unref();

    worker.on('message', (msg: { id: number; ok?: boolean; embeddings?: number[][]; error?: string }) => {
      const job = this.pending.get(msg.id);
      if (!job) return;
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
        job.reject(err);
      }
      this.pending.clear();
      this.worker = null;
    });

    worker.on('exit', (code) => {
      if (code !== 0 && this.pending.size > 0) {
        for (const [, job] of this.pending) {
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
    const worker = this.getWorker();
    const id = this.nextId++;
    worker.ref();

    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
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
    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
      this.pending.clear();
    }
  }
}
