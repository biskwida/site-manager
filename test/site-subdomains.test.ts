import { describe, expect, it } from "vitest";
import { NextRequest, type NextResponse } from "next/server";
import { parseSitesDomain, siteRewritePath, siteSlugForHost, venuePublicUrl } from "@/src/server/host";
import { publicUrl } from "@/src/bot/links";
import { RESERVED_SLUGS } from "@/src/wizard/schema";
import { proxy } from "@/proxy";

const D = "getclaudia.app";
const rw = (url: string, domain: string | null = D) => siteRewritePath(new URL(url), domain);

describe("parseSitesDomain", () => {
  it("has no default and cleans the value", () => {
    expect(parseSitesDomain({})).toBeNull();
    expect(parseSitesDomain({ SITES_DOMAIN: "  " })).toBeNull();
    expect(parseSitesDomain({ SITES_DOMAIN: "https://GetClaudia.app/" })).toBe(D);
    expect(parseSitesDomain({ SITES_DOMAIN: "*.getclaudia.app" })).toBe(D);
  });
});

describe("siteSlugForHost", () => {
  it("reads one slug-shaped label under the sites domain", () => {
    expect(siteSlugForHost("coffique.getclaudia.app", D)).toBe("coffique");
    expect(siteSlugForHost("Kafe-2.GetClaudia.app", D)).toBe("kafe-2");
  });
  it("ignores the apex, other hosts, nested labels, bad labels and service names", () => {
    for (const h of ["getclaudia.app", "site-manager-lovat.vercel.app", "a.b.getclaudia.app", "x.getclaudia.app", "-bad.getclaudia.app", "evilgetclaudia.app", "www.getclaudia.app", "send.getclaudia.app", "app.getclaudia.app"]) {
      expect(siteSlugForHost(h, D)).toBeNull();
    }
  });
  it("is off without a sites domain", () => {
    expect(siteSlugForHost("coffique.getclaudia.app", null)).toBeNull();
  });
});

describe("siteRewritePath", () => {
  it("serves the home page and the menu from /<slug>", () => {
    expect(rw("https://coffique.getclaudia.app/")).toBe("/coffique");
    expect(rw("https://coffique.getclaudia.app/menu")).toBe("/coffique/menu");
  });
  it("leaves the templates' /<slug>/... links as they are", () => {
    expect(rw("https://coffique.getclaudia.app/coffique")).toBeNull();
    expect(rw("https://coffique.getclaudia.app/coffique/menu")).toBeNull();
  });
  it("keeps owner pages off a venue subdomain (they become 404s under the venue)", () => {
    expect(rw("https://coffique.getclaudia.app/dashboard")).toBe("/coffique/dashboard");
  });
  it("does nothing on the app host or when off", () => {
    expect(rw("https://getclaudia.app/coffique")).toBeNull();
    expect(rw("https://coffique.getclaudia.app/", null)).toBeNull();
  });
});

describe("venue public URL", () => {
  it("uses the subdomain when the sites domain is set", () => {
    expect(venuePublicUrl("https://getclaudia.app", "coffique", D)).toBe("https://coffique.getclaudia.app");
    expect(venuePublicUrl("https://getclaudia.app", "coffique", null)).toBe("https://getclaudia.app/coffique");
  });
  it("publicUrl follows SITES_DOMAIN in env", () => {
    const saved = process.env.SITES_DOMAIN;
    try {
      delete process.env.SITES_DOMAIN;
      expect(publicUrl("https://x.test", "coffique")).toBe("https://x.test/coffique");
      process.env.SITES_DOMAIN = D;
      expect(publicUrl("https://x.test", "coffique")).toBe("https://coffique.getclaudia.app");
    } finally {
      if (saved === undefined) delete process.env.SITES_DOMAIN;
      else process.env.SITES_DOMAIN = saved;
    }
  });
});

describe("reserved slugs", () => {
  it("cover the subdomains that have their own DNS records", () => {
    expect(RESERVED_SLUGS).toEqual(expect.arrayContaining(["www", "mail", "send", "rsend"]));
  });
});

describe("proxy on a venue subdomain", () => {
  const withDomain = (v: string | undefined, fn: () => void) => {
    const saved = process.env.SITES_DOMAIN;
    if (v === undefined) delete process.env.SITES_DOMAIN;
    else process.env.SITES_DOMAIN = v;
    try {
      fn();
    } finally {
      if (saved === undefined) delete process.env.SITES_DOMAIN;
      else process.env.SITES_DOMAIN = saved;
    }
  };
  it("rewrites / to /<slug> and keeps the query", () => {
    withDomain(D, () => {
      const res = proxy(new NextRequest("https://coffique.getclaudia.app/?lang=en")) as NextResponse;
      expect(res.headers.get("x-middleware-rewrite")).toBe("https://coffique.getclaudia.app/coffique?lang=en");
      expect(res.headers.get("location")).toBeNull();
    });
  });
  it("passes through when SITES_DOMAIN is unset", () => {
    withDomain(undefined, () => {
      const res = proxy(new NextRequest("https://coffique.getclaudia.app/")) as NextResponse;
      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
      expect(res.headers.get("x-middleware-next")).toBe("1");
    });
  });
});
