// src/backup/blob.ts
// Where daily backups are kept: an S3-compatible bucket at another provider than the database (Cloudflare R2 by default; Backblaze
// B2, AWS S3 and others speak the same API), so a Supabase outage or a deleted project does not take the backups with it.
// Server-only: the keys come from BACKUP_S3_* (src/config.ts) and are never logged.
import { AwsClient } from "aws4fetch";

export interface BlobStore {
  put(key: string, body: Uint8Array | string, contentType: string): Promise<void>;
  /** null when there is no such object. */
  get(key: string): Promise<Uint8Array | null>;
  has(key: string): Promise<boolean>;
  /** Deleting a key that is not there is not an error. */
  delete(key: string): Promise<void>;
  /** Every key that starts with `prefix` (all pages). Used to remove all of a venue's files when the venue is deleted. */
  list(prefix: string): Promise<string[]>;
}

export interface S3Settings {
  /** e.g. https://<account id>.r2.cloudflarestorage.com */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** "auto" for R2. */
  region: string;
}

const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

export class S3BlobStore implements BlobStore {
  private client: AwsClient;
  constructor(private s: S3Settings, fetchFn: typeof fetch = fetch) {
    this.client = new AwsClient({ accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey, region: s.region, service: "s3" });
    this.fetchFn = fetchFn;
  }
  private fetchFn: typeof fetch;

  private url(key: string) {
    return `${this.s.endpoint.replace(/\/+$/, "")}/${encodeURIComponent(this.s.bucket)}/${encodeKey(key)}`;
  }
  private async send(method: string, key: string, init: { body?: Uint8Array | string; contentType?: string } = {}) {
    const headers: Record<string, string> = {};
    if (init.contentType) headers["content-type"] = init.contentType;
    const req = await this.client.sign(this.url(key), { method, headers, body: init.body as BodyInit | undefined });
    return this.fetchFn(req);
  }
  private fail(what: string, key: string, status: number): never {
    // Status only: an S3 error body can echo the request, and the key is the venue id and a date, nothing secret.
    throw new Error(`backup store ${what} ${key}: HTTP ${status}`);
  }

  async put(key: string, body: Uint8Array | string, contentType: string) {
    const res = await this.send("PUT", key, { body, contentType });
    if (!res.ok) this.fail("put", key, res.status);
  }
  async get(key: string) {
    const res = await this.send("GET", key);
    if (res.status === 404) return null;
    if (!res.ok) this.fail("get", key, res.status);
    return new Uint8Array(await res.arrayBuffer());
  }
  async has(key: string) {
    const res = await this.send("HEAD", key);
    if (res.status === 404) return false;
    if (!res.ok) this.fail("head", key, res.status);
    return true;
  }
  async delete(key: string) {
    const res = await this.send("DELETE", key);
    if (!res.ok && res.status !== 404) this.fail("delete", key, res.status);
  }
  /** ListObjectsV2, page by page (1,000 keys a page; at most 100 pages, far beyond one venue's files). */
  async list(prefix: string) {
    const keys: string[] = [];
    let token: string | null = null;
    for (let page = 0; page < 100; page++) {
      const q = new URLSearchParams({ "list-type": "2", prefix });
      if (token) q.set("continuation-token", token);
      const req = await this.client.sign(`${this.s.endpoint.replace(/\/+$/, "")}/${encodeURIComponent(this.s.bucket)}?${q}`, { method: "GET" });
      const res = await this.fetchFn(req);
      if (!res.ok) this.fail("list", prefix, res.status);
      const xml = await res.text();
      for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(unescapeXml(m[1]));
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unescapeXml(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "") : null;
      if (!token) return keys;
    }
    throw new Error(`backup store list ${prefix}: more than 100 pages`);
  }
}

const XML_ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
const unescapeXml = (x: string) => x.replace(/&(?:amp|lt|gt|quot|apos);/g, (e) => XML_ENTITIES[e]);

/** Offline mode and tests. */
export class MemoryBlobStore implements BlobStore {
  objects = new Map<string, { body: Uint8Array; contentType: string }>();
  async put(key: string, body: Uint8Array | string, contentType: string) {
    this.objects.set(key, { body: typeof body === "string" ? new TextEncoder().encode(body) : new Uint8Array(body), contentType });
  }
  async get(key: string) {
    const o = this.objects.get(key);
    return o ? new Uint8Array(o.body) : null;
  }
  async has(key: string) {
    return this.objects.has(key);
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
  async list(prefix: string) {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
}
