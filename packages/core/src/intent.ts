import type { ConcreteTechniqueId, IntentId } from './types.ts';

/**
 * Intent rules in priority order. Every rule is scored by the number of
 * distinct keyword hits; the highest score wins and ties go to the rule that
 * appears first. Scoring avoids single-keyword traps such as
 * "compare React vs Vue" being classified as coding because of "React".
 */
const INTENT_RULES: ReadonlyArray<{ intent: IntentId; pattern: RegExp }> = [
  {
    intent: 'debugging',
    pattern:
      /\b(debug(?:ging)?|bugs?|errors?|exceptions?|stack ?traces?|traceback|not working|doesn'?t work|broken|crash(?:es|ed|ing)?|fail(?:s|ed|ing|ure)?|segfault|null pointer|undefined is not|fix (?:this|my|the|it))\b/gi,
  },
  {
    intent: 'reasoning',
    pattern:
      /\b(maths?|solve|calculate|compute|equations?|proofs?|prove|probability|logic puzzle|riddle|derive|arithmetic|percentage)\b/gi,
  },
  {
    intent: 'coding',
    pattern:
      /\b(code|coding|implement(?:ation)?|functions?|class(?:es)?|methods?|scripts?|programs?|programming|algorithms?|apis?|endpoints?|repo(?:sitory)?|refactor|unit tests?|regex|sql|quer(?:y|ies)|components?|frontend|backend|librar(?:y|ies)|compile|typescript|javascript|python|java|rust|golang|kotlin|swift|php|ruby|html|css|react|node(?:\.?js)?|django|flask)\b/gi,
  },
  {
    intent: 'data',
    pattern:
      /\b(generate (?:sample |fake |test |mock )?(?:data|examples?|records|rows)|in (?:this|the following|the same) (?:format|style|tone|voice)|like (?:this|these) examples?|json|csv|yaml|xml|tables?|templates?|classify|categori[sz]e|extract|parse|format (?:this|it|as))\b/gi,
  },
  {
    intent: 'research',
    pattern:
      /\b(research|investigate|find out|look (?:up|into)|sources|citations?|literature|gather (?:information|data)|deep dive|multi-?step|due diligence)\b/gi,
  },
  {
    intent: 'strategy',
    pattern:
      /\b(business|strateg(?:y|ies|ic)|plan(?:ning)?|market(?:ing)?|pricing|price|monetiz\w*|sell(?:ing)?|revenue|income|money|costs?|growth|launch|roadmap|go[- ]to[- ]market|distribut\w*|licens(?:e|ing)|startup|competitors?)\b/gi,
  },
  {
    intent: 'analysis',
    pattern:
      /\b(analy[sz](?:e|is|ing)|compare|comparison|versus|vs\.?|evaluate|assess(?:ment)?|review|critique|pros and cons|trade-?offs?|benchmark)\b/gi,
  },
  {
    intent: 'explanation',
    pattern:
      /\b(explain|what (?:is|are|does)|how (?:does|do|is|are|can)|why|describe|tell me about|understand|clarify|difference between|meaning of|teach me|eli5)\b/gi,
  },
  {
    intent: 'transform',
    pattern:
      /\b(summari[sz]e|summary|translate|translation|rephrase|paraphrase|rewrite|convert|shorten|simplify|tl;?dr|bullet points?)\b/gi,
  },
  {
    intent: 'writing',
    pattern:
      /\b(write|compose|draft|essay|article|blog|e-?mail|letter|content|copy(?:writing)?|post|story|poem|caption|newsletter|speech|cover letter|bio)\b/gi,
  },
];

/** Technique Auto applies for each intent. */
export const AUTO_TECHNIQUE_BY_INTENT: Readonly<Record<IntentId, ConcreteTechniqueId>> = {
  debugging: 'cot',
  reasoning: 'cot',
  coding: 'persona',
  data: 'few_shot',
  research: 'react',
  strategy: 'persona',
  analysis: 'cot',
  explanation: 'persona',
  transform: 'zero_shot',
  writing: 'persona',
  general: 'zero_shot',
};

export function detectIntent(text: string): IntentId {
  let best: IntentId = 'general';
  let bestScore = 0;
  for (const rule of INTENT_RULES) {
    const hits = new Set((text.match(rule.pattern) ?? []).map((m) => m.toLowerCase()));
    if (hits.size > bestScore) {
      best = rule.intent;
      bestScore = hits.size;
    }
  }
  return best;
}

export function autoTechniqueFor(intent: IntentId): ConcreteTechniqueId {
  return AUTO_TECHNIQUE_BY_INTENT[intent];
}

const LANGUAGES: ReadonlyArray<{ pattern: RegExp; name: string }> = [
  { pattern: /\b(typescript|tsx?)\b/i, name: 'TypeScript' },
  { pattern: /\b(javascript|js|node(?:\.?js)?|react|vue|angular|svelte)\b/i, name: 'JavaScript' },
  { pattern: /\b(python|py|django|flask|fastapi|pandas)\b/i, name: 'Python' },
  { pattern: /\bjava(?!script)\b|\bspring boot\b/i, name: 'Java' },
  { pattern: /(?:^|[^\w])(c\+\+|cpp)(?=$|[^\w])/i, name: 'C++' },
  { pattern: /(?:^|[^\w])(c#|csharp|\.net|dotnet)(?=$|[^\w])/i, name: 'C#' },
  { pattern: /\b(ruby|rails)\b/i, name: 'Ruby' },
  { pattern: /\bphp|laravel\b/i, name: 'PHP' },
  { pattern: /\b(swift|swiftui|ios)\b/i, name: 'Swift' },
  { pattern: /\b(kotlin|android)\b/i, name: 'Kotlin' },
  { pattern: /\b(golang|go lang)\b/i, name: 'Go' },
  { pattern: /\brust\b/i, name: 'Rust' },
  { pattern: /\b(sql|postgres(?:ql)?|mysql|sqlite)\b/i, name: 'SQL' },
];

export function detectLanguage(text: string): string | null {
  for (const { pattern, name } of LANGUAGES) {
    if (pattern.test(text)) return name;
  }
  return null;
}
