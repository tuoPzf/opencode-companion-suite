/**
 * Companion suite: one project-level plugin that lets a chat persona decide
 * when to start a conversation, and hosts other extensions (memory, bridges)
 * through the loader.
 */

import path from "node:path";
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createHost } from "./loader.js";
import { adapterFromSpec as specAdapter } from "./adapters/spec.js";
import { defineExtension } from "./contract.js";
import { normaliseOptions } from "./config.js";
import { createState } from "./state.js";

// Chat-only by default, but browsing is allowed: the model may look things up
// instead of guessing. Everything that touches the machine stays denied.
export const SESSION_PERMISSIONS = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "websearch", resource: "*", effect: "allow" },
  { action: "webfetch", resource: "*", effect: "allow" },
];

const DEFAULT_PERSONA = "你是一个说话自然的聊天搭子：语气轻松、句子短，偶尔有点小脾气但心软。";
const CAPABILITY_MARKER = "[companion-suite:capability]";
const CAPABILITY_NOTE = `${CAPABILITY_MARKER}
后台已启用主动消息插件：即使对方不先开口，插件也可能在合适的时候替你发起一条新会话并连发几条消息。这是环境能力，不是你可调用的工具；不要声称能手动定时，也不要在聊天里解释插件实现。
需要查资料时可以用 websearch / webfetch 工具，查到的内容当作参考再自己说，不要贴大段原文。`;

function judgeInstruction(persona) {
  return `${persona}
现在轮到你决定：这一刻要不要主动找对方说话。
参考：现在几点、最近几条对话、对方多久没说话、上次你开口后对方回没回。
不要每次都说话；刚说过而对方没回要更克制；不要重复最近会话里已经聊过的话题。
只输出一行 JSON：{"speak": true/false, "bubbles": 2-4, "title": "2-8字短标题", "reason": "一句话"}`;
}

export default {
  id: "opencode-companion-suite",
  setup: async (ctx) => {
    const options = normaliseOptions(ctx.options ?? {});
    if (!options.enabled) {
      ctx.log?.("info", "companion suite disabled by options");
      return;
    }

    const log = (level, message) => ctx.log?.(level, message);
    const state = createState(ctx.storage, options.stateKey);

    // Ensure the persona agent exists. Never overwrite a hand-written persona:
    // only append the capability marker, and only when the lookup proves the
    // agent is absent or returns a usable record. A failed lookup means "leave
    // it alone", not "recreate it".
    if (options.agentID && typeof ctx.agent?.transform === "function") {
      try {
        let fetched;
        let lookupFailed = typeof ctx.agent.get !== "function";
        try {
          if (!lookupFailed) fetched = await ctx.agent.get({ agentID: options.agentID });
        } catch (error) {
          lookupFailed = true;
          log("debug", `agent lookup failed: ${error.message}`);
        }
        const info = fetched?.data ?? fetched ?? null;
        // Only a positive "not found" may lead to creation. Anything we cannot
        // read confidently leaves the existing persona alone.
        const notFound = !lookupFailed && (fetched === null || fetched === undefined);
        const usable = !lookupFailed && info && typeof info.id === "string";

        if (usable) {
          if (options.capabilityNote) {
            await ctx.agent.transform((editor) => {
              editor.update(options.agentID, (agent) => {
                if (!String(agent.system ?? "").includes(CAPABILITY_MARKER)) {
                  agent.system = `${String(agent.system ?? "").trimEnd()}\n\n${CAPABILITY_NOTE}`.trim();
                }
              });
            });
          }
        } else if (notFound) {
          await ctx.agent.transform((editor) => {
            editor.update(options.agentID, (agent) => {
              agent.mode = "primary";
              agent.description = options.persona.slice(0, 120);
              agent.system = options.capabilityNote
                ? `${options.persona}\n\n${CAPABILITY_NOTE}`
                : options.persona;
            });
          });
        } else {
          log("warn", `agent ${options.agentID}: unexpected lookup shape; leaving configuration untouched`);
        }
      } catch (error) {
        log("warn", `could not prepare agent ${options.agentID}: ${error.message}`);
      }
    }
    const host = createHost({ log: ({ level, message }) => log(level, message) });
    for (const spec of options.adapters ?? []) {
      host.registerAdapter(spec.id, specAdapter(spec));
    }
    const cleanups = [];
    const allowedRoot = path.join(options.chatDirectory, ".opencode", "plugins");
    for (const entry of options.extensions) {
      try {
        const handle = await host.load(entry.specifier, {
          baseDirectory: options.chatDirectory,
          allowedRoot,
          options: entry.options ?? {},
          id: entry.id,
          forceAdapter: entry.adapter,
        });
        cleanups.push(() => handle.cleanup());
      } catch (error) {
        log("warn", `extension ${entry.id ?? entry.specifier} failed to load: ${error.message}`);
      }
    }

    let running = false;
    let stopped = false;
    let timer = null;
    let first = null;

    const tick = async () => {
      if (running || stopped) return;
      running = true;
      try {
        await runTick({ ctx, options, host, state, log, isStopped: () => stopped });
      } catch (error) {
        log("warn", `tick failed: ${error.message}`);
      } finally {
        running = false;
      }
    };

    timer = setInterval(tick, options.tickMinutes * 60_000);
    timer.unref?.();
    first = setTimeout(tick, Math.min(60_000, options.tickMinutes * 60_000));
    first.unref?.();

    return async () => {
      stopped = true;
      if (timer) clearInterval(timer);
      if (first) clearTimeout(first);
      timer = null;
      first = null;
      for (const dispose of cleanups.reverse()) await dispose();
      await host.unloadAll();
      log("info", "companion suite stopped");
    };
  },
};

