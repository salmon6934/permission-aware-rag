export interface ChunkOptions {
  /** Target maximum character length per chunk (default: 900 chars ~ 225 tokens for MiniLM-L6-v2) */
  chunkSize?: number;
  /** Overlap character length between consecutive chunks (default: 120 chars ~ 30 tokens) */
  overlap?: number;
  /** Optional source filename prepended as deterministic document context */
  filename?: string;
  /** Whether to prepend [Doc: ... | Section: ...] context headers when available (default: true) */
  includeContextPrefix?: boolean;
}

export interface TextChunk {
  index: number;
  text: string;
  sectionHeading: string;
  charStart: number;
  charEnd: number;
}

const DEFAULT_CHUNK_SIZE = 900; // ~225 tokens (fits within all-MiniLM-L6-v2 256-token window)
const DEFAULT_OVERLAP = 120;    // ~30 tokens

interface DocumentSection {
  headingPath: string;
  text: string;
  offsetStart: number;
}

/**
 * Splits a document into logical sections by Markdown headings (# .. ######),
 * preserving character offsets and hierarchical heading paths.
 */
function extractSections(trimmedText: string): DocumentSection[] {
  const lines = trimmedText.split('\n');
  const headingStack: Array<{ level: number; title: string }> = [];
  const sections: DocumentSection[] = [];

  let currentLines: string[] = [];
  let currentOffsetStart = 0;
  let currentHeadingPath = '';
  let cursor = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineWithNewlineLen = line.length + (i < lines.length - 1 ? 1 : 0);
    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line.trim());

    if (headingMatch) {
      // Flush previous section if it has non-whitespace content
      const prevBody = currentLines.join('\n').trim();
      if (prevBody.length > 0) {
        sections.push({
          headingPath: currentHeadingPath,
          text: prevBody,
          offsetStart: currentOffsetStart,
        });
      }

      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, title });

      currentHeadingPath = headingStack.map((h) => h.title).join(' > ');
      currentLines = [line];
      currentOffsetStart = cursor;
    } else {
      if (currentLines.length === 0) {
        currentOffsetStart = cursor;
      }
      currentLines.push(line);
    }

    cursor += lineWithNewlineLen;
  }

  const finalBody = currentLines.join('\n').trim();
  if (finalBody.length > 0) {
    sections.push({
      headingPath: currentHeadingPath,
      text: finalBody,
      offsetStart: currentOffsetStart,
    });
  }

  return sections;
}

function buildContextPrefix(filename?: string, headingPath?: string): string {
  const cleanFile = filename?.trim();
  const cleanHeading = headingPath?.trim();

  if (cleanFile && cleanHeading) {
    return `[Doc: ${cleanFile} | Section: ${cleanHeading}]\n`;
  }
  if (cleanFile) {
    return `[Doc: ${cleanFile}]\n`;
  }
  if (cleanHeading) {
    return `[Section: ${cleanHeading}]\n`;
  }
  return '';
}

function splitSectionBody(
  body: string,
  offsetBase: number,
  maxBodySize: number,
  overlap: number
): Array<{ text: string; charStart: number; charEnd: number }> {
  if (body.length <= maxBodySize) {
    return [
      {
        text: body,
        charStart: offsetBase,
        charEnd: offsetBase + body.length,
      },
    ];
  }

  const slices: Array<{ text: string; charStart: number; charEnd: number }> = [];
  let currentStart = 0;

  while (currentStart < body.length) {
    const targetEnd = currentStart + maxBodySize;

    if (targetEnd >= body.length) {
      const chunkContent = body.slice(currentStart).trim();
      if (chunkContent.length > 0) {
        slices.push({
          text: chunkContent,
          charStart: offsetBase + currentStart,
          charEnd: offsetBase + body.length,
        });
      }
      break;
    }

    const searchWindowStart = Math.max(
      currentStart + Math.min(overlap, Math.floor(maxBodySize / 2)),
      targetEnd - Math.floor(maxBodySize * 0.3)
    );
    const searchSlice = body.slice(searchWindowStart, targetEnd + 80);

    let breakOffset = -1;

    // 1. Prefer paragraph break (\n\n)
    const paraIdx = searchSlice.lastIndexOf('\n\n');
    if (paraIdx !== -1) {
      breakOffset = searchWindowStart + paraIdx + 2;
    } else {
      // 2. Prefer sentence or line boundary
      const sentenceRegex = /([.?!]\s+|\n)/g;
      let match: RegExpExecArray | null;
      let lastMatchIdx = -1;
      let lastMatchLen = 0;

      while ((match = sentenceRegex.exec(searchSlice)) !== null) {
        if (searchWindowStart + match.index <= targetEnd + 40) {
          lastMatchIdx = match.index;
          lastMatchLen = match[0].length;
        }
      }

      if (lastMatchIdx !== -1) {
        breakOffset = searchWindowStart + lastMatchIdx + lastMatchLen;
      } else {
        // 3. Fallback to space
        const spaceIdx = searchSlice.lastIndexOf(' ');
        if (spaceIdx !== -1) {
          breakOffset = searchWindowStart + spaceIdx + 1;
        }
      }
    }

    const finalEnd = breakOffset > currentStart ? Math.min(breakOffset, body.length) : targetEnd;
    const chunkContent = body.slice(currentStart, finalEnd).trim();

    if (chunkContent.length > 0) {
      slices.push({
        text: chunkContent,
        charStart: offsetBase + currentStart,
        charEnd: offsetBase + finalEnd,
      });
    }

    currentStart = Math.max(currentStart + 1, finalEnd - overlap);
  }

  return slices;
}

/**
 * Splits text into structure-aware, contextual chunks preserving Markdown heading hierarchies,
 * paragraph/sentence boundaries, and a target size aligned with MiniLM's 256-token window.
 */
export function chunkText(text: string, options: ChunkOptions = {}): TextChunk[] {
  const trimmed = text.trim();
  if (!trimmed) {
    return [];
  }

  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const overlap = Math.min(options.overlap ?? DEFAULT_OVERLAP, Math.floor(chunkSize / 2));
  const includeContextPrefix = options.includeContextPrefix ?? true;

  const sections = extractSections(trimmed);
  const chunks: TextChunk[] = [];

  for (const section of sections) {
    const prefix = includeContextPrefix
      ? buildContextPrefix(options.filename, section.headingPath)
      : '';
    const maxBodySize = Math.max(80, chunkSize - prefix.length);
    const effectiveOverlap = Math.min(overlap, Math.floor(maxBodySize / 2));

    const bodySlices = splitSectionBody(
      section.text,
      section.offsetStart,
      maxBodySize,
      effectiveOverlap
    );

    for (const slice of bodySlices) {
      chunks.push({
        index: chunks.length,
        text: prefix ? `${prefix}${slice.text}` : slice.text,
        sectionHeading: section.headingPath,
        charStart: slice.charStart,
        charEnd: slice.charEnd,
      });
    }
  }

  return chunks;
}
