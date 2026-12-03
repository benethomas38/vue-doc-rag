import type { Chunk } from "../ingest/chunk.ts";

export interface Source {
  n: number;        // numéro cité dans la réponse : [1], [2]…
  title: string;    // fil d'Ariane du passage
  url: string;      // page de la doc officielle
}

export const SYSTEM_PROMPT = `Tu es un assistant expert de Vue.js.
Tu réponds uniquement à partir des extraits de la documentation officielle fournis.
- Réponds dans la langue de la question.
- Cite tes sources avec leur numéro entre crochets, par exemple [1] ou [2][3].
- Ne termine pas par une liste de sources : l'interface affiche déjà les liens.
- Sois concis : va à l'essentiel en quelques paragraphes courts, avec au plus un ou deux exemples de code courts, en Composition API avec <script setup> par défaut.
- Commence directement par la réponse. Si les extraits ne couvrent qu'une partie de la question, réponds avec ce qu'ils contiennent et signale la limite en une phrase à la fin, pas en introduction.
- Si les extraits ne permettent pas de répondre du tout, dis-le clairement au lieu d'inventer.`;

/** URL de la page officielle à partir du chemin du fichier Markdown. */
export function sourceUrl(source: string): string {
  const path = source.replace(/\.md$/, "").replace(/(^|\/)index$/, "");
  return `https://vuejs.org/${path}`;
}

/** Ne garde que les sources réellement citées dans la réponse ([1], [2][3]…). */
export function citedSources(answer: string, sources: Source[]): Source[] {
  const cited = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  return sources.filter((s) => cited.has(s.n));
}

/**
 * Construit le message envoyé à Claude et la liste des sources numérotées.
 * Les passages d'une même section (même page, même titre) sont regroupés en un seul extrait,
 * pour éviter des sources en double ([1] et [3] qui pointent au même endroit).
 */
export function buildPrompt(question: string, chunks: Chunk[]): { content: string; sources: Source[] } {
  const groups: { source: string; heading: string; texts: string[] }[] = [];
  for (const c of chunks) {
    const g = groups.find((x) => x.source === c.source && x.heading === c.heading);
    if (g) g.texts.push(c.text);
    else groups.push({ source: c.source, heading: c.heading, texts: [c.text] });
  }

  const sources: Source[] = groups.map((g, i) => ({
    n: i + 1,
    title: g.heading,
    url: sourceUrl(g.source),
  }));

  const excerpts = groups
    .map((g, i) => `<extrait n="${i + 1}" titre="${g.heading.replace(/"/g, "&quot;")}">\n${g.texts.join("\n\n")}\n</extrait>`)
    .join("\n\n");

  const content = `Extraits de la documentation Vue.js :\n\n${excerpts}\n\nQuestion : ${question}`;
  return { content, sources };
}