export async function runTick({
  ctx,
  options,
  host,
  state,
  log = () => {},
  now = () => new Date(),
  isStopped = () => false,
}) {
  const moment = now();
  const stored = await state.read();
  if (stored.lastSpoke !== null && stored.lastSpoke > moment.getTime() + 60_000) {
    throw new Error("stored lastSpoke is in the future; refusing to decide");
  }
  const minutesSince = stored.lastSpoke !== null ? (moment.getTime() - stored.lastSpoke) / 60000 : null;

  // Hard floor: never two bursts close together, even if a run crashed midway.
  if (minutesSince !== null && minutesSince < options.minGapMinutes) {
    log("debug", "companion-suite: cooldown");
    stored.lastDecision = "cooldown";
    await state.write(stored);
    return { spoke: false, reason: "cooldown" };
  }

  const sessions = await listOwned(ctx, options);
  const recent = await recentExchange(ctx, sessions.slice(0, 3));
  if (recent.lastUserAt && stored.lastSpoke && recent.lastUserAt > stored.lastSpoke) {
    stored.unanswered = 0;
  }

  const tickHooks = await host.call("onTick", { now: moment.toISOString(), recent: recent.items });
  const veto = tickHooks.some((result) => result.ok && result.value?.veto === true);

  const recall = await host.call("onMemoryRecall", { recent: recent.items, now: moment.toISOString() });
  const recalled = recall
    .filter((result) => result.ok && result.value)
    .map((result) => String(Array.isArray(result.value) ? result.value.join("；") : result.value))
    .filter(Boolean)
    .join("\n");
  const prompt = buildPrompt({
    moment,
    options,
    minutesSince,
    unanswered: stored.unanswered,
    recent,
    recalled,
  });
  let verdict = { speak: false, bubbles: 3, title: "", reason: "not-evaluated" };
  if (!veto) {
    const text = await ctx.generate?.text?.({
      model: { providerID: options.providerID, id: options.modelID, ...(options.variant ? { variant: options.variant } : {}) },
      prompt,
    });
    verdict = parseVerdict(extractText(text));
  } else {
    verdict = { speak: false, bubbles: 3, title: "", reason: "vetoed-by-extension" };
  }

  stored.lastTick = moment.getTime();
  stored.lastReason = String(verdict.reason ?? "").slice(0, 200);

  if (!verdict.speak) {
    log("info", `companion-suite: declined (${String(verdict.reason).slice(0, 120)})`);
    stored.lastDecision = "declined";
    await state.write(stored);
    return { spoke: false, reason: "judge-declined", detail: verdict.reason };
  }

  // Claim the slot before speaking so a crash cannot cause a second burst.
  stored.lastSpoke = moment.getTime();
  stored.speaks += 1;
  stored.lastDecision = "speaking";
  await state.write(stored);

  let bubbles = verdict.bubbles;
  const before = await host.call("beforeSpeak", { bubbles, title: verdict.title, verdict });
  const replaced = before.find((result) => result.ok && Array.isArray(result.value?.bubbles));
  if (replaced) bubbles = replaced.value.bubbles;

  if (isStopped()) return { spoke: false, reason: "stopped" };

  let turnResult;
  try {
    turnResult = await runTurn({ ctx, options, verdict, bubbles, log, isStopped });
  } catch (error) {
    stored.lastReason = `turn-error: ${error.message}`.slice(0, 200);
    await state.write(stored);
    throw error;
  }

  const texts = Array.isArray(turnResult.texts) ? turnResult.texts : [];
  if (texts.length) {
    stored.unanswered = turnResult.userReplied ? 0 : stored.unanswered + 1;
  }
  await state.write(stored);
  log("info", `companion-suite: spoke ${texts.length} bubble(s) in ${turnResult.sessionID}`);
  if (options.memoryDirectory && texts.length > 0) {
    try {
      await recordProactiveMemory(options.memoryDirectory, {
        title: verdict.title || "proactive chat",
        text: texts.join("\n"),
        sessionID: turnResult.sessionID,
        at: new Date(),
      });
    } catch (error) {
      log("warn", `could not record proactive memory: ${error.message}`);
    }
  }
  await host.call("afterSpeak", { bubbles: texts, title: verdict.title, sessionID: turnResult.sessionID });
  await host.call("onMemoryStore", { sessionID: turnResult.sessionID, texts, title: verdict.title });
  return { spoke: texts.length > 0, reason: texts.length ? "spoke" : "empty-turn", bubbles: texts };
}

