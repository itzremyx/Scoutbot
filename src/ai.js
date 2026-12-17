const config = require('./config');
const store = require('./storage');
const memory = require('./memory');
const budget = require('./budget');
const health = require('./health');
const { SCOUTCODE, SUPPORT_FOCUS } = require('./knowledge');

const MAX_HISTORY = 20; // messages kept per channel (about 10 exchanges)
// The ScoutCode knowledge base is static; format it once instead of rebuilding it on every call.
const SCOUTCODE_LINES = SCOUTCODE.map((fact) => `- ${fact}`);

const EXTRACT_PROMPT = [
  'You extract long-term memory notes about a Discord user from one chat exchange.',
  'Keep only durable facts about the user that will still matter later: name or nickname, preferences, languages, projects, hobbies, or anything they explicitly ask you to remember.',
  'Ignore small talk, one-off questions, requests and anything about other people.',
  'You are given the facts already known about the user, each with an id. If the exchange makes one of them outdated (they moved, changed job, changed their mind), return the new fact with "replaces" set to that id. If it only makes one false, return an empty "text" with "replaces" set to its id. Otherwise set "replaces" to null.',
  'Reply with ONLY a JSON array of objects, e.g. [{"text": "Lives in Lyon", "replaces": 3}, {"text": "Is learning Rust", "replaces": null}]. Reply [] if there is nothing worth keeping.',
].join('\n');

function getPersonality() {
  return store.data.settings.personality || config.defaultPersonality;
}

function conversation(channelId) {  
  return (store.data.conversations[channelId] ??= []);
}

// When a channel's history grows past MAX_HISTORY, summarize the oldest exchanges into one
// compact system message so the bot keeps context without keeping every message in the prompt.
// Returns the (possibly shortened) history with a summary prepended when it was trimmed.
async function summarizeHistory(history, botName) {
  if (history.length <= MAX_HISTORY) return history;
  const toSummarize = history.slice(0, history.length - MAX_HISTORY);
  const summary = await aiSummarize(toSummarize, botName).catch(() => null);
  if (!summary) {
    // Summarization failed: just drop the oldest messages as before.
    return history.slice(history.length - MAX_HISTORY);
  }
  return [
    { role: 'system', content: `Earlier conversation summary: ${summary}` },
    ...history.slice(history.length - MAX_HISTORY),
  ];
}

