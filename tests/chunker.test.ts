import { describe, it, expect } from 'vitest';
import { chunkText } from '../src/ingestion/chunker.js';

describe('Day 3: Text Chunker Unit Tests', () => {
  it('returns an empty array for empty or whitespace-only text', () => {
    expect(chunkText('')).toEqual([]);
    expect(chunkText('   \n\t  ')).toEqual([]);
  });

  it('returns a single chunk when text is shorter than chunkSize', () => {
    const text = 'Short document explaining multi-tenant isolation.';
    const chunks = chunkText(text, { chunkSize: 200, overlap: 20 });

    expect(chunks.length).toBe(1);
    expect(chunks[0].index).toBe(0);
    expect(chunks[0].text).toBe(text);
    expect(chunks[0].charStart).toBe(0);
    expect(chunks[0].charEnd).toBe(text.length);
  });

  it('splits long text into multiple sequential chunks with overlap', () => {
    // Generate text of ~1000 characters
    const sentences = [
      'The permission-aware RAG system provides zero-leakage isolation between tenants.',
      'Every vector chunk is stamped with allowed roles and sensitivity clearance.',
      'PostgreSQL evaluates Row Level Security policies on every connection checkout.',
      'Transactions enforce transaction-local tenant context using set_config.',
      'In-process embeddings eliminate external vector database dependencies.',
      'The audit log calculates deterministic SHA-256 hash chains per tenant.',
      'Database triggers block any unauthorized modification or deletion of audit records.',
    ];
    const fullText = sentences.join(' ');

    const chunks = chunkText(fullText, { chunkSize: 250, overlap: 50 });

    expect(chunks.length).toBeGreaterThan(1);

    // Verify ordering and continuity
    for (let i = 0; i < chunks.length; i++) {
      expect(chunks[i].index).toBe(i);
      expect(chunks[i].text.length).toBeGreaterThan(0);
      expect(chunks[i].charEnd).toBeGreaterThan(chunks[i].charStart);
    }

    // Verify overlap between chunk 0 and chunk 1
    expect(chunks[1].charStart).toBeLessThan(chunks[0].charEnd);
  });

  it('prefers breaking at paragraph boundaries', () => {
    const p1 = 'First paragraph describing the system requirements and setup.';
    const p2 = 'Second paragraph detailing security policies and role enforcement.';
    const p3 = 'Third paragraph outlining audit log hash verification.';
    const fullText = `${p1}\n\n${p2}\n\n${p3}`;

    const chunks = chunkText(fullText, { chunkSize: 120, overlap: 20 });

    expect(chunks.length).toBeGreaterThan(1);
    // At least one chunk should cleanly end with p1 or p2
    expect(chunks[0].text).toContain(p1);
  });

  it('handles very long uninterrupted strings without infinite loops', () => {
    const longToken = 'a'.repeat(800);
    const chunks = chunkText(longToken, { chunkSize: 200, overlap: 30 });

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].text.length).toBeLessThanOrEqual(200);
  });

  it('splits by Markdown headings and prepends document and section context', () => {
    const markdown = [
      '# Apex Global Propulsion Specs',
      'Overview of the cryo-vacuum propulsion program.',
      '',
      '## Optical Cavity & Power Draw',
      'Primary laser cavity wavelength is 1064 nm with 42.5 kW bus power.',
      '',
      '### Thermal Limits',
      'Thermal rejection limit is 1.8 kW via liquid helium heat exchanger.',
    ].join('\n');

    const chunks = chunkText(markdown, { filename: 'propulsion.md', chunkSize: 900 });

    expect(chunks.length).toBe(3);
    expect(chunks[0].sectionHeading).toBe('Apex Global Propulsion Specs');
    expect(chunks[0].text).toContain('[Doc: propulsion.md | Section: Apex Global Propulsion Specs]');

    expect(chunks[1].sectionHeading).toBe('Apex Global Propulsion Specs > Optical Cavity & Power Draw');
    expect(chunks[1].text).toContain(
      '[Doc: propulsion.md | Section: Apex Global Propulsion Specs > Optical Cavity & Power Draw]'
    );

    expect(chunks[2].sectionHeading).toBe(
      'Apex Global Propulsion Specs > Optical Cavity & Power Draw > Thermal Limits'
    );
    expect(chunks[2].text).toContain('1.8 kW');
  });

  it('keeps contextual chunks within default 900-char budget for MiniLM-L6-v2', () => {
    const paragraph = 'Quantum photonics telemetry measures cryo-vacuum stability at 4.2 Kelvin. '.repeat(25);
    const chunks = chunkText(`# Telemetry\n${paragraph}`, { filename: 'telemetry.md' });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(960);
      expect(chunk.text).toContain('[Doc: telemetry.md | Section: Telemetry]');
    }
  });
});
