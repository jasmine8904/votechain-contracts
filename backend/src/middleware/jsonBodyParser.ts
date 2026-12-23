import express from "express";
import { getConfig } from "../config";
import { measureDepth } from "../validation";

const DEFAULT_MAX_DEPTH = 10;

function resolveMaxDepth(): number {
  const config = getConfig() as { jsonMaxDepth?: number };
  if (typeof config.jsonMaxDepth === "number" && Number.isFinite(config.jsonMaxDepth) && config.jsonMaxDepth > 0) {
    return config.jsonMaxDepth;
  }
  const envValue = process.env.JSON_MAX_DEPTH;
  if (envValue !== undefined) {
    const parsed = Number(envValue);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_MAX_DEPTH;
}

export function jsonBodyParser(limit = getConfig().jsonBodyLimit, maxDepth = resolveMaxDepth()) {
  const parser = express.json({ limit });

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    parser(req, res, (err?: unknown) => {
      if (err) {
        return next(err);
      }

      if (req.body !== undefined && req.body !== null && typeof req.body === "object") {
        const depth = measureDepth(req.body);
        if (depth > maxDepth) {
          return res.status(400).json({
            error: "VALIDATION_ERROR",
            message: `Request body exceeds maximum nesting depth of ${maxDepth}`,
          });
        }
      }

      return next();
    });
  };
}