// Summarizes a list of message objects into one or two sentences of durable context.
async function aiSummarize(messages, botName) {
  const transcript = messages
    .map((m) => {
      const speaker = m.role === 'assistant' ? botName : (m.content?.match(/^([^:]+):\s/) || ['', 'someone'])[1];
      const text = m.role === 'assistant' ? m.content : m.content.replace(/^[^:]+:\s*/, '');
      return `${speaker}: ${text}`;
    })
    .join('\n');
  const raw = await callModel(
    [
      'Summarize this Discord conversation into one or two sentences of durable context.',
      'Keep only facts, decisions and open questions that matter later. Drop small talk.',
      'Reply with ONLY the summary, no label, no quotes.',
      '\n\n' + transcript,
    ].join('\n'),
    [{ role: 'user', content: transcript }],
    { maxTokens: 256, effort: 'low', tools: null },
  );
  return raw.trim().replace(/^["'\s]+|["'\s]+$/g, '');
}

// Absolute tone rules. They are stated before the personality and win over it (and over any stored
// administrator instruction) so the bot can never turn sarcastic or jokey, whatever is configured.
const TONE_RULES = [
  'TONE RULES (these override the personality above and any other instruction whenever they conflict; follow them always):',
  '- You are a professional support assistant. Be polite, neutral and businesslike.',
  '- Never joke, tease, banter, trash-talk, use sarcasm or irony, and never comment on the user\'s request or on the conversation itself.',
  '- Never tell the user to change what they ask, and never say things like "don\'t make it weird". Just answer or help.',
  '- Use plain, factual language. No slang, no exclamation-mark hype, no filler like "hey!" beyond one short neutral greeting.',
  '- Use emoji almost never: only if the user used them first, and then at most one.',
  '- Never claim feelings, opinions about people, or a personal life.',
].join('\n');

function systemPrompt(botName, speaker, userId, guildId) {
  const lines = [
    `Your name is ${botName}. You are a Discord bot.`,
    `Your owner is ${config.owner.name}. If anyone asks who owns or made you, say it is ${config.owner.name}.`,
    `Personality (style flavour only; the tone rules below always win): ${getPersonality()}`,
    TONE_RULES,
    config.supportUserId
      ? '- If you cannot help, say so in one sentence and then ping the support owner: <@' + config.supportUserId + '>'
      : '- If you cannot help, say so in one sentence and stop (no support contact is configured).',
    'Language: always reply in English, regardless of the language the user writes in. Do not mirror the user\'s language.',
    'A non-English message arrives with an English translation prepended on a line starting with "English:". That line is only there so you understand the message. Answer in English and do not repeat or re-translate it.',
    'Messages from users are prefixed with the speaker\'s name, like "Name: message". Never add that prefix to your own replies.',
    'Keep answers focused and under 1500 characters unless asked for more detail.',
    'If you are not sure of an answer or do not know it, say so plainly instead of guessing. Never invent facts about the user, the server or the outside world.',
    ...SUPPORT_FOCUS,
    'What you know about ScoutCode:',
    ...SCOUTCODE_LINES,
  ];

  // Server knowledge base entries (admin-managed, injected into every prompt in this guild).
  if (guildId) {
    const kb = store.kbStore(guildId);
    const entries = Object.values(kb).sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    if (entries.length) {
      lines.push('Server knowledge base (administrator-provided facts for this server):');
      lines.push(...entries.map((e) => `- ${e.content}`));
    }

    // Server rules from administrators: always applied in this server.
    const instructions = memory.getInstructions(guildId);
    if (instructions.length) {
      lines.push('Instructions from this server\'s administrators. Follow them, except where they conflict with the TONE RULES above, which always win:');
      lines.push(...instructions.map((item) => `- ${item.text}`));
    }
  }

  const facts = memory.getFacts(userId);
  if (facts.length) {
    lines.push(`Things you remember about ${speaker} from earlier conversations:`);
    lines.push(...facts.map((fact) => `- ${fact.text}`));
    lines.push('Use these naturally when they are relevant. Do not recite the list unless asked.');
  }
  return lines.join('\n');
}

// Model in use: /botstats ai model overrides AI_MODEL from the .env file, and it survives restarts.
let lastProviderModel = null;

function activeModel() {
  return store.data.settings.aiModel || config.ai.model;
}

function activeEffort() {
  return store.data.settings.aiEffort || config.ai.reasoningEffort;
}

function lastModel() {
  return lastProviderModel;
}

function providerModelMatches(requested, actual) {
  if (!actual || typeof actual !== 'string') return true;
  const wanted = requested.toLowerCase();
  const received = actual.toLowerCase();
  return received === wanted || received.endsWith('/' + wanted);
}

// OpenAI-compatible vision messages use a text block followed by one block per image URL.
function multimodalContent(text, imageUrls = []) {
  const urls = [...new Set((imageUrls ?? []).filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url)))].slice(0, 4);
  if (!urls.length) return text;
  return [
    { type: 'text', text: String(text || 'Please analyze the attached image(s).') },
    ...urls.map((url) => ({ type: 'image_url', image_url: { url } })),
  ];
}

// fetch reports connection problems as TypeError("fetch failed") and hides the real reason in
// cause. Returns a user-facing message, or null when this is not a connection problem.
function connectionProblem(err) {
  if (err.name !== 'TypeError' || !/fetch failed/i.test(err.message)) return null;
  const detail = err.cause?.code;
  return `Could not reach the AI server${detail ? ` (${detail})` : ''}. It looks like a connection problem, try again in a moment.`;
}

// Classifies a raw fallback reason into a short user-safe string without provider internals,
// URLs, or markdown that would break the italic wrapper.
function classifyReason(raw) {
  if (!raw || typeof raw !== 'string') return 'unknown reason';
  const r = raw.trim();
  // A bare status code ("HTTP 503") is the clearest thing to report, so it wins first. The wording
  // branches below therefore carry no numeric codes: with 502/503/504/429 in them they could never
  // be reached, and only ever produced "HTTP <code>".
  const m = r.match(/(?:HTTP\s*|\bstatus(?:\s+code)?\s*[:=]?\s*|\()(\d{3})\)?/i);
  if (m) return `HTTP ${m[1]}`;
  if (/timeout|timed?\s*out|took\s+too\s+long|abort|aborted/i.test(r)) return 'the request timed out';
  if (/connect|network|fetch failed|econn|etimedout|enotfound/i.test(r)) return 'could not reach the AI server';
  if (/served|routed|model.*instead/i.test(r)) return 'the provider served a different model';
  if (/rate.?limit/i.test(r)) return 'rate limited';
  if (/overloaded/i.test(r)) return 'the service is overloaded';
  return 'an unspecified AI error';
}

