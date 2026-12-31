// The only file that talks to Nebius Token Factory.
import { problems } from "./schema.js";

const env = (name, fallback) => process.env[name]?.trim() || fallback;

export const config = () => ({
  key: env("NEBIUS_API_KEY", ""),
  base: env("NEBIUS_BASE_URL", "https://api.tokenfactory.nebius.com/v1/").replace(/\/*$/, "/"),
  model: env("NEBIUS_MODEL", "nvidia/Nemotron-3.5-Super-VL"),
  timeout: Number(env("NEBIUS_TIMEOUT_MS", "120000")),
  // When Nemotron thinks before it answers, those tokens count towards the limit.
  maxTokens: Number(env("NEBIUS_MAX_TOKENS", "16384")),
  // The jobs that are worth thinking about: reading, closer_look, note, query.
  thinks: env("NEBIUS_THINK", "closer_look").split(",").map((s) => s.trim()),
});

export class ModelError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = "ModelError";
    this.code = code;
    this.status = status;
  }
}

const RETRY = new Set([408, 429, 500, 502, 503, 504]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Asks for JSON that fits a schema.
 * Tries strict structured output first and plain JSON mode if the endpoint refuses the schema.
 * Copying needs no reasoning, so it's switched off unless the job is on the list in config().thinks.
 * An answer that still doesn't fit goes back once with the list of problems.
 */
export async function askJson({ name, system, content, schema, job = name }) {
  const cfg = config();
  if (!cfg.key) throw new ModelError("no_key", "NEBIUS_API_KEY is not set", 503);

  const messages = [
    { role: "system", content: `${system}\n\nAnswer with one JSON object that fits this schema:\n${JSON.stringify(schema)}` },
    { role: "user", content },
  ];
  const usage = { calls: 0, prompt_tokens: 0, completion_tokens: 0, ms: 0 };
  const thinks = cfg.thinks.includes(job);
  const options = {
    response_format: { type: "json_schema", json_schema: { name, schema, strict: true } },
    chat_template_kwargs: { enable_thinking: thinks },
    ...(thinks ? {} : { temperature: 0 }), // the same photo should give the same copy
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    let reply;
    while (reply === undefined) {
      try {
        reply = await call(cfg, { messages, ...options }, usage);
      } catch (error) {
        if (!(error instanceof ModelError && error.code === "bad_request") || !simpler(options, error.message)) throw error;
      }
    }
    const parsed = readJson(reply);
    const wrong = parsed === undefined ? ["the answer is not valid JSON"] : problems(schema, parsed);
    if (!wrong.length) return { data: parsed, usage, model: cfg.model };
    messages.push(
      { role: "assistant", content: reply },
      { role: "user", content: `That doesn't fit the schema: ${wrong.slice(0, 8).join("; ")}. Send the corrected JSON object only.` },
    );
  }
  throw new ModelError("bad_answer", "The model's answer didn't fit the expected format");
}

/** Drops the option that the endpoint refused. Returns false when there is nothing left to drop. */
function simpler(options, reason) {
  if (options.chat_template_kwargs && /chat_template|thinking/i.test(reason)) {
    delete options.chat_template_kwargs;
    return true;
  }
  if (options.response_format.type === "json_object") return false;
  options.response_format = { type: "json_object" };
  return true;
}

async function call(cfg, body, usage) {
  const started = performance.now();
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(`${cfg.base}chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify({ model: cfg.model, max_tokens: cfg.maxTokens, ...body }),
        signal: AbortSignal.timeout(cfg.timeout),
      });
    } catch (error) {
      if (error.name === "TimeoutError") throw new ModelError("slow", "The model took too long", 504);
      if (attempt < 2) {
        await wait(400 * 2 ** attempt);
        continue;
      }
      throw new ModelError("offline", "Nebius Token Factory can't be reached");
    }
    if (response.ok) {
      const json = await response.json();
      usage.calls += 1;
      usage.prompt_tokens += json.usage?.prompt_tokens ?? 0;
      usage.completion_tokens += json.usage?.completion_tokens ?? 0;
      usage.ms += Math.round(performance.now() - started);
      const choice = json.choices?.[0];
      if (choice?.message?.refusal) throw new ModelError("refused", choice.message.refusal, 422);
      if (choice?.finish_reason === "length") throw new ModelError("too_long", "There was too much to read at once", 422);
      return choice?.message?.content ?? "";
    }
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    if (RETRY.has(response.status) && attempt < 2) {
      const after = Number(response.headers.get("retry-after"));
      await wait(after > 0 && after <= 10 ? after * 1000 : 600 * 2 ** attempt);
      continue;
    }
    if (response.status === 401 || response.status === 403) throw new ModelError("key_refused", "Nebius refused the API key", 503);
    if (response.status === 429) throw new ModelError("busy", "Nebius Token Factory is busy", 429);
    if (response.status === 400 || response.status === 422) throw new ModelError("bad_request", detail);
    throw new ModelError("upstream", `Nebius answered ${response.status}: ${detail}`);
  }
}

/** Finds the JSON object in a reply, past thinking blocks and code fences. */
export function readJson(reply) {
  const s = String(reply).replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const end = s.lastIndexOf("}");
  for (let start = s.indexOf("{"); start >= 0 && start < end; start = s.indexOf("{", start + 1)) {
    try {
      return JSON.parse(s.slice(start, end + 1));
    } catch {
      // Not from here. Try the next brace.
    }
  }
  return undefined;
}