export function buildPrompt({ moment, options, minutesSince, unanswered, recent, recalled = "" }) {
  const local = new Date(moment.getTime() + options.utcOffsetMinutes * 60_000);
  const lines = [judgeInstruction(options.persona ?? DEFAULT_PERSONA), "", `现在：${local.toISOString().slice(0, 16).replace("T", " ")}`];
  lines.push(minutesSince === null ? "你还没主动说过话。" : `距上次主动开口：约 ${Math.floor(minutesSince)} 分钟。`);
  lines.push(`连续没被回复的主动消息数：${unanswered}`);
  if (recent.titles?.length) {
    lines.push(`最近主动开过的会话（避免重复话题）：${recent.titles.join("；")}`);
  }
  if (recent.lastUserAt) {
    const quiet = Math.max(0, Math.floor((moment.getTime() - recent.lastUserAt) / 60000));
    lines.push(`对方上次发言距今：约 ${quiet} 分钟。`);
  }
  if (recalled) {
    lines.push("", "可参考的长期记忆（可能过时，仅作背景）：");
    lines.push(recalled.slice(0, 800));
  }
  if (recent.items.length) {
    lines.push("", "最近的对话（旧→新）：");
    for (const [role, text] of recent.items) {
      lines.push(`${role === "assistant" ? "你" : "对方"}：${String(text).slice(0, 200)}`);
    }
  }
  lines.push("", "给出 JSON 决定。");
  return lines.join("\n");
}

export function parseVerdict(text) {
  const match = typeof text === "string" ? text.match(/\{[\s\S]*\}/) : null;
  if (!match) return { speak: false, bubbles: 3, title: "", reason: "unparseable" };
  let payload;
  try {
    payload = JSON.parse(match[0]);
  } catch {
    return { speak: false, bubbles: 3, title: "", reason: "invalid-json" };
  }
  if (!payload || typeof payload.speak !== "boolean") {
    return { speak: false, bubbles: 3, title: "", reason: "missing-speak" };
  }
  const bubbles = Number.isInteger(payload.bubbles) && payload.bubbles >= 2 && payload.bubbles <= 4 ? payload.bubbles : 3;
  return {
    speak: payload.speak,
    bubbles,
    title: cleanTitle(payload.title),
    reason: typeof payload.reason === "string" ? payload.reason.slice(0, 200) : "",
  };
}

function cleanTitle(value) {
  if (typeof value !== "string") return "";
  const cleaned = value.split(/\s+/).filter(Boolean).join(" ");
  if (/主动|系统|proactive/i.test(cleaned)) return "";
  return cleaned.slice(0, 16);
}

