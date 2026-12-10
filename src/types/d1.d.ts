interface D1Result {
  success?: boolean;
  meta?: {
    changes?: number;
    last_row_id?: number;
  };
}

interface D1PreparedStatement {
  bind: (...args: unknown[]) => D1PreparedStatement;
  first: <T = Record<string, unknown>>() => Promise<T | null>;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[] }>;
  run: () => Promise<D1Result>;
}

interface D1Database {
  prepare: (query: string) => D1PreparedStatement;
  batch: (statements: D1PreparedStatement[]) => Promise<unknown[]>;
}

interface R2Object {
  key: string;
  size: number;
  uploaded?: Date;
}

interface R2Objects {
  objects: R2Object[];
  truncated: boolean;
  cursor?: string;
}

interface R2Bucket {
  put: (key: string, value: ArrayBuffer | string | ReadableStream, options?: { httpMetadata?: { contentType?: string; cacheControl?: string; contentDisposition?: string } }) => Promise<void>;
  get: (key: string) => Promise<{ text: () => Promise<string>, arrayBuffer: () => Promise<ArrayBuffer> } | null>;
  delete: (keys: string | string[]) => Promise<void>;
  list: (options?: { prefix?: string; limit?: number; cursor?: string }) => Promise<R2Objects>;
}
