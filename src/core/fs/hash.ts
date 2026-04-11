import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

/**
 * Hash a file's content with SHA-256. Streams to avoid loading large files into memory.
 * Used as the file identity per §5.3 — rename/move of the same content is a no-op.
 */
export function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}
