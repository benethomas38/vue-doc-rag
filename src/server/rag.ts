import { readFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import type { IndexedChunk } from "../ingest/embed.ts";
import { embedQuery } from "../lib/embedder.ts";
import { topK } from "../lib/vector.ts";
import { Bm25 } from "../lib/bm25.ts";
import { reciprocalRankFusion } from "../lib/fusion.ts";
import { buildPrompt, citedSources, SYSTEM_PROMPT, type Source } from "./prompt.ts";
import { REWRITE_SYSTEM, rewriteQuery } from "./rewrite.ts";

const TOP_K = 6;         // sections distinctes envoyées à Claude
const MAX_CHUNKS = 8;    // passages au plus (plusieurs passages d'une même section sont regroupés)
const CANDIDATES = 20;   // candidats retenus par chaque méthode avant fusion
// Haiku : rapide et peu cher, idéal pour développer. Passe à Sonnet si tu veux de meilleures réponses.
const MODEL = process.env.CLAUDE_MODEL ?? "claude-haiku-5-5";
// Modèle de la reformulation : un appel très court, Haiku suffit. QUERY_REWRITE=off pour la couper.
const REWRITE_MODEL = process.env.REWRITE_MODEL ?? "claude-haiku-5-5";
const REWRITE_ON = process.env.QUERY_REWRITE !== "off";

const client = new Anthropic(); // lit ANTHROPIC_API_KEY dans l'environnement
let index: IndexedChunk[] = [];
let byId = new Map<string, IndexedChunk>();
let bm25: Bm25 | null = null;

export async function loadIndex(): Promise<number> {
  index = JSON.parse(await readFile("data/index.json", "utf8"));
  byId = new Map(index.map((c) => [c.id, c]));
  bm25 = new Bm25(index.map((c) => `${c.heading}\n${c.text}`));
  return index.length;
}

/** Demande à Claude une requête de recherche en anglais (voir rewrite.ts). */
async function rewrite(question: string): Promise<string | null> {
  if (!REWRITE_ON) return null;
  return rewriteQuery(question, async (q, signal) => {
    const msg = await client.messages.create(
      { model: REWRITE_MODEL, max_tokens: 60, system: REWRITE_SYSTEM, messages: [{ role: "user", content: q }] },
      { signal },
    );
    return msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  });
}

/**
 * Recherche hybride : vecteurs (le sens) + BM25 (les mots exacts), fusionnés par RRF.
 * La question d'origine et sa reformulation en anglais sont cherchées toutes les deux :
 * l'une garde la nuance de la question, l'autre parle le vocabulaire de la doc.
 */
export async function retrieve(question: string, k = TOP_K): Promise<IndexedChunk[]> {
  if (!bm25) throw new Error("Index non chargé : appelle loadIndex() au démarrage");

  // La reformulation (appel réseau) et le vecteur de la question (calcul local) en parallèle
  const [rewritten, questionVector] = await Promise.all([rewrite(question), embedQuery(question)]);
  const vectorIds = (v: number[]) => topK(v, index, CANDIDATES).map((r) => r.item.id);
  const keywordIds = (q: string) => bm25!.search(q, CANDIDATES).map((r) => index[r.index].id);

  const rankings = rewritten
    ? [vectorIds(questionVector), vectorIds(await embedQuery(rewritten)), keywordIds(rewritten)]
    : [vectorIds(questionVector), keywordIds(question)];
  // Pas le texte de la question dans les logs : la page promet qu'elles ne sont pas enregistrées
  console.log(`[search] reformulation=${rewritten ? "oui" : "non"}`);

  // On garde les meilleurs passages jusqu'à avoir k sections différentes :
  // deux morceaux d'une même section comptent pour une seule source.
  const picked: IndexedChunk[] = [];
  const sections = new Set<string>();
  for (const id of reciprocalRankFusion(rankings)) {
    const chunk = byId.get(id)!;
    sections.add(`${chunk.source}#${chunk.heading}`);
    picked.push(chunk);
    if (picked.length >= MAX_CHUNKS || sections.size >= k) break;
  }
  return picked;
}

export interface Answer {
  answer: string;
  sources: Source[];
}

export async function ask(question: string): Promise<Answer> {
  // 1. Retrouver les passages les plus pertinents
  const passages = await retrieve(question);

  // 2. Les envoyer à Claude avec la question
  const { content, sources } = buildPrompt(question, passages);
  const msg = await client.messages.create({
    model: MODEL,
    max_tokens: 1500,
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content }],
  });

  const answer = msg.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");

  // 3. Ne renvoyer que les sources réellement citées
  return { answer, sources: citedSources(answer, sources) };
}

export type StreamEvent =
  | { type: "sources"; data: { sources: Source[] } }  // tous les passages envoyés à Claude
  | { type: "delta"; data: { text: string } }         // un morceau de réponse
  | { type: "done"; data: { sources: Source[]; incomplete?: string } }; // sources citées ; incomplete = raison si la réponse s'est arrêtée trop tôt

/** Même chose que ask(), mais la réponse arrive morceau par morceau. */
export async function* askStream(question: string, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  const passages = await retrieve(question);
  const { content, sources } = buildPrompt(question, passages);
  yield { type: "sources", data: { sources } };

  const stream = client.messages.stream(
    {
      model: MODEL,
      max_tokens: 1500,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content }],
    },
    { signal },
  );

  let answer = "";
  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      answer += event.delta.text;
      yield { type: "delta", data: { text: event.delta.text } };
    }
  }

  // Pourquoi Claude s'est arrêté : "end_turn" = réponse finie. Tout le reste (max_tokens,
  // refusal, flux fermé sans raison…) donne une réponse coupée : on le logue et on le signale.
  let stopReason: string | null = null;
  try {
    const final = await stream.finalMessage();
    stopReason = final.stop_reason;
    console.log(
      `[ask] stop=${stopReason} in=${final.usage.input_tokens} out=${final.usage.output_tokens} chars=${answer.length}`,
    );
  } catch (err) {
    console.error("[ask] message final indisponible", err);
  }
  const complete = stopReason === "end_turn" || stopReason === "stop_sequence";
  if (!complete) console.warn(`[ask] réponse incomplète (stop=${stopReason ?? "inconnu"})`);

  yield {
    type: "done",
    data: {
      sources: citedSources(answer, sources),
      ...(complete ? {} : { incomplete: stopReason ?? "inconnu" }),
    },
  };
}
