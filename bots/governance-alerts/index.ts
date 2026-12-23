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

/**
 * VoteChain governance alerts bot.
 *
 * Polls the backend API for proposals and posts notifications to Discord
 * (via an incoming webhook) and/or Telegram (via the Bot API) when a
 * proposal is created, finalised, or executed.
 *
 * Environment:
 *   DISCORD_WEBHOOK_URL   (optional) Discord webhook URL — store as a secret
 *   SLACK_WEBHOOK_URL     (optional) Slack incoming webhook URL — store as a secret
 *   TELEGRAM_BOT_TOKEN    (optional) Telegram Bot API token from @BotFather
 *   TELEGRAM_CHAT_ID      (optional) Telegram chat/channel ID to send alerts to
 *   API_URL               Backend base URL (default http://localhost:3001)
 *   FRONTEND_URL          Frontend base URL for deep links (default http://localhost:3000)
 *   POLL_INTERVAL_MS      Poll interval in ms (default 30000)
 *   SUBSCRIPTIONS_FILE    (optional) Path to the JSON subscription store
 *
 * At least one notification channel (Discord, Slack or Telegram) must be
 * configured.
 */

import * as fs from "fs";
import * as path from "path";

interface Proposal {
  id: number | string;
  title?: string;
  state?: string;
  status?: string;
  executed?: boolean;
  tags?: string[];
  votes?: number;
  voteCount?: number;
}

// ── Channel configuration ───────────────────────────────────────────────────

// Channel settings are read at call time so tests can point the bot at a mock
// webhook/API without reloading the module.
function discordWebhook(): string | undefined {
  return process.env.DISCORD_WEBHOOK_URL;
}

function slackWebhook(): string | undefined {
  return process.env.SLACK_WEBHOOK_URL;
}

function subscriptionsFile(): string {
  return (
    process.env.SUBSCRIPTIONS_FILE ??
    path.join(__dirname, "subscriptions.json")
  );
}

function telegramBotToken(): string | undefined {
  return process.env.TELEGRAM_BOT_TOKEN;
}

function telegramChatId(): string | undefined {
  return process.env.TELEGRAM_CHAT_ID;
}

function apiUrl(): string {
  return (process.env.API_URL ?? "http://localhost:3001").replace(/\/$/, "");
}

