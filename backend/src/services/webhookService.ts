// Copyright 2024 VoteChain Contributors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import axios, { AxiosError } from 'axios';
import { URL } from 'url';

export interface WebhookPayload {
  proposal_id: string;
  old_state: string;
  new_state: string;
  timestamp: number;
}

export interface WebhookRegistration {
  address: string;
  webhook_url: string;
  created_at: number;
}

const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 1000;

/**
 * Dead-letter queue: holds registrations whose webhooks could not be delivered
 * after MAX_RETRIES attempts. Keyed by webhook URL for fast lookup.
 */
const deadLetterQueue = new Map<string, WebhookRegistration>();

/** Returns the current dead-letter queue (read-only view for callers). */
export function getDeadLetterQueue(): ReadonlyMap<string, WebhookRegistration> {
  return deadLetterQueue;
}

/** Clears the dead-letter queue. Intended for use in tests only. */
export function _clearDeadLetterForTesting(): void {
  deadLetterQueue.clear();
}

/**
 * Validates that the provided URL is a valid HTTPS URL
 */
export function validateWebhookUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Calculates exponential backoff delay in milliseconds
 */
function getBackoffDelay(retryCount: number): number {
  return BASE_BACKOFF_MS * Math.pow(2, retryCount);
}

/**
 * Sends a webhook with exponential backoff retry logic
 */
export async function sendWebhookWithRetry(
  webhookUrl: string,
  payload: WebhookPayload,
  retryCount: number = 0
): Promise<boolean> {
  try {
    const response = await axios.post(webhookUrl, payload, {
      timeout: 5000,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    // Consider 2xx status codes as success
    return response.status >= 200 && response.status < 300;
  } catch (error) {
    if (retryCount < MAX_RETRIES) {
      const delay = getBackoffDelay(retryCount);
      await new Promise((resolve) => setTimeout(resolve, delay));
      return sendWebhookWithRetry(webhookUrl, payload, retryCount + 1);
    }

    // Log final failure (in production, use proper logging service)
    console.error(
      `[Webhook] Failed to deliver to ${webhookUrl} after ${MAX_RETRIES} retries`,
      error instanceof AxiosError ? error.message : String(error)
    );
    return false;
  }
}

/**
 * Sends webhooks to all registered listeners for a proposal state change.
 * Registrations that exhaust all retries are added to the dead-letter queue.
 */
export async function notifyProposalStateChange(
  registrations: WebhookRegistration[],
  payload: WebhookPayload
): Promise<{ successful: number; failed: number }> {
  const results = await Promise.all(
    registrations.map(async (reg) => {
      const delivered = await sendWebhookWithRetry(reg.webhook_url, payload);
      if (!delivered) {
        deadLetterQueue.set(reg.webhook_url, reg);
      }
      return delivered;
    })
  );

  return {
    successful: results.filter((r) => r).length,
    failed: results.filter((r) => !r).length,
  };
}
