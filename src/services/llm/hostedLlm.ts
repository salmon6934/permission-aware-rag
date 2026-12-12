import { env } from '../../config/env.js';
import { metrics } from '../metrics.js';
import type { LLMProvider, GenerationOptions, LLMResponse } from './types.js';

export class HostedLLM implements LLMProvider {
  public readonly name: string;
  private readonly apiKey: string;
  private readonly provider: string;

  constructor(provider = env.LLM_PROVIDER, apiKey = env.LLM_API_KEY) {
    this.provider = provider.toLowerCase();
    this.apiKey = apiKey;
    this.name = `hosted-${this.provider}`;
  }

  public async generateAnswer(
    prompt: string,
    options: GenerationOptions = {}
  ): Promise<LLMResponse> {
    if (!this.apiKey) {
      throw new Error(`Missing LLM_API_KEY for provider '${this.provider}'. Configure LLM_API_KEY in .env`);
    }

    return await this.executeWithRetry(async () => {
      if (this.provider === 'groq') {
        return await this.callGroq(prompt, options);
      }
      // Default to Google Gemini (gemini-1.5-flash)
      return await this.callGemini(prompt, options);
    });
  }

  private async callGemini(prompt: string, options: GenerationOptions): Promise<LLMResponse> {
    const model = env.GEMINI_MODEL;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    const body: Record<string, unknown> = {
      contents: [
        {
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: options.temperature ?? 0.2,
        maxOutputTokens: options.maxTokens ?? 1024,
      },
    };

    if (options.systemPrompt) {
      body.systemInstruction = {
        parts: [{ text: options.systemPrompt }],
      };
    }

    const timeoutMs = options.timeoutMs ?? 30000;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(`Gemini API error (HTTP ${res.status}): ${errText}`) as Error & {
        status?: number;
        retryAfterMs?: number;
      };
      err.status = res.status;
      err.retryAfterMs = this.parseRetryAfterMs(res.headers.get('retry-after'));
      throw err;
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string }>;
        };
      }>;
    };

    const answer = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
    return {
      answer,
      model: `gemini/${model}`,
    };
  }

  private async callGroq(prompt: string, options: GenerationOptions): Promise<LLMResponse> {
    const model = env.GROQ_MODEL;
    const url = 'https://api.groq.com/openai/v1/chat/completions';

    const messages: Array<{ role: string; content: string }> = [];
    if (options.systemPrompt) {
      messages.push({ role: 'system', content: options.systemPrompt });
    }
    messages.push({ role: 'user', content: prompt });

    const body = {
      model,
      messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 1024,
    };

    const timeoutMs = options.timeoutMs ?? 30000;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(`Groq API error (HTTP ${res.status}): ${errText}`) as Error & {
        status?: number;
        retryAfterMs?: number;
      };
      err.status = res.status;
      err.retryAfterMs = this.parseRetryAfterMs(res.headers.get('retry-after'));
      throw err;
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string };
      }>;
    };

    const answer = data.choices?.[0]?.message?.content?.trim() || '';
    return {
      answer,
      model: `groq/${model}`,
    };
  }

  /**
   * Exponential backoff retry handler with jitter for rate limits (429) and timeouts.
   */
  public async executeWithRetry<T>(
    operation: () => Promise<T>,
    maxRetries = 3,
    initialDelayMs = 200
  ): Promise<T> {
    let attempt = 0;
    while (attempt <= maxRetries) {
      try {
        return await operation();
      } catch (err) {
        attempt++;
        const status = (err as Error & { status?: number }).status;
        const isRetryable =
          status === 429 ||
          status === 503 ||
          status === 504 ||
          (err instanceof Error &&
            (err.name === 'TimeoutError' ||
              err.name === 'AbortError' ||
              err.message.includes('fetch failed') ||
              err.message.includes('timeout') ||
              err.message.includes('ETIMEDOUT') ||
              err.message.includes('rate limit')));

        if (!isRetryable || attempt > maxRetries) {
          throw err;
        }

        // Honor Retry-After header when present, otherwise use jittered exponential backoff
        metrics.recordLlmRetry();
        const retryAfterMs = (err as Error & { retryAfterMs?: number }).retryAfterMs;
        const backoff = initialDelayMs * Math.pow(2, attempt - 1);
        const jitter = Math.random() * 50;
        const delayMs = retryAfterMs && retryAfterMs > 0 ? retryAfterMs : backoff + jitter;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    throw new Error('LLM operation failed after maximum retries');
  }

  private parseRetryAfterMs(headerVal: string | null): number | undefined {
    if (!headerVal) return undefined;
    const seconds = Number(headerVal.trim());
    if (!Number.isNaN(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, 30000);
    }
    return undefined;
  }
}
