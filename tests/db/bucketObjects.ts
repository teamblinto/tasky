// The keys of a file's objects in the test bucket. Each upload attempt has its
// own key, so a test can't compute it: "nothing stored" means none under the id.
import { AwsClient } from "aws4fetch";

export async function objectsOf(workspaceId: string, fileId: string): Promise<string[]> {
  const { S3_ENDPOINT, S3_BUCKET, S3_KEY, S3_SECRET } = process.env;
  const client = new AwsClient({ accessKeyId: S3_KEY!, secretAccessKey: S3_SECRET!, service: "s3", region: "auto" });
  const res = await client.fetch(`${S3_ENDPOINT}/${S3_BUCKET}?list-type=2&prefix=${encodeURIComponent(`ws/${workspaceId}/${fileId}`)}`);
  if (!res.ok) throw new Error(`bucket list ${res.status}`);
  return [...(await res.text()).matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
}