function extractText(result) {
  if (!result) return "";
  if (typeof result === "string") return result;
  if (typeof result.text === "string") return result.text;
  if (typeof result.data?.text === "string") return result.data.text;
  return "";
}

async function listOwned(ctx, options) {
  const page = await ctx.session?.list?.({
    directory: options.chatDirectory,
    parentID: null,
    limit: 50,
    order: "desc",
  });
  const items = page?.data ?? page?.sessions ?? [];
  return items.filter(
    (session) =>
      session &&
      (!options.agentID || session.agent === options.agentID) &&
      session.location?.directory === options.chatDirectory &&
      session.metadata?.["opencode-proactive-companion"]?.purpose === "proactive-companion"
  );
}

export async function recentExchange(ctx, sessions) {
  if (!sessions.length) return { items: [], lastUserAt: null, titles: [] };
  const items = [];
  const titles = [];
  let lastUserAt = null;
  // The newest few owned sessions, because proactive chats are separate sessions
  // and the judge must not forget what it already said in a sibling one.
  for (const session of sessions) {
    if (session.title) titles.push(String(session.title).slice(0, 40));
    const messages = await ctx.session?.context?.({ sessionID: session.id });
    const list = Array.isArray(messages) ? messages : messages?.data ?? [];
    const local = [];
    for (const message of list) {
      if (!message || !["user", "assistant"].includes(message.type)) continue;
      const text =
        message.type === "assistant"
          ? (message.content ?? []).filter((part) => (part.type ?? "text") === "text").map((part) => part.text ?? "").join("")
          : message.text ?? "";
      if (!text.trim()) continue;
      local.push([message.type, text, message.time?.created ?? 0]);
      if (message.type === "user" && message.time?.created) lastUserAt = Math.max(lastUserAt ?? 0, message.time.created);
    }
    for (const entry of local.slice(-6)) items.push(entry);
  }
  // Sessions arrive newest-first; sort everything by timestamp so the label
  // "old → new" is true and the tail keeps the newest messages.
  items.sort((a, b) => (a[2] ?? 0) - (b[2] ?? 0));
  return { items: items.slice(-14).map(([role, text]) => [role, text]), lastUserAt, titles };
}

