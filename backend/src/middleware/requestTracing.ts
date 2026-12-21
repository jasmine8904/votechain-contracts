import { randomUUID } from "crypto";
import { AsyncLocalStorage } from "async_hooks";
import { Request, Response, NextFunction } from "express";
import { context, propagation, trace, Span, SpanStatusCode } from "@opentelemetry/api";
import { getConfig } from "../config";

type RequestContext = { requestId: string; span?: Span };

const requestContext = new AsyncLocalStorage<RequestContext>();
const levels = ["error", "warn", "info", "debug"] as const;
type LogLevel = (typeof levels)[number];

const tracer = trace.getTracer("backend.requestTracing");

/**
 * Returns the active trace/span identifiers for the current request, if any.
 * Useful for attaching trace context to downstream calls (indexer, DB).
 */
export function getActiveTraceContext(): { traceId?: string; spanId?: string } {
  const span = trace.getActiveSpan() ?? requestContext.getStore()?.span;
  if (!span) return {};
  const ctx = span.spanContext();
  return { traceId: ctx.traceId, spanId: ctx.spanId };
}

/**
 * Injects the active trace context into a carrier (e.g. outgoing HTTP headers)
 * so downstream services can continue the trace.
 */
export function injectTraceContext(carrier: Record<string, string>) {
  propagation.inject(context.active(), carrier);
  return carrier;
}
=======

function configuredLevel(): LogLevel {
  const level = getConfig().logLevel;
  return levels.includes(level as LogLevel) ? (level as LogLevel) : "info";
}

function shouldLog(level: LogLevel) {
  return levels.indexOf(level) <= levels.indexOf(configuredLevel());
}

/**
 * Structured JSON logger. Every line includes timestamp, level, message,
 * and request_id (when called within a traced request).
 *
 * Error logs automatically include a `stack` field when an Error is passed
 * under `fields.error`.
 */
export function log(
  level: LogLevel,
  message: string,
  fields: Record<string, unknown> = {},
) {
  if (!shouldLog(level)) return;

  // Promote Error objects to serialisable form
  const extra: Record<string, unknown> = { ...fields };
  if (extra.error instanceof Error) {
    extra.error = { message: extra.error.message, stack: extra.error.stack };
  }

  const activeTrace = getActiveTraceContext();

  const entry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    message,
    request_id: requestContext.getStore()?.requestId ?? undefined,
    trace_id: activeTrace.traceId,
    span_id: activeTrace.spanId,
    ...extra,
  };

  // Remove undefined keys so the output stays clean
  for (const key of Object.keys(entry)) {
    if (entry[key] === undefined) delete entry[key];
  }

  const output = JSON.stringify(entry);
  if (level === "error") console.error(output);
  else if (level === "warn") console.warn(output);
  else console.log(output);
}

/**
 * Express middleware that:
 *  - assigns / forwards a request ID (X-Request-Id header)
 *  - runs the rest of the chain inside an AsyncLocalStorage context so that
 *    every log() call within a request automatically carries request_id
 *  - emits a structured access log on response finish with method, path,
 *    status, and duration_ms
 */
export function requestTracing(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header("X-Request-Id");
  const requestId = incoming && incoming.length <= 128 ? incoming : randomUUID();

  res.setHeader("X-Request-Id", requestId);

  // Extract incoming W3C trace context (traceparent/tracestate) when present so
  // this span continues an upstream trace.
  const parentCarrier: Record<string, string> = {};
  const traceparent = req.header("traceparent");
  if (traceparent) parentCarrier.traceparent = traceparent;
  const tracestate = req.header("tracestate");
  if (tracestate) parentCarrier.tracestate = tracestate;
  const parentContext = propagation.extract(context.active(), parentCarrier);

  const startMs = Date.now();

  const span = tracer.startSpan(
    `${req.method} ${req.route?.path ?? req.path}`,
    {
      attributes: {
        "http.method": req.method,
        "http.route": req.route?.path ?? req.path,
        "http.target": req.originalUrl ?? req.path,
        request_id: requestId,
      },
    },
    parentContext,
  );

  const spanContext = trace.setSpan(parentContext, span);

  res.on("finish", () => {
    const duration_ms = Date.now() - startMs;
    const level: LogLevel = res.statusCode >= 500 ? "error" : "info";

    span.setAttribute("http.status_code", res.statusCode);
    span.setAttribute("http.route", req.route?.path ?? req.path);
    if (res.statusCode >= 500) {
      span.setStatus({ code: SpanStatusCode.ERROR });
    } else {
      span.setStatus({ code: SpanStatusCode.OK });
    }
    span.end();

    log(level, "request completed", {
      request_id: requestId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms,
    });
  });

  // Record exceptions on the span when the response stream errors out.
  res.on("error", (err: Error) => {
    span.recordException(err);
    span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
  });

  // Ensure the span is ended if the connection closes without a finish event.
  res.on("close", () => {
    if (!span.isRecording()) return;
    span.setAttribute("http.status_code", res.statusCode);
    span.end();
  });

  context.with(spanContext, () => {
    requestContext.run({ requestId, span }, () => {
      // Propagate the resolved trace context back to the client for debugging.
      const active = span.spanContext();
      if (active.traceId) {
        res.setHeader("traceparent", `00-${active.traceId}-${active.spanId}-01`);
      }
      next();
    });
  });
}
