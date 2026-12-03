import { describe, it, expect } from "vitest";
import { cleanRewrite, rewriteQuery } from "./rewrite.ts";

describe("cleanRewrite", () => {
  it("garde la première ligne, sans guillemets", () => {
    expect(cleanRewrite('\n"pass data parent child props"\nexplication')).toBe("pass data parent child props");
  });
});

describe("rewriteQuery", () => {
  it("utilise la réponse du modèle", async () => {
    const q = await rewriteQuery("Comment afficher une liste ?", async () => "render list v-for");
    expect(q).toBe("render list v-for");
  });

  it("n'appelle pas le modèle pour les questions d'exemple", async () => {
    let calls = 0;
    const q = await rewriteQuery("  Comment fonctionne provide / inject ?", async () => {
      calls++;
      return "x";
    });
    expect(calls).toBe(0);
    expect(q).toContain("provide inject");
  });

  it("renvoie null si l'appel échoue : on cherche avec la question d'origine", async () => {
    const q = await rewriteQuery("Question ?", async () => {
      throw new Error("timeout");
    });
    expect(q).toBe(null);
  });

  it("renvoie null si la réponse est vide", async () => {
    expect(await rewriteQuery("Question ?", async () => "  \n ")).toBe(null);
  });
});
