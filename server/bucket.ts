// The private bucket (Phase 7, architecture.md §9, §11): any S3-compatible
// store (R2 in production, MinIO in dev and CI) reached only through S3_*
// and aws4fetch. No app imports, so db/seed can use it too.
import { AwsClient } from "aws4fetch";

type Bucket = { client: AwsClient; base: string };
let bucket: Bucket | null | undefined;

/** The bucket from S3_ENDPOINT, S3_BUCKET, S3_KEY and S3_SECRET, or null when any is missing. */
export function storage(): Bucket | null {
  if (bucket !== undefined) return bucket;
  const { S3_ENDPOINT: endpoint, S3_BUCKET: name, S3_KEY: key, S3_SECRET: secret } = process.env;
  bucket =
    endpoint && name && key && secret
      ? // Path-style URLs work on R2 and MinIO alike; R2's region is "auto".
        { client: new AwsClient({ accessKeyId: key, secretAccessKey: secret, service: "s3", region: "auto" }), base: `${endpoint.replace(/\/+$/, "")}/${encodeURIComponent(name)}` }
      : null;
  return bucket;
}

const need = () => {
  const b = storage();
  if (!b) throw new Error("storage_unavailable");
  return b;
};
const objectUrl = (b: Bucket, key: string) => `${b.base}/${key.split("/").map(encodeURIComponent).join("/")}`;
export const fileKey = (workspaceId: string, fileId: string) => `ws/${workspaceId}/${fileId}`;

/** Stores `body` (exactly `length` bytes) at `key`. The upload fails, storing nothing, if the stream errors. */
export async function putObject(key: string, body: ReadableStream<Uint8Array> | Uint8Array, length: number, type: string): Promise<void> {
  const b = need();
  const req = await b.client.sign(objectUrl(b, key), { method: "PUT", body: body as unknown as RequestInit["body"], headers: { "content-length": String(length), "content-type": type } });
  const res = await fetch(req, { duplex: "half" } as RequestInit);
  await res.body?.cancel();
  if (!res.ok) throw new Error(`bucket put ${res.status}`);
}

/** The object's response (its body streams), or null when it isn't there. 304 passes through. */
export async function getObject(key: string, ifNoneMatch?: string | null): Promise<Response | null> {
  const b = need();
  const res = await b.client.fetch(objectUrl(b, key), ifNoneMatch ? { headers: { "if-none-match": ifNoneMatch } } : undefined);
  if (res.status === 404) return null;
  if (!res.ok && res.status !== 304) throw new Error(`bucket get ${res.status}`);
  return res;
}

export async function deleteObject(key: string): Promise<void> {
  const b = need();
  const res = await b.client.fetch(objectUrl(b, key), { method: "DELETE" });
  await res.body?.cancel();
  if (!res.ok && res.status !== 404) throw new Error(`bucket delete ${res.status}`);
}