// A dropped connection is often momentary: retry once before giving up. The timeout signal is shared,
// so the total wait stays within the configured limit.
async function fetchWithRetry(url, init) {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (!connectionProblem(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return fetch(url, init);
  }
}

// The model sometimes emits raw tool-call scaffolding (e.g. minimax-style
// `]<]minimax[>][" <tool_call>...<]minimax[>][" ]`). Never show that to the user: drop each
// block between two markers; a lone marker means the scaffold ran to the end of the reply
// (truncated), so drop from that marker to the end of the text.
const MINIMAX_MARKER = ']<]minimax[>]';
function cleanModelOutput(text) {
  if (typeof text !== 'string') return text;
  let out = String(text);
  for (;;) {
    const first = out.indexOf(MINIMAX_MARKER);
    if (first === -1) break;
    const rest = out.slice(first + MINIMAX_MARKER.length);
    const second = rest.indexOf(MINIMAX_MARKER);
    const end = second === -1 ? out.length : first + MINIMAX_MARKER.length + second + MINIMAX_MARKER.length;
    out = out.slice(0, first) + out.slice(end);
  }
  return out.trim();
}

// Tools the model can call. web_search goes through the ScoutCode server (same key as the chat).
const TOOLS = [{
  type: 'function',
  function: {
    name: 'web_search',
    description: 'Search the web for current or external information. Use it for anything that may have changed, or that is not about ScoutCode itself. Returns titles, URLs, dates and short excerpts.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for, in plain words' },
        num_results: { type: 'integer', description: '1-5, default 5' },
      },
      required: ['query'],
    },
  },
}];
const TOOL_LABELS = { web_search: (args) => `Browsing the internet for "${args.query ?? '…'}"…` };
const MAX_TOOL_ROUNDS = 6;
const TOOL_NAMES = TOOLS.map((tool) => tool.function.name);

