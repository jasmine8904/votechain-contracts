import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";

import { securityHeaders } from "../src/middleware/securityHeaders";

const app = express().use(securityHeaders);
app.get("/probe", (_req, res) => res.json({ ok: true }));

describe("cross-origin isolation & permissions headers", () => {
  it("sets COOP, COEP and Permissions-Policy on every response", async () => {
    const response = await request(app).get("/probe");

    expect(response.status).toBe(200);
    expect(response.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(response.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(response.headers["permissions-policy"]).toBeDefined();
  });

  it("disables sensitive browser features via Permissions-Policy", async () => {
    const response = await request(app).get("/probe");
    const policy = String(response.headers["permissions-policy"] ?? "");

    for (const feature of [
      "camera",
      "microphone",
      "geolocation",
      "payment",
      "usb",
    ]) {
      expect(policy).toContain(`${feature}=()`);
    }
  });
});

describe("CSP nonce for inline scripts", () => {
  const extractNonce = (csp: string): string | undefined => {
    const match = csp.match(/'nonce-([^']+)'/);
    return match?.[1];
  };

  it("includes a per-request nonce in script-src", async () => {
    const response = await request(app).get("/probe");
    const csp = String(response.headers["content-security-policy"] ?? "");

    expect(csp).toContain("script-src");
    const nonce = extractNonce(csp);
    expect(nonce).toBeDefined();
    expect(nonce!.length).toBeGreaterThanOrEqual(16);
  });

  it("generates a different nonce for each request", async () => {
    const first = await request(app).get("/probe");
    const second = await request(app).get("/probe");

    const firstNonce = extractNonce(
      String(first.headers["content-security-policy"] ?? ""),
    );
    const secondNonce = extractNonce(
      String(second.headers["content-security-policy"] ?? ""),
    );

    expect(firstNonce).toBeDefined();
    expect(secondNonce).toBeDefined();
    expect(firstNonce).not.toBe(secondNonce);
  });

  it("does not allow 'unsafe-inline' or 'unsafe-eval' in the CSP", async () => {
    const response = await request(app).get("/probe");
    const csp = String(response.headers["content-security-policy"] ?? "");

    expect(csp).not.toContain("'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
  });

  it("serves the widget with a nonced inline script under the strict CSP", async () => {
    const widgetApp = express().use(securityHeaders);
    widgetApp.get("/widget", (_req, res) => {
      const nonce = res.locals.cspNonce as string | undefined;
      expect(nonce).toBeDefined();
      res.type("html").send(
        `<!doctype html><html><body>` +
          `<div id="widget"></div>` +
          `<script nonce="${nonce}">window.__widgetLoaded = true;</script>` +
          `</body></html>`,
      );
    });

    const response = await request(widgetApp).get("/widget");
    const csp = String(response.headers["content-security-policy"] ?? "");
    const nonce = extractNonce(csp);

    expect(response.status).toBe(200);
    expect(nonce).toBeDefined();
    expect(response.text).toContain(`<script nonce="${nonce}">`);
    expect(response.text).toContain("window.__widgetLoaded = true;");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
  });
});