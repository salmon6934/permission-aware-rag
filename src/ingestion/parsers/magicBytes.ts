/**
 * Validates file buffer magic bytes against the declared MIME type
 * to prevent spoofed Content-Type uploads (e.g. an executable renamed to .pdf).
 */
export function verifyMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (!buffer || buffer.length === 0) {
    return false;
  }

  const normalizedMime = mimeType.toLowerCase();

  if (normalizedMime === 'application/pdf') {
    // PDF header: %PDF- (0x25 0x50 0x44 0x46 0x2D)
    return buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }

  if (normalizedMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    // DOCX is a ZIP container: PK\x03\x04 (0x50 0x4B 0x03 0x04)
    return (
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      buffer[2] === 0x03 &&
      buffer[3] === 0x04
    );
  }

  if (normalizedMime === 'text/plain' || normalizedMime === 'text/markdown') {
    // Reject binary files containing NUL bytes or PE/ELF/ZIP magic headers
    if (buffer.includes(0x00)) {
      return false;
    }
    if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
      // MZ (Windows PE executable)
      return false;
    }
    if (
      buffer.length >= 4 &&
      buffer[0] === 0x7f &&
      buffer[1] === 0x45 &&
      buffer[2] === 0x4c &&
      buffer[3] === 0x46
    ) {
      // ELF binary
      return false;
    }
    return true;
  }

  return false;
}