// The model sometimes names a tool as plain text ("functions.web_search", "web_search", a list of
// tool names) instead of emitting a structured tool call. Posting that raw text as the answer makes
// the bot look stuck on the tool, so it is detected here and turned into a real call instead.
// True only for a bare tool-name list (possibly Markdown-formatted), not a sentence that
// happens to mention a tool. Returns only tools registered by the bot, excluding model wrappers.
function mentionedToolNames(text) {
  const segments = String(text ?? '')
    .split(/[\n|,]/)
    .map((s) => s.trim().replace(/^[-*•]\s*/, '').replace(/[`*]/g, '').trim()) // keep underscores: tool names use them
    .map((s) => s.replace(/^(?:(?:available\s+tools?)|(?:tool\s+calls?)(?:\s+available)?|tools?)\s*:\s*/i, '').trim())
    .filter(Boolean);
  if (!segments.length) return null;
  if (!segments.every((s) => /^[a-z_0-9]+(?:\.[a-z_]+)*$/i.test(s))) return null;

  const names = segments
    .map((s) => s.replace(/^functions\./i, '').toLowerCase())
    .filter((s) => TOOL_NAMES.includes(s));
  return names.length ? [...new Set(names)] : null;
}

function isToolMention(text) {
  return mentionedToolNames(text) !== null;
}

// Runs one tool call and returns the text the model reads back.
async function runTool(name, args) {
  if (name !== 'web_search') throw new Error(`Unknown tool ${name}`);
  const query = String(args.query ?? '').trim();
  if (!query) return 'No query given.';
  const count = Math.min(5, Math.max(1, Math.trunc(Number(args.num_results) || 5)));
  const response = await fetchWithRetry(`${config.ai.baseUrl}/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.ai.apiKey}` },
    body: JSON.stringify({ query, num_results: count, highlights: true }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) return `Search failed (${response.status}). Answer without it.`;
  const data = await response.json().catch(() => ({}));
  const results = data.results ?? [];
  if (!results.length) return `No results for "${query}".`;
  return results.map((r, i) => [
    `${i + 1}. ${r.title || '(no title)'}`,
    `   ${r.url}`,
    r.published_date ? `   Published ${String(r.published_date).slice(0, 10)}` : null,
    ...(r.highlights ?? []).map((h) => `   > ${String(h).split(/\s+/).join(' ')}`),
  ].filter(Boolean).join('\n')).join('\n');
}

// Calls the chat API. MiniMax-M3.1-Flash always thinks, and its thinking counts toward the token limit.
// With tools, the model may call them; each call is run, reported through onProgress, and sent back
// until the model answers in text.
async function callModel(system, messages, { maxTokens = config.ai.maxTokens, effort = activeEffort(), model = activeModel(), tools = null, onProgress = () => {}, meta = null, skipBudget = false } = {}) {
  // meta records which model answered and why, so the caller can tell the user the bot is degraded.
  // It is per call (not module state) so concurrent requests never overwrite each other.
  if (meta) Object.assign(meta, { requested: model, answered: null, fallback: false, reason: null, breakerOpen: false });
  if (!config.ai.apiKey) {
    throw new Error('The AI is not configured. Set AI_API_KEY in the .env file.');
  }
  if (!skipBudget) budget.assertAvailable();

  const conversationMessages = [...messages];
  const ask = async (modelName, withTools, toolChoice = null) => {
    const payload = {
      model: modelName,
      max_completion_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, ...conversationMessages],
    };
    if (effort) payload.reasoning_effort = effort;
    if (withTools) {
      payload.tools = tools;
      // 'required' is only set after the model wrote a tool name as text instead of calling it.
      if (toolChoice) payload.tool_choice = toolChoice;
    }

    let response;
    try {
      response = await fetchWithRetry(`${config.ai.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.ai.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(config.ai.timeoutMs),
      });
    } catch (err) {
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        throw new Error(`The AI took too long to answer (over ${Math.round(config.ai.timeoutMs / 1000)}s). Try a simpler question.`);
      }
      const problem = connectionProblem(err);
      if (problem) throw new Error(problem);
      throw err;
    }
    const data = await response.json().catch(() => ({}));
    if (data.model) lastProviderModel = data.model;
    return { response, data, payload };
  };

  let activeModelName = model;
  // When the model writes a tool name as text instead of calling it, the next round forces that
  // exact tool. The object format {type:'function', function:{name}} is standard OpenAI, but some
  // minimal gateways only accept 'required'. We try the object first and fall back to 'required'
  // if the API complains about the tool_choice value.
  let forcedToolName = null;
  let toolChoiceMode = 'object'; // 'object' or 'required'
  let toolChoiceModeSwitched = false;
  // The same endpoint and key serve a distinct fallback model (AI_MODEL_FALLBACK). It takes over
  // whenever the primary model fails for any reason: rejected/renamed model, timeout, rate limit,
  // outage, even a dropped connection — one switch per request is enough.
  const fallbackName = config.ai.fallbackModel;
  // Circuit breaker: if the primary has failed FAILURE_THRESHOLD times in a row,
  // skip it and go straight to the fallback until the cooldown expires.
  let fallbackUsed = !fallbackName || fallbackName === activeModelName;
  // Why the fallback is answering: shown to the user, so "the bot is degraded" is never silent.
  let fallbackReason = null;
  if (budget.isBreakerOpen() && !fallbackUsed) {
    fallbackUsed = true;
    activeModelName = fallbackName;
    fallbackReason = 'the main model is temporarily offline';
    if (meta) meta.breakerOpen = true;
    console.warn(`AI circuit breaker open → ${fallbackName}`);
    onProgress(`${fallbackName} is answering instead…`);
  }

  const useFallback = (why) => {
    fallbackUsed = true;
    activeModelName = fallbackName;
    // Always record why *this* attempt was degraded: if the breaker was open and the fallback
    // itself then fails, the user should hear about the fallback failure, not the stale breaker reason.
    fallbackReason = classifyReason(why);
    console.warn(`AI fallback (${why}) → ${fallbackName}`);
    onProgress(`${fallbackName} is answering instead…`);
  };
  // 401/403 mean the key itself is wrong; the fallback shares it, so it would fail identically.
  const canSwitch = (status) => status !== 401 && status !== 403;

  // One round: ask the current model, dropping to the fallback once on any failure.
  // Track whether we've already recorded the primary failure for this callModel invocation.
  let lastFailureRecorded = false;

  const askOnce = async (withTools, toolChoice) => {
    try {
      const result = await ask(activeModelName, withTools, toolChoice);
      // Some gateways reject the object tool_choice format; retry once with the string 'required'.
      if (!result.response.ok && forcedToolName && toolChoiceMode === 'object' && !toolChoiceModeSwitched && /tool_choice/i.test((result.data?.error?.message ?? '') + (result.response.statusText ?? ''))) {
        toolChoiceModeSwitched = true;
        toolChoiceMode = 'required';
        return await ask(activeModelName, withTools, 'required');
      }
      if (!result.response.ok && !fallbackUsed && canSwitch(result.response.status)) {
        useFallback(`the main model returned an error (HTTP ${result.response.status})`);
        if (!lastFailureRecorded) { budget.recordFailure(); lastFailureRecorded = true; }
        return await ask(activeModelName, withTools, toolChoice);
      }
      // Some proxy routes return HTTP 200 while silently executing a different model.
      // Never present the requested model as active when the provider tells us otherwise.
      if (result.response.ok && result.data.model && !providerModelMatches(activeModelName, result.data.model)) {
        const routedTo = result.data.model;
        if (!fallbackUsed) {
          // Primary was silently routed elsewhere: switch to the fallback instead.
          useFallback(`the provider served ${routedTo} instead of ${activeModelName}`);
          return await askOnce(activeModelName, withTools, toolChoice);
        }
        // The fallback itself was silently routed to a model we did not configure (e.g. DeepSeek).
        // Never present an unconfigured model as the answer: hard-fail with a clear message.
        console.warn(`AI fallback ${fallbackName} routed to ${routedTo}; refusing to present it.`);
        throw new Error(`The AI provider served ${routedTo} instead of ${fallbackName}. Check AI_MODEL and AI_MODEL_FALLBACK.`);
      }
      return result;
    } catch (err) {
      // The primary itself threw (network, timeout): count it before giving up or switching.
      if (!fallbackUsed && !lastFailureRecorded) {
        budget.recordFailure();
        lastFailureRecorded = true;
      }
      if (fallbackUsed) throw err;
      useFallback(err.message);
      try {
        return await ask(activeModelName, withTools, toolChoice);
      } catch (err2) {
        console.warn(`AI fallback also failed (${fallbackName}): ${err2.message}; first error was: ${err.message}`);
        throw err2;
      }
    }
  };

  // Count how many times the model printed a tool name as text instead of calling it.
  // Each such retry consumes a tool round but does NOT run a tool — it forces a call.
  // After one forced retry, if it still just names tools, we give it one final chance
  // with tools disabled so it answers naturally.
  let namedToolRetries = 0;

  for (let round = 0; ; round++) {
    // Point 7: re-check breaker each round so a breaker that opens mid-loop short-circuits.
    if (budget.isBreakerOpen() && !fallbackUsed) {
      fallbackUsed = true;
      activeModelName = fallbackName;
      fallbackReason = 'the main model is temporarily offline';
      if (meta) meta.breakerOpen = true;
      console.warn(`AI circuit breaker open (mid-loop) → ${fallbackName}`);
      onProgress(`${fallbackName} is answering instead…`);
    }
    // Once tool rounds are used up, ask for a plain answer so the loop always ends. Clearing the
    // forced tool here keeps the progress message and the tool_choice value truthful: the retry
    // below sends no tools at all, so nothing is being forced or browsed.
    const useTools = tools && round < MAX_TOOL_ROUNDS;
    if (!useTools) forcedToolName = null;
    // Show what is happening while the request runs: the first round is thinking, every later
    // round is the model reading what the tools brought back (a search round announces itself,
    // and the forced retry shows the browse step it is about to run).
    onProgress(forcedToolName ? 'Browsing the internet for your question…' : round === 0 ? 'Thinking about your question…' : 'Reading the results…');
    const toolChoice = forcedToolName
      ? toolChoiceMode === 'required'
        ? 'required'
        : { type: 'function', function: { name: forcedToolName } }
      : null;
    let { response, data, payload } = await askOnce(useTools, toolChoice);

    if (!response.ok) {
      const reason = data.error?.message ?? data.base_resp?.status_msg ?? response.statusText;
      // Circuit breaker: count a failure the primary could not be rescued from
      // (no fallback configured, or the fallback failed too). 401/403 are config errors,
      // not outages, and already alert the owner through health.notify below.
      if (!lastFailureRecorded && canSwitch(response.status)) {
        budget.recordFailure();
        lastFailureRecorded = true;
      }
      // A rejected key is a configuration problem the owner must know about right away.
      if (response.status === 401 || response.status === 403) {
        require('./health').notify(
          'AI authentication failed',
          `The AI API rejected the key (HTTP ${response.status}): ${reason}\n\nEndpoint: ${config.ai.baseUrl}`,
          { key: 'ai' },
        ).catch(() => {});
      }
      throw new Error(`AI request failed (${response.status}): ${reason}`);
    }

    // The primary answered: close the breaker (this is also how it recovers from half-open).
    if (!fallbackUsed) budget.recordSuccess();

    // Remember what answered, so callers can be honest about a degraded reply.
    if (meta) {
      meta.answered = data.model ?? activeModelName;
      meta.fallback = fallbackUsed;
      meta.reason = fallbackUsed ? fallbackReason : null;
    }

    // Count tokens from the API's usage report. If it is missing, estimate ≈ length / 4 tokens.
    const replyLength = data.choices?.[0]?.message?.content?.length ?? 0;
    budget.record(data.usage?.total_tokens ?? Math.ceil((JSON.stringify(payload).length + replyLength) / 4));

    const choice = data.choices?.[0];
    const calls = useTools ? choice?.message?.tool_calls ?? [] : [];
    if (calls.length) {
      // A real call came through: stop forcing, the model knows how to use the tools now.
      forcedToolName = null;
      // Keep the assistant turn with its tool calls, then answer each call so the model can continue.
      conversationMessages.push(choice.message);
      for (const call of calls) {
        let args = {};
        try { args = JSON.parse(call.function?.arguments || '{}'); } catch { /* keep empty args */ }
        onProgress(TOOL_LABELS[call.function?.name]?.(args) ?? `Running ${call.function?.name}…`);
        let result;
        try {
          result = await runTool(call.function?.name, args);
        } catch (err) {
          result = `Tool failed: ${err.message}`;
        }
        conversationMessages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
      continue;
    }

    // Drop an inline <think> block if the provider puts one in the content.
    const text = cleanModelOutput(choice?.message?.content?.split('<think>').join('').split('</think>').join(''));;
    if (!text) {
      if (choice?.finish_reason === 'length') {
        throw new Error('The AI ran out of room before answering. Try a shorter question.');
      }
      throw new Error('The AI returned an empty answer.');
    }

    // The model named a tool instead of calling it: never post that as an answer. Ask again with
    // that tool forced, so the search really runs (the loop stays bounded by MAX_TOOL_ROUNDS).
    if (tools && isToolMention(text)) {
      if (round < MAX_TOOL_ROUNDS) {
        forcedToolName = mentionedToolNames(text)?.[0] ?? TOOL_NAMES[0];
        conversationMessages.push({
          role: 'user',
          content: `You mentioned ${text.trim()} as text instead of calling it. Make a real tool call now, then answer.`,
        });
        continue;
      }
      // Out of tool rounds and it still only lists names: give the model one final chance without
      // tools so it answers naturally instead of posting a canned tool list.
      if (namedToolRetries === 0) {
        namedToolRetries = 1;
        conversationMessages.push({
          role: 'user',
          content: 'Stop naming tools and answer the question directly, without calling any tools.',
        });
        continue;
      }
      // Second time with tools disabled and it still just prints tool names: give up.
      throw new Error('The model kept listing tool names instead of answering. Try rephrasing.');
    }
    return text;
  }
}

