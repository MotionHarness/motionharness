import { buildSceneArtifact } from './artifact.js';

console.log = (...values: unknown[]) => console.error(...values);

interface CompatRequest {
  version: number;
  projectRoot: string;
  directory: string;
  performance?: boolean;
  cacheKey?: string;
  runtimeEntryVersion?: string;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 1024 * 1024) throw new Error('Build request too large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  let response: { version: 1; result?: unknown; error?: string };
  try {
    let request: CompatRequest;
    if (process.argv.length >= 4) {
      request = {
        version: 1,
        projectRoot: process.argv[2]!,
        directory: process.argv[3]!,
      };
    } else {
      request = JSON.parse(await readStdin()) as CompatRequest;
    }
    if (request.version !== 1) throw new Error('Incompatible scene builder protocol version');
    const result = await buildSceneArtifact({
      projectRoot: request.projectRoot,
      directory: request.directory,
      performance: request.performance,
      cacheKey: request.cacheKey,
      runtimeEntryVersion: request.runtimeEntryVersion,
    });
    response = { version: 1, result };
  } catch (error) {
    response = {
      version: 1,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(`${JSON.stringify(response)}\n`, error => (error ? reject(error) : resolve()));
  });
  if (response.error) process.exitCode = 1;
}

void main();
