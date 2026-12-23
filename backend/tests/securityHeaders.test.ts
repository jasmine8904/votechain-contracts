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

describe("SEC-012 content security policy", () => {
  it("sets a Content-Security-Policy header matching SEC-012", async () => {
    const response = await request(app).get("/probe");
    const csp = String(response.headers["content-security-policy"] ?? "");

    expect(csp).not.toBe("");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("report-uri /csp-report");
    expect(csp).toContain("report-to csp-endpoint");
  });

  it("sets a Reporting-Endpoints header pointing at /csp-report", async () => {
    const response = await request(app).get("/probe");
    const reportingEndpoints = String(
      response.headers["reporting-endpoints"] ?? "",
    );

    expect(reportingEndpoints).toContain("csp-endpoint");
    expect(reportingEndpoints).toContain("/csp-report");
  });
});

describe("CSP violation reporting", () => {
  const reportApp = express()
    .use(securityHeaders)
    .use(express.json({ type: ["application/csp-report", "application/reports+json"] }));

  reportApp.post("/csp-report", (_req, res) => res.status(204).end());

  it("accepts a legacy application/csp-report body and returns 204", async () => {
    const response = await request(reportApp)
      .post("/csp-report")
      .set("Content-Type", "application/csp-report")
      .send({
        "csp-report": {
          "document-uri": "https://app.example.test/",
          "violated-directive": "script-src",
          "blocked-uri": "https://evil.example.test/x.js",
        },
      });

    expect(response.status).toBe(204);
  });

  it("accepts a report-to application/reports+json array and returns 204", async () => {
    const response = await request(reportApp)
      .post("/csp-report")
      .set("Content-Type", "application/reports+json")
      .send([
        {
          type: "csp-violation",
          url: "https://app.example.test/",
          body: {
            documentURL: "https://app.example.test/",
            effectiveDirective: "script-src",
            blockedURL: "https://evil.example.test/x.js",
          },
        },
      ]);

    expect(response.status).toBe(204);
  });
});

describe("widget embed exception", () => {
  const embedApp = express()
    .use(securityHeaders)
    .use((req, res, next) => {
      const origin = req.headers.origin;
      if (origin === "https://widget.example.test") {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Vary", "Origin");
      }
      next();
    });

  embedApp.get("/api/proposals", (_req, res) => res.json({ proposals: [] }));

  it("allows a CORS-mode fetch of /api/proposals for an allowed origin", async () => {
    const response = await request(embedApp)
      .get("/api/proposals")
      .set("Origin", "https://widget.example.test");

    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBe(
      "https://widget.example.test",
    );
    expect(response.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(response.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(response.headers["permissions-policy"]).toBeDefined();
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