function frontendUrl(): string {
  return (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

function pollIntervalMs(): number {
  return Number(process.env.POLL_INTERVAL_MS ?? 30000);
}

const FINAL_STATES = new Set([
  "passed",
  "rejected",
  "failed",
  "defeated",
  "succeeded",
  "cancelled",
  "expired",
]);

type EventKind =
  | "ProposalCreated"
  | "ProposalVoted"
  | "ProposalFinalised"
  | "ProposalExecuted";

const seen = new Map<string, string>();
const seenVotes = new Map<string, number>();
let initialised = false;

// ── Helpers ────────────────────────────────────────────────────────────────

function stateOf(p: Proposal): string {
  if (p.executed) return "executed";
  return String(p.state ?? p.status ?? "active").toLowerCase();
}

function voteCountOf(p: Proposal): number {
  const n = p.votes ?? p.voteCount ?? 0;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

function tagsOf(p: Proposal): string[] {
  if (!Array.isArray(p.tags)) return [];
  return p.tags.map((t) => String(t).toLowerCase());
}

/** Whether at least one notification channel is configured. */
function hasChannel(): boolean {
  return (
    Boolean(discordWebhook()) ||
    Boolean(slackWebhook()) ||
    Boolean(telegramBotToken() && telegramChatId())
  );
}

// ── Subscription store ─────────────────────────────────────────────────────

export interface Subscription {
  /** Stable identifier for the subscriber (e.g. Discord/Slack user ID). */
  userId: string;
  /** Delivery channel for this subscriber. */
  channel: "discord" | "slack" | "telegram";
  /** Proposal IDs the subscriber follows. */
  proposals: string[];
  /** Tags the subscriber follows (lower-cased). */
  tags: string[];
  /** Explicit per-user opt-in; notifications are only sent when true. */
  optedIn: boolean;
}

const subscriptions = new Map<string, Subscription>();

function subKey(userId: string, channel: Subscription["channel"]): string {
  return `${channel}:${userId}`;
}

function loadSubscriptions(): void {
  try {
    const file = subscriptionsFile();
    if (!fs.existsSync(file)) return;
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw) as Subscription[];
    if (!Array.isArray(parsed)) return;
    for (const s of parsed) {
      if (!s || typeof s.userId !== "string" || !s.channel) continue;
      subscriptions.set(subKey(s.userId, s.channel), {
        userId: s.userId,
        channel: s.channel,
        proposals: Array.isArray(s.proposals) ? s.proposals.map(String) : [],
        tags: Array.isArray(s.tags)
          ? s.tags.map((t) => String(t).toLowerCase())
          : [],
        optedIn: Boolean(s.optedIn),
      });
    }
  } catch (err) {
    console.error("Failed to load subscriptions:", err);
  }
}

function saveSubscriptions(): void {
  try {
    const file = subscriptionsFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify([...subscriptions.values()], null, 2));
  } catch (err) {
    console.error("Failed to save subscriptions:", err);
  }
}

function getOrCreate(userId: string, channel: Subscription["channel"]): Subscription {
  const key = subKey(userId, channel);
  let sub = subscriptions.get(key);
  if (!sub) {
    sub = { userId, channel, proposals: [], tags: [], optedIn: false };
    subscriptions.set(key, sub);
  }
  return sub;
}

/** Subscribes a user to a proposal ID and/or tag. Does not opt them in. */
export function subscribe(
  userId: string,
  channel: Subscription["channel"],
  target: { proposalId?: string | number; tag?: string },
): Subscription {
  const sub = getOrCreate(userId, channel);
  if (target.proposalId !== undefined) {
    const id = String(target.proposalId);
    if (!sub.proposals.includes(id)) sub.proposals.push(id);
  }
  if (target.tag !== undefined) {
    const tag = target.tag.toLowerCase();
    if (!sub.tags.includes(tag)) sub.tags.push(tag);
  }
  saveSubscriptions();
  return sub;
}

/** Removes a proposal ID and/or tag subscription for a user. */
export function unsubscribe(
  userId: string,
  channel: Subscription["channel"],
  target: { proposalId?: string | number; tag?: string },
): Subscription | undefined {
  const sub = subscriptions.get(subKey(userId, channel));
  if (!sub) return undefined;
  if (target.proposalId !== undefined) {
    const id = String(target.proposalId);
    sub.proposals = sub.proposals.filter((p) => p !== id);
  }
  if (target.tag !== undefined) {
    const tag = target.tag.toLowerCase();
    sub.tags = sub.tags.filter((t) => t !== tag);
  }
  saveSubscriptions();
  return sub;
}

/** Explicitly opts a user in to receiving notifications. */
export function optIn(userId: string, channel: Subscription["channel"]): Subscription {
  const sub = getOrCreate(userId, channel);
  sub.optedIn = true;
  saveSubscriptions();
  return sub;
}

/** Explicitly opts a user out of receiving notifications. */
export function optOut(userId: string, channel: Subscription["channel"]): Subscription {
  const sub = getOrCreate(userId, channel);
  sub.optedIn = false;
  saveSubscriptions();
  return sub;
}

/** Returns all stored subscriptions (for inspection/testing). */
export function listSubscriptions(): Subscription[] {
  return [...subscriptions.values()];
}

/** Whether a subscription matches the given proposal. */
export function matchesProposal(sub: Subscription, p: Proposal): boolean {
  if (!sub.optedIn) return false;
  if (sub.proposals.includes(String(p.id))) return true;
  const tags = tagsOf(p);
  return sub.tags.some((t) => tags.includes(t));
}

/** Returns opted-in subscriptions that should receive an event for `p`. */
export function matchingSubscribers(p: Proposal): Subscription[] {
  return [...subscriptions.values()].filter((s) => matchesProposal(s, p));
}

/** Clears the deduplication cache and subscriptions. Exported for tests only. */
export function resetForTesting(): void {
  seen.clear();
  seenVotes.clear();
  initialised = false;
  subscriptions.clear();
}

// ── Message formatters ─────────────────────────────────────────────────────

/**
 * Formats a message for Discord using Discord markdown (`**bold**`, backtick
 * code spans).
 */
export function formatDiscordMessage(kind: EventKind, p: Proposal): string {
  const title = p.title ?? "(untitled)";
  const link = `${frontendUrl()}/proposals/${p.id}`;
  const headline: Record<EventKind, string> = {
    ProposalCreated: "🗳️ **New proposal created**",
    ProposalVoted: "📊 **New vote on proposal**",
    ProposalFinalised: "✅ **Proposal finalised**",
    ProposalExecuted: "🚀 **Proposal executed**",
  };
  return [
    headline[kind],
    `**#${p.id}** — ${title}`,
    `State: \`${stateOf(p)}\``,
    link,
  ].join("\n");
}

/**
 * Formats a message for Slack using Slack mrkdwn (`*bold*`, `<url|text>`).
 */
export function formatSlackMessage(kind: EventKind, p: Proposal): string {
  const title = p.title ?? "(untitled)";
  const link = `${frontendUrl()}/proposals/${p.id}`;
  const headline: Record<EventKind, string> = {
    ProposalCreated: "🗳️ *New proposal created*",
    ProposalVoted: "📊 *New vote on proposal*",
    ProposalFinalised: "✅ *Proposal finalised*",
    ProposalExecuted: "🚀 *Proposal executed*",
  };
  return [
    headline[kind],
    `*#${p.id}* — ${title}`,
    `State: \`${stateOf(p)}\``,
    `<${link}|View proposal>`,
  ].join("\n");
}

/**
 * Escapes characters that Telegram's Markdown parser treats as formatting
 * markers so that proposal titles display verbatim.
 */
function escapeTelegram(text: string): string {
  // In legacy Markdown, escape: *, _, `, [
  return text.replace(/([*_`\[])/g, "\\$1");
}

/**
 * Formats a message for Telegram using Telegram Markdown (`*bold*`,
 * `[text](url)`, backtick code spans).
 *
 * Telegram uses single-asterisk bold whereas Discord uses double-asterisk,
 * so a separate formatter is required.
 */
export function formatTelegramMessage(kind: EventKind, p: Proposal): string {
  const title = escapeTelegram(p.title ?? "(untitled)");
  const link = `${frontendUrl()}/proposals/${p.id}`;
  const state = stateOf(p);
  const headline: Record<EventKind, string> = {
    ProposalCreated: "🗳️ *New proposal created*",
    ProposalVoted: "📊 *New vote on proposal*",
    ProposalFinalised: "✅ *Proposal finalised*",
    ProposalExecuted: "🚀 *Proposal executed*",
  };
  return [
    headline[kind],
    `*#${p.id}* — ${title}`,
    `State: \`${state}\``,
    `[View proposal](${link})`,
  ].join("\n");
}

// ── Channel senders ────────────────────────────────────────────────────────

/** Posts a message to Discord via an incoming webhook. */
async function postDiscord(content: string): Promise<void> {
  const webhook = discordWebhook();
  if (!webhook) return;
  const res = await fetch(webhook, {
>>>> REPLACE

<<<<<<< SEARCH
async function postTelegram(content: string): Promise<void> {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const res = await fetch(
    `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
=======
async function postTelegram(content: string): Promise<void> {
  const token = telegramBotToken();
  const chatId = telegramChatId();
  if (!token || !chatId) return;
  const res = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  if (!res.ok)
    console.error(`Discord webhook failed: ${res.status} ${await res.text()}`);
}

/** Posts a message to Slack via an incoming webhook. */
async function postSlack(content: string): Promise<void> {
  const webhook = slackWebhook();
  if (!webhook) return;
  const res = await fetch(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: content }),
  });
  if (!res.ok)
    console.error(`Slack webhook failed: ${res.status} ${await res.text()}`);
}

/** Posts a message to a Telegram chat via the Bot API sendMessage endpoint. */
async function postTelegram(content: string): Promise<void> {
  const token = telegramBotToken();
  const chatId = telegramChatId();
  if (!token || !chatId) return;
  const res = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: content,
        parse_mode: "Markdown",
        disable_web_page_preview: true,
      }),
    },
  );
  if (!res.ok)
    console.error(
      `Telegram post failed: ${res.status} ${await res.text()}`,
    );
}

/**
 * Sends a notification to every configured channel.
 *
 * Channels fire in parallel so a slow response from one provider does not
 * delay the others.  Errors are logged but never thrown so a single channel
 * failure does not suppress delivery to the rest.
 */
async function notify(kind: EventKind, p: Proposal): Promise<void> {
  const tasks: Promise<void>[] = [];

  if (discordWebhook()) {
    tasks.push(postDiscord(formatDiscordMessage(kind, p)));
  }
  if (slackWebhook()) {
    tasks.push(postSlack(formatSlackMessage(kind, p)));
  }
  if (telegramBotToken() && telegramChatId()) {
    tasks.push(postTelegram(formatTelegramMessage(kind, p)));
  }

  await Promise.allSettled(tasks);
}

/**
 * Dispatches an event to opted-in subscribers whose proposal ID or tag
 * matches.  Subscribers are grouped by channel so a single webhook post can
 * serve all matching subscribers on that channel.
 */
async function notifySubscribers(kind: EventKind, p: Proposal): Promise<void> {
  const matches = matchingSubscribers(p);
  if (matches.length === 0) return;

  const channels = new Set(matches.map((s) => s.channel));
  const tasks: Promise<void>[] = [];

  if (channels.has("discord") && discordWebhook()) {
    tasks.push(postDiscord(formatDiscordMessage(kind, p)));
  }
  if (channels.has("slack") && slackWebhook()) {
    tasks.push(postSlack(formatSlackMessage(kind, p)));
  }
  if (channels.has("telegram") && telegramBotToken() && telegramChatId()) {
    tasks.push(postTelegram(formatTelegramMessage(kind, p)));
  }

  await Promise.allSettled(tasks);
}

// ── Proposal polling ───────────────────────────────────────────────────────

async function fetchProposals(): Promise<Proposal[]> {
  const res = await fetch(`${apiUrl()}/proposals`);
  if (!res.ok) throw new Error(`API returned ${res.status}`);
  const body = (await res.json()) as
    | Proposal[]
    | { data?: Proposal[]; proposals?: Proposal[] };
  if (Array.isArray(body)) return body;
  return body.data ?? body.proposals ?? [];
}

/** Exported for AWS Lambda single-invocation mode. */
export async function tick(): Promise<void> {
  const proposals = await fetchProposals();
  for (const p of proposals) {
    const key = String(p.id);
    const state = stateOf(p);
    const prev = seen.get(key);
    const votes = voteCountOf(p);
    const prevVotes = seenVotes.get(key);
    seen.set(key, state);
    seenVotes.set(key, votes);

    // First poll seeds the cache so existing proposals are not re-announced.
    if (!initialised) continue;

    if (prev === undefined) {
      await notify("ProposalCreated", p);
      await notifySubscribers("ProposalCreated", p);
      continue;
    }

    if (prevVotes !== undefined && votes > prevVotes) {
      await notify("ProposalVoted", p);
      await notifySubscribers("ProposalVoted", p);
    }

    if (prev === state) continue;
    if (state === "executed") {
      await notify("ProposalExecuted", p);
      await notifySubscribers("ProposalExecuted", p);
    } else if (FINAL_STATES.has(state)) {
      await notify("ProposalFinalised", p);
      await notifySubscribers("ProposalFinalised", p);
    }
  }
  initialised = true;
}

// ── Entry point ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  loadSubscriptions();

  if (!hasChannel()) {
    console.error(
      "No notification channel configured. Set DISCORD_WEBHOOK_URL, SLACK_WEBHOOK_URL and/or TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID.",
    );
    process.exit(1);
  }

  const channels: string[] = [];
  if (discordWebhook()) channels.push("Discord");
  if (slackWebhook()) channels.push("Slack");
  if (telegramBotToken() && telegramChatId()) channels.push("Telegram");

  console.log(
    `Governance alerts bot polling ${apiUrl()}/proposals every ${pollIntervalMs()}ms → ${channels.join(", ")}`,
  );

  for (;;) {
    try {
      await tick();
    } catch (err) {
      console.error("Poll failed:", err);
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs()));
  }
}

if (require.main === module) void main();
