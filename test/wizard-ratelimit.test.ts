// test/wizard-ratelimit.test.ts
import { describe, expect, it } from "vitest";
import { InMemoryStore } from "@/src/store/memory";
import { doorShare, takeSiteStart } from "@/src/server/new-sites";
import { NEW_PER_IP_PER_DAY, rateLimitKeys } from "@/src/server/wizard";

const DAY = 24 * 3_600_000;
const at = (ms: number) => new Date(Date.parse("2026-10-09T09:00:00.000Z") + ms).toISOString();

describe("bumpRateLimit through the wizard keys", () => {
  it("allows five per ip per day, then refuses, then allows again in the next window", async () => {
    const store = new InMemoryStore();
    const keys = rateLimitKeys("abc");
    for (let i = 0; i < 5; i++) expect(await store.bumpRateLimit(keys.ip, DAY, NEW_PER_IP_PER_DAY, at(i * 1000))).toBe(true);
    expect(await store.bumpRateLimit(keys.ip, DAY, NEW_PER_IP_PER_DAY, at(6000))).toBe(false);
    expect(await store.bumpRateLimit(keys.ip, DAY, NEW_PER_IP_PER_DAY, at(DAY - 1))).toBe(false);
    expect(await store.bumpRateLimit(keys.ip, DAY, NEW_PER_IP_PER_DAY, at(DAY + 1))).toBe(true);
  });
});

describe("the day's new sites", () => {
  it("gives the chat and the web half of the day each, so filling one leaves the other open", async () => {
    const d = { store: new InMemoryStore() };
    expect(doorShare(50)).toBe(25);
    for (let i = 0; i < 25; i++) expect(await takeSiteStart(d, "web", 50, at(i))).toBe(true);
    expect(await takeSiteStart(d, "web", 50, at(30))).toBe(false);
    expect(await takeSiteStart(d, "chat", 50, at(31))).toBe(true);
    expect(await takeSiteStart(d, "web", 50, at(DAY + 1))).toBe(true);
  });
  it("tells the operator once when more than half of a share is used", async () => {
    const got: string[] = [];
    const d = { store: new InMemoryStore(), notifyOps: async (n: { subject: string }) => void got.push(n.subject) };
    for (let i = 0; i < 5; i++) await takeSiteStart(d, "chat", 20, at(i));
    expect(got).toEqual([]);
    for (let i = 5; i < 10; i++) await takeSiteStart(d, "chat", 20, at(i));
    expect(got).toEqual(["Many new sites today (chat)"]);
  });
  it("a warning that fails never stops a real owner", async () => {
    const d = { store: new InMemoryStore(), notifyOps: async () => Promise.reject(new Error("down")) };
    for (let i = 0; i < 4; i++) expect(await takeSiteStart(d, "web", 8, at(i))).toBe(true);
  });
});
