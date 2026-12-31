// The monthly note: the model chooses the words, the code puts in the numbers.
import { askJson } from "./nebius.js";
import { listOf, object, text } from "./schema.js";

const schema = object({ sentences: listOf(text) });
const LANGUAGE = { id: "everyday Indonesian, the way a friend who knows bookkeeping would say it", en: "plain English" };
const NUMBER_WORDS = /\b(ribu|juta|miliar|milyar|persen|thousand|million|billion|percent|hundred|ratus)\b/i;

const system = (lang) => `You write a short note under a small seller's cash book, in ${LANGUAGE[lang]}.
You get a list of facts about the month, each with a name and a value.
- Write 2 to 4 short sentences about what matters most to the seller: what came in, what went out, what is left, and what stands out.
- Whenever you mention a fact, write its name in curly braces instead of its value, like {income} or {top_expense_category}. The app puts in the value.
- Never write a digit, a number word or an amount yourself. Never mention a fact that isn't in the list.
- Don't give advice, don't praise, don't guess at reasons.`;

/** Problems with a draft: any number the model wrote itself, or a fact that doesn't exist. */
export function faults(sentences, facts) {
  const list = [];
  const joined = sentences.join(" ");
  const bare = joined.replace(/\{[a-z_]+\}/g, "");
  if (!sentences.length || sentences.length > 5) list.push("write 2 to 4 sentences");
  if (/\d/.test(bare)) list.push("there is a digit outside curly braces");
  if (/[{}]/.test(bare)) list.push("a curly brace is not closed or holds something other than a fact name");
  if (NUMBER_WORDS.test(bare)) list.push("there is a number word outside curly braces");
  const used = [...joined.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]);
  const unknown = [...new Set(used)].filter((k) => !(k in facts));
  if (unknown.length) list.push(`these facts don't exist: ${unknown.join(", ")}`);
  if (new Set(used).size < 2) list.push("use at least two facts");
  return list;
}

export async function writeNote({ facts, lang }) {
  const listing = Object.entries(facts).map(([k, f]) => `{${k}} (${f.kind}): ${f.value}`).join("\n");
  const content = [{ type: "text", text: `Facts:\n${listing}` }];
  const usage = { calls: 0, prompt_tokens: 0, completion_tokens: 0, ms: 0 };
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await askJson({ name: "note", system: system(lang), content, schema });
    for (const k of Object.keys(usage)) usage[k] += reply.usage[k];
    const wrong = faults(reply.data.sentences, facts);
    if (!wrong.length) return { sentences: reply.data.sentences, usage, model: reply.model };
    content.push({ type: "text", text: `Your draft was: ${JSON.stringify(reply.data.sentences)}\nIt can't be used: ${wrong.join("; ")}. Write it again.` });
  }
  return { sentences: null, usage };
}
