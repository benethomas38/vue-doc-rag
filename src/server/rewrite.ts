/**
 * Reformulation de la question avant la recherche.
 *
 * La doc Vue est en anglais. Une question en français ("passer des données d'un parent
 * à un enfant") ne partage presque aucun mot avec la bonne section ("Props"), et la
 * recherche par mots-clés tombe sur des faux amis ($parent). On demande donc à Claude
 * une courte requête de recherche en anglais, avec les noms d'API Vue utiles
 * ("pass data parent to child props defineProps").
 *
 * L'appel est court (quelques dizaines de tokens) et limité dans le temps : en cas
 * d'erreur ou de lenteur, on cherche simplement avec la question d'origine.
 * Rien n'est gardé en mémoire : seules les questions d'exemple de la page ont une
 * reformulation écrite à l'avance, pour répondre sans délai supplémentaire.
 */

export const REWRITE_SYSTEM = `You turn a user's Vue.js question (in any language) into a short English search query for the official Vue.js documentation.
- Use the vocabulary of the Vue docs: feature names, API names, directives (props, defineProps, emit, v-model, computed, watch, lifecycle hooks, provide, inject…).
- Add the most likely section names or synonyms, but stay on the question's topic.
- Reply with the query only: one line, at most 15 words, no quotes, no explanation.`;

/** Questions d'exemple de la page (RagChat.vue) : pas d'appel à Claude pour elles. */
const PRESETS: Record<string, string> = {
  "quelle différence entre computed et watch ?":
    "computed properties vs watchers watch difference caching side effects",
  "comment passer des données d'un parent à un enfant ?":
    "pass data from parent to child component props defineProps",
  "à quoi sert v-model sur un composant ?":
    "component v-model defineModel two-way binding modelValue",
  "comment fonctionne provide / inject ?":
    "provide inject dependency injection ancestor descendant",
};

/** Appel minimal au modèle : renvoie le texte de la réponse. */
export type RewriteCall = (question: string, signal: AbortSignal) => Promise<string>;

function normalize(question: string): string {
  return question.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Nettoie la réponse du modèle : une ligne, sans guillemets, longueur raisonnable. */
export function cleanRewrite(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.replace(/^["'`«]+|["'`»]+$/g, "").slice(0, 200).trim();
}

/** Renvoie la requête reformulée, ou null si la reformulation a échoué. */
export async function rewriteQuery(
  question: string,
  call: RewriteCall,
  timeoutMs = 2500,
): Promise<string | null> {
  const preset = PRESETS[normalize(question)];
  if (preset) return preset;

  try {
    return cleanRewrite(await call(question, AbortSignal.timeout(timeoutMs))) || null;
  } catch (err) {
    console.warn("[rewrite] échec, recherche avec la question d'origine :", (err as Error).message);
    return null;
  }
}