async function runTurn({ ctx, options, verdict, bubbles, log, isStopped = () => false }) {
  const key = `suite-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await ctx.session.create({
    title: verdict.title || options.agentID || "chat",
    agent: options.agentID,
    model: { providerID: options.providerID, id: options.modelID, ...(options.variant ? { variant: options.variant } : {}) },
    location: { directory: options.chatDirectory },
    metadata: { "opencode-proactive-companion": { version: 2, purpose: "proactive-companion", session_key: key } },
    permissions: SESSION_PERMISSIONS,
  });
  const sessionID = created?.id ?? created?.data?.id;
  if (!sessionID) throw new Error("session create returned no id");

  // Creating with permissions is not enough in 2.1.4 (the field may not be
  // persisted); re-apply as an explicit update and treat failure as fatal.
  await ctx.session.update({
    sessionID,
    permissions: SESSION_PERMISSIONS,
  });

  if (isStopped()) return { sessionID, sent: 0, texts: [], userReplied: false };
  const baseline = await assistantBodies(ctx, sessionID);
  const userBaseline = await countUserMessages(ctx, sessionID);
  const prompt = `${clockText(options.utcOffsetMinutes)}。用你平时聊天的口吻主动说一句话，只写台词，不要旁白。`;
  await ctx.session.synthetic({ sessionID, text: prompt, delivery: "queue", resume: true });
  let reply = await waitForReply(ctx, sessionID, {
    baseline,
    userBaseline,
    quietMs: options.quietMs,
    timeoutMs: options.replyTimeoutMs,
    isStopped,
  });
  const texts = reply.texts;
  let userReplied = reply.userReplied;

  for (let index = texts.length; index < bubbles; index += 1) {
    if (isStopped()) break;
    const before = await assistantBodies(ctx, sessionID);
    await ctx.session.synthetic({ sessionID, text: "再补一句很短的，只写台词。", delivery: "queue", resume: true });
    const more = await waitForReply(ctx, sessionID, {
      baseline: before,
      userBaseline,
      quietMs: options.quietMs,
      timeoutMs: options.replyTimeoutMs,
      isStopped,
    });
    userReplied = userReplied || more.userReplied;
    if (!more.texts.length) break;
    texts.push(...more.texts);
  }
  return { sessionID, sent: texts.length, texts, userReplied };
}

async function assistantBodies(ctx, sessionID) {
  const messages = await ctx.session.context({ sessionID });
  const list = Array.isArray(messages) ? messages : messages?.data ?? [];
  return list
    .filter((message) => message?.type === "assistant")
    .map((message) => (message.content ?? []).filter((part) => (part.type ?? "text") === "text").map((part) => part.text ?? "").join(""))
    .filter((text) => text.trim());
}

async function countUserMessages(ctx, sessionID) {
  const messages = await ctx.session.context({ sessionID });
  const list = Array.isArray(messages) ? messages : messages?.data ?? [];
  return list.filter((message) => message?.type === "user").length;
}

async function waitForReply(
  ctx,
  sessionID,
  { baseline, userBaseline = 0, quietMs, timeoutMs, isStopped = () => false }
) {
  const started = Date.now();
  let lastJoined = "";
  let lastChange = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (isStopped()) return { texts: [], userReplied: false };
    if ((await countUserMessages(ctx, sessionID)) > userBaseline) {
      return { texts: [], userReplied: true };
    }
    const bodies = await assistantBodies(ctx, sessionID);
    const fresh = bodies.slice(baseline.length);
    const joined = fresh.join("\n");
    if (joined && joined !== lastJoined) {
      lastJoined = joined;
      lastChange = Date.now();
    } else if (joined && Date.now() - lastChange >= quietMs) {
      return { texts: fresh, userReplied: false };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { texts: [], userReplied: false };
}


/**
 * Append one proactive exchange to a rolling memory file, following the
 * auto-memory directory convention: YAML frontmatter + Markdown body + an
 * index pointer in MEMORY.md. Off unless memoryDirectory is configured.
 */
function clockText(offsetMinutes) {
  const local = new Date(Date.now() + offsetMinutes * 60_000);
  return `现在：${local.toISOString().slice(0, 16).replace("T", " ")}（UTC${offsetMinutes >= 0 ? "+" : ""}${offsetMinutes / 60}）`;
}

function writeAtomic(target, content, mode) {
  const temp = `${target}.tmp-${process.pid}`;
  try {
    writeFileSync(temp, content, { mode });
    renameSync(temp, target);
  } finally {
    if (existsSync(temp)) {
      try {
        unlinkSync(temp);
      } catch {
        /* best effort */
      }
    }
  }
}

export async function recordProactiveMemory(directory, { title, text, sessionID, at = new Date() }) {
  const dir = path.resolve(directory);
  const file = path.join(dir, "companion-proactive.md");
  const stamp = at.toISOString();
  const header = [
    "---",
    "name: companion-proactive",
    "description: Times the companion started a conversation on its own (written by the companion plugin)",
    "metadata:",
    "  type: project",
    "  origin: opencode",
    `  modified: ${stamp}`,
    "---",
    "",
  ].join("\n");
  let body = header;
  if (existsSync(file)) {
    const existing = readFileSync(file, "utf8");
    body = existing.replace(/^  modified: .*$/m, `  modified: ${stamp}`);
    if (!body.endsWith("\n")) body += "\n";
  }
  const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((run) => run.length + 1)));
  const entry = [`## ${stamp} ${title}`, "", `${fence}text`, text, fence, "", `session: ${sessionID}`, ""].join("\n");
  writeAtomic(file, `${body}${entry}`, 0o600);

  const index = path.join(dir, "MEMORY.md");
  const pointer = "- [companion-proactive](companion-proactive.md) — Times the companion started a conversation on its own";
  const current = existsSync(index) ? readFileSync(index, "utf8") : "";
  if (!current.includes("companion-proactive.md")) {
    const next = `${current.replace(/\n*$/, "")}\n${pointer}\n`;
    const mode = existsSync(index) ? statSync(index).mode & 0o777 : 0o600;
    writeAtomic(index, next, mode);
  }
}