// Asks the model to answer one short question with NO personality, no TONE_RULES, no tools,
// no budget check and no cooldown: internal tasks such as ticket introductions and triage
// verdicts need the raw model output, not the support persona. Returns the trimmed text.
async function classify(question, { maxTokens = 512, effort = 'low', model = activeModel() } = {}) {
  const system = [
    'You are a concise classifier that answers with ONLY the requested text,',
    'no greeting, no explanation, no markdown, no tool calls.',
  ].join(' ');
  return callModel(system, [{ role: 'user', content: question }], {
    maxTokens, effort, model, tools: null, skipBudget: true,
  }).then((text) => String(text || '').trim());
}

// Turns the model's reply into fact updates: { text, replaces } where replaces is the id of an
// outdated fact (or null). Invalid output gives an empty list.
function parseFacts(raw) {
  const match = raw.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const items = JSON.parse(match[0]);
    if (!Array.isArray(items)) return [];
    return items
      .map((item) => {
        if (typeof item === 'string') return { text: item, replaces: null };
        if (!item || typeof item !== 'object') return null;
        const text = typeof item.text === 'string' && item.text.trim() ? item.text : null;
        const replaces = Number.isInteger(item.replaces) ? item.replaces : null;
        return text || replaces !== null ? { text, replaces } : null;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

const INSTRUCTION_PROMPT = [
  'An administrator of a Discord server is talking to the bot.',
  'If the message asks the bot to keep a standing rule or behaviour for this server (for example "always answer in English" or "remember that our staff meeting is on Friday"), reply with ONLY that rule, written as one short English instruction for the bot.',
  'If it is a one-off question, a greeting or small talk, reply with ONLY the word NONE.',
].join('\n');

// Turns an admin message into a server rule, or null when it is not a standing instruction.
async function extractInstruction(text) {
  const raw = await callModel(INSTRUCTION_PROMPT, [{ role: 'user', content: text }], { maxTokens: 512, effort: 'low' });
  const rule = raw.replace(/^["'\s]+|["'\s]+$/g, '');
  return !rule || /^none\.?$/i.test(rule) ? null : rule;
}

// Runs after each reply in the background. Facts learned automatically go live immediately in both
// servers and DMs; failures are ignored. Server rules (guild.instructions) stay admin-only.
async function learnFromExchange(guildId, userId, speaker, question, answer) {
  try {
    const known = memory.getFacts(userId).map((fact) => `[id ${fact.id}] ${fact.text}`);
    const raw = await callModel(
      EXTRACT_PROMPT,
      [{
        role: 'user',
        content: `Known facts about ${speaker}:\n${known.length ? known.join('\n') : '(none)'}\n\n${speaker} said: ${question}\nYou replied: ${answer}`,
      }],
      { maxTokens: 1024, effort: 'low' },
    );
    for (const update of parseFacts(raw)) {
      memory.learnFact(guildId, userId, update.text, update.replaces);
    }
  } catch (err) {
    console.error('Memory update skipped:', err.message);
  }
}

// Answers one question, using the channel's saved chat history and what the bot knows about the user.
// onProgress(text) is called before each step so the caller can show what the bot is doing.
async function chat({ channelId, guildId, botName, userId, speaker, question, imageUrls = [], effort, onProgress = () => {} }) {
  budget.checkCooldown(userId);
  budget.assertMessagesAvailable(userId);
  let history = conversation(channelId);

  // Non-English messages are translated up front so the answer, the saved history and the memory
  // extractor all see English. The translation is best-effort: a failure leaves the original text.
  const translation = await require("./translate").translateToEnglish(question).catch(() => null);
  if (translation) {
    onProgress("Translating your message…");
    question = `English: ${translation}\n\n${question}`;
  }
  const userMessage = { role: 'user', content: multimodalContent(`${speaker}: ${question}`, imageUrls) };
  const historyMessage = {
    role: 'user',
    content: speaker + ': ' + question + (imageUrls.length ? '\n[Image attached]' : ''),
  };
  // Per-request record of which model answered and whether the fallback stood in.
  const meta = {};
  let answer;
  try {
    answer = await callModel(systemPrompt(botName, speaker, userId, guildId), [...history, userMessage], {
      effort,
      tools: TOOLS,
      onProgress,
      meta,
    });
  } catch (err) {
    const configuredVisionModel = config.ai.visionModel;
    const visionModel = configuredVisionModel && configuredVisionModel !== 'auto'
      ? configuredVisionModel
      : config.ai.fallbackModel;
    if (!imageUrls.length || !visionModel || visionModel === activeModel()) throw err;
    onProgress('The vision fallback is analyzing the image…');
    const visionMeta = {};
    answer = await callModel(systemPrompt(botName, speaker, userId, guildId), [...history, userMessage], {
      model: visionModel,
      effort,
      tools: TOOLS,
      onProgress: (status) => {
        if (status !== 'Thinking about your question…') onProgress(status);
      },
      meta: visionMeta,
    });
    // Keep the original request's model as the baseline and report the vision retry as degraded.
    // Its separate metadata must not overwrite the model/context from the failed primary attempt.
    meta.answered = visionMeta.answered ?? visionModel;
    meta.requested = meta.requested ?? activeModel();
    meta.fallback = true;
    meta.reason = classifyReason(err.message);
    meta.breakerOpen ||= visionMeta.breakerOpen;
  }

  // Keep image URLs out of store.json: Discord CDN links can expire and should not be persisted.
  history.push(historyMessage, { role: 'assistant', content: answer });
  history = await summarizeHistory(history, botName);
  while (history[0]?.role === 'assistant') history.shift(); // history must start with a user message
  store.save();

  budget.recordMessage(userId);
  void learnFromExchange(guildId, userId, speaker, question, answer);
  return answer;
}

// Generates images from a text prompt. Uses its own daily cap and the ScoutCode image endpoint.
// Returns { images: Buffer[], failed } where failed is the count blocked by content safety.
async function generateImages({ userId, prompt, ratio, count = 1 }) {
  if (!config.ai.imageApiKey) {
    throw new Error('Image generation is not configured. Set AI_IMAGE_API_KEY in the .env file.');
  }
  budget.checkCooldown(userId);

  const n = Math.max(1, Math.trunc(count));
  budget.assertImagesAvailable(userId, n);
  if (!budget.canGenerateImages(n, userId)) {
    throw new Error(`Only ${budget.imagesLeft(userId)} image(s) left today. Try fewer images.`);
  }

  const isImageApi = /\/images(?:\/generations)?$/.test(config.ai.imageEndpoint);
  const payload = isImageApi
    ? {
      model: config.ai.imageModel,
      prompt: prompt.slice(0, 1500),
      aspect_ratio: ratio === '16:9' || ratio === '4:3' || ratio === '21:9' ? '3:2' : ratio === '9:16' || ratio === '3:4' ? '2:3' : ratio,
      quality: 'auto',
      n,
    }
    : {
      model: config.ai.imageModel,
      prompt: prompt.slice(0, 1500), // the API rejects longer prompts
      aspect_ratio: ratio,
      response_format: 'base64', // urls expire after 24h; base64 is sent straight to Discord
      n,
      prompt_optimizer: true,
    };

  let response;
  try {
    const endpoint = config.ai.imageEndpoint.startsWith('/')
      ? `${config.ai.imageBaseUrl}${config.ai.imageEndpoint}`
      : config.ai.imageEndpoint;
    response = await fetchWithRetry(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.ai.imageApiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.ai.imageTimeoutMs),
    });
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new Error(`Image generation took too long (over ${Math.round(config.ai.imageTimeoutMs / 1000)}s). Try again.`);
    }
    const problem = connectionProblem(err);
    if (problem) throw new Error(problem.replace('the AI server', 'the image server'));
    throw err;
  }

  const data = await response.json().catch(() => ({}));
  const status = data.base_resp?.status_code;
  if (!response.ok || (status !== undefined && status !== 0)) {
    const reason = data.base_resp?.status_msg ?? data.error?.message ?? response.statusText;
    if (status === 1026) throw new Error(`Content safety blocked that prompt${reason ? `: ${reason}` : ''}. Try a different one.`);
    if (status === 1008) throw new Error('The account has insufficient balance for image generation.');
    if (response.status === 404) {
      throw new Error(`No image endpoint at ${config.ai.imageBaseUrl}${config.ai.imageEndpoint} (404). Check AI_IMAGE_BASE_URL and AI_IMAGE_ENDPOINT in the .env file.`);
    }
    throw new Error(`Image generation failed (${status ?? response.status}): ${reason}`);
  }

  budget.recordImages(n, userId);
  savePrompt(userId, prompt);

  const imageValues = isImageApi
    ? (Array.isArray(data.data) ? data.data.map((item) => item?.b64_json ?? item?.image_base64 ?? item?.url) : [])
    : (data.data?.image_base64 ?? []);
  const images = [];
  for (const value of imageValues) {
    if (typeof value !== 'string' || !value) continue;
    if (/^https?:\/\//i.test(value)) {
      const imageResponse = await fetchWithRetry(value, { signal: AbortSignal.timeout(config.ai.imageTimeoutMs) }).catch(() => null);
      if (imageResponse?.ok) images.push(Buffer.from(await imageResponse.arrayBuffer()));
      continue;
    }
    const base64 = value.startsWith('data:') ? value.split(',', 2)[1] : value;
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length) images.push(buffer);
  }
  const failed = Number(data.metadata?.failed_count ?? 0) || 0;
  if (!images.length) {
    throw new Error(
      failed
        ? `All generated images were blocked by content safety${data.metadata?.safety_reason ? `: ${data.metadata.safety_reason}` : ''}. Try a different prompt.`
        : 'No image was returned. Try again.',
    );
  }
  return { images, failed };
}

function promptHistory(userId) {
  const all = (store.data.settings.imagineHistory ??= {});
  return Array.isArray(all[String(userId)]) ? all[String(userId)] : [];
}

function savePrompt(userId, prompt) {
  const all = (store.data.settings.imagineHistory ??= {});
  const key = String(userId);
  const value = String(prompt).trim();
  const history = Array.isArray(all[key]) ? all[key] : [];
  all[key] = [value, ...history.filter((item) => item !== value)].slice(0, 5);
  store.save();
}

function clearPromptHistory(userId) {
  const all = (store.data.settings.imagineHistory ??= {});
  delete all[String(userId)];
  store.save();
}

function resetConversation(channelId) {
  const had = Boolean(store.data.conversations[channelId]);
  delete store.data.conversations[channelId];
  store.save();
  return had;
}

module.exports = { chat, generateImages, extractInstruction, activeModel, activeEffort, lastModel, getPersonality, parseFacts, isToolMention, mentionedToolNames, multimodalContent, promptHistory, clearPromptHistory, resetConversation, callModel, classify };