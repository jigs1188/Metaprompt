import type { RefineToneId } from '../types.ts';

/**
 * Offline, rule-based refinement. It fixes spelling, texting shorthand,
 * capitalization and punctuation, and applies tone-specific wording. It never
 * invents content: writing a brand-new message from an instruction such as
 * "tell her she is great" needs an AI provider.
 */

export interface LocalRefinement {
  text: string;
  /** True when the input looks like an instruction rather than a draft. */
  instructionDetected: boolean;
}

const MISSPELLINGS: Readonly<Record<string, string>> = {
  teh: 'the', recieve: 'receive', recieved: 'received', recieving: 'receiving', definately: 'definitely',
  definatly: 'definitely', seperate: 'separate', occured: 'occurred', occurence: 'occurrence',
  occurance: 'occurrence', untill: 'until', wich: 'which', becuase: 'because', beacuse: 'because',
  beleive: 'believe', belive: 'believe', wierd: 'weird', tommorow: 'tomorrow', tommorrow: 'tomorrow',
  tomorow: 'tomorrow', accomodate: 'accommodate', adress: 'address', begining: 'beginning',
  calender: 'calendar', enviroment: 'environment', enviorment: 'environment', goverment: 'government',
  independant: 'independent', neccessary: 'necessary', necesary: 'necessary', noticable: 'noticeable',
  reccomend: 'recommend', recomend: 'recommend', existance: 'existence', acheive: 'achieve',
  arguement: 'argument', commited: 'committed', concious: 'conscious', embarassed: 'embarrassed',
  foriegn: 'foreign', freind: 'friend', freinds: 'friends', happend: 'happened', immediatly: 'immediately',
  knowlege: 'knowledge', libary: 'library', occassion: 'occasion', posession: 'possession',
  publically: 'publicly', realy: 'really', refered: 'referred', relevent: 'relevant', succesful: 'successful',
  sucessful: 'successful', suprise: 'surprise', thier: 'their', truely: 'truly', writting: 'writing',
  alot: 'a lot', disucss: 'discuss', togeather: 'together', buisness: 'business', bussiness: 'business',
  comming: 'coming', completly: 'completely', finaly: 'finally', grammer: 'grammar', intrested: 'interested',
  interupt: 'interrupt', maintainance: 'maintenance', managment: 'management', oppurtunity: 'opportunity',
  oportunity: 'opportunity', persue: 'pursue', prefered: 'preferred', priviledge: 'privilege',
  responsability: 'responsibility', sincerly: 'sincerely', speach: 'speech', wellcome: 'welcome',
  accross: 'across', agressive: 'aggressive', apparantly: 'apparently', basicly: 'basically',
  beautifull: 'beautiful', collegue: 'colleague', collegues: 'colleagues', curiousity: 'curiosity',
  dilema: 'dilemma', excercise: 'exercise', experiance: 'experience', familar: 'familiar',
  febuary: 'February', gaurd: 'guard', heirarchy: 'hierarchy', liason: 'liaison', millenium: 'millennium',
  questionaire: 'questionnaire', rythm: 'rhythm', supercede: 'supersede', threshhold: 'threshold',
};

/** Apostrophes people commonly drop. All entries are unambiguous. */
const MISSING_APOSTROPHES: Readonly<Record<string, string>> = {
  dont: "don't", doesnt: "doesn't", didnt: "didn't", isnt: "isn't", wasnt: "wasn't", werent: "weren't",
  arent: "aren't", cant: "can't", couldnt: "couldn't", wouldnt: "wouldn't", shouldnt: "shouldn't",
  havent: "haven't", hasnt: "hasn't", hadnt: "hadn't", im: "I'm", ive: "I've", youre: "you're",
  theyre: "they're", thats: "that's", whats: "what's", theres: "there's", heres: "here's", hes: "he's",
  shes: "she's", weve: "we've", youve: "you've", theyve: "they've", itll: "it'll", youll: "you'll",
  wouldve: "would've", couldve: "could've", shouldve: "should've",
};

/** Texting shorthand expanded for every tone. */
const BASIC_SHORTHAND: Readonly<Record<string, string>> = {
  pls: 'please', plz: 'please', thx: 'thanks', thnx: 'thanks', tnx: 'thanks', tmrw: 'tomorrow',
  tmr: 'tomorrow', tmrrw: 'tomorrow', rly: 'really', luv: 'love', b4: 'before', msg: 'message',
  abt: 'about', ppl: 'people', wud: 'would', cud: 'could', shud: 'should', gud: 'good', wat: 'what',
  wen: 'when', thru: 'through', '2day': 'today', '2moro': 'tomorrow', '2morrow': 'tomorrow',
  gr8: 'great', l8r: 'later', srry: 'sorry', sry: 'sorry', nite: 'night',
};

/** Informal words expanded only for the professional tone. */
const FORMAL_SHORTHAND: Readonly<Record<string, string>> = {
  idk: "I don't know", imo: 'in my opinion', tbh: 'to be honest', btw: 'by the way', nvm: 'never mind',
  ofc: 'of course', omw: 'on my way', bc: 'because', cuz: 'because', coz: 'because', govt: 'government',
  tho: 'though', gonna: 'going to', wanna: 'want to', gotta: 'have to', kinda: 'kind of', sorta: 'sort of',
  lemme: 'let me', gimme: 'give me', asap: 'ASAP',
};

const EXPANDED_CONTRACTIONS: Readonly<Record<string, string>> = {
  "can't": 'cannot', "won't": 'will not', "don't": 'do not', "doesn't": 'does not', "didn't": 'did not',
  "isn't": 'is not', "aren't": 'are not', "wasn't": 'was not', "weren't": 'were not', "haven't": 'have not',
  "hasn't": 'has not', "hadn't": 'had not', "couldn't": 'could not', "wouldn't": 'would not',
  "shouldn't": 'should not', "i'm": 'I am', "i've": 'I have', "i'll": 'I will', "you're": 'you are',
  "we're": 'we are', "they're": 'they are', "it's": 'it is', "that's": 'that is', "we'll": 'we will',
  "you'll": 'you will', "there's": 'there is', "what's": 'what is',
};

/** Formal phrases contracted for the casual tone (only when followed by another word). */
const CASUAL_CONTRACTIONS: Readonly<Record<string, string>> = {
  'do not': "don't", 'does not': "doesn't", 'did not': "didn't", 'cannot': "can't", 'can not': "can't",
  'will not': "won't", 'i am': "I'm", 'it is': "it's", 'that is': "that's", 'you are': "you're",
  'we are': "we're", 'they are': "they're", 'is not': "isn't", 'are not': "aren't", 'i will': "I'll",
  'we will': "we'll", 'you will': "you'll",
};

const QUESTION_START =
  /^(who|what|when|where|why|how|which|can|could|would|will|do|does|did|is|are|was|were|should|shall|may|might|have|has)\b/i;

const INSTRUCTION_TO_PRONOUN =
  /^\s*(?:please\s+)?(?:tell|ask|say|write|compose|draft|compliment|thank|remind|invite|apologi[sz]e(?:\s+to)?|congratulate|wish|let)\s+(?:him|her|them|my|the|our|everyone|team|boss)\b/i;

/** "Tell Sarah ..." — case-sensitive so only a capitalized name counts. */
const INSTRUCTION_TO_NAME =
  /^\s*(?:[Pp]lease\s+)?(?:[Tt]ell|[Aa]sk|[Ss]ay|[Ww]rite|[Cc]ompliment|[Tt]hank|[Rr]emind|[Ii]nvite|[Cc]ongratulate|[Ww]ish)\s+[A-Z][a-z]+\b/;

const PROTECTED =
  /```[\s\S]*?```|`[^`\n]*`|\bhttps?:\/\/\S+|\bwww\.\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<!\w)[@#][\w.-]+/g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function preserveCase(source: string, replacement: string): string {
  if (source.length > 1 && source === source.toUpperCase() && /[A-Z]/.test(source)) {
    return replacement.toUpperCase();
  }
  const first = source.charAt(0);
  if (first !== first.toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/** Whole-word, case-insensitive dictionary replacement that keeps the original casing. */
function replaceWords(text: string, map: Readonly<Record<string, string>>): string {
  const keys = Object.keys(map)
    .sort((a, b) => b.length - a.length)
    .map((key) => escapeRegExp(key).replace(/'/g, "['’]").replace(/ /g, '\\s+'));
  if (keys.length === 0) return text;
  const pattern = new RegExp(`(?<![\\w'’])(?:${keys.join('|')})(?![\\w'’])`, 'gi');
  return text.replace(pattern, (match) => {
    const key = match.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ');
    const replacement = map[key];
    return replacement === undefined ? match : preserveCase(match, replacement);
  });
}

const UR_AS_YOURE =
  /^(?:a|an|the|so|very|really|rly|too|not|welcome|right|wrong|amazing|beautiful|pretty|awesome|great|good|cute|funny|smart|kind|sweet|gonna|always|never|such|just|still|already|[a-z]+ing)$/i;

function expandBasicShorthand(text: string): string {
  let out = text;
  // "ur" is ambiguous: "you're" before adjectives / -ing verbs, otherwise "your".
  out = out.replace(/(?<![\w'’])ur(?![\w'’])(\s*)(\S*)/gi, (match, space: string, word: string) => {
    const expanded = UR_AS_YOURE.test(word.replace(/[^\w]/g, '')) ? "you're" : 'your';
    return `${preserveCase(match.slice(0, 2), expanded)}${space}${word}`;
  });
  // "r" only after a pronoun or question word, so the R language is left alone.
  out = out.replace(/\b(u|you|we|they|how|what|where|who|there|these|those)\s+r\b/gi, (_m, w: string) => `${w} are`);
  // Lowercase standalone "u" (not "U.S." or "U-turn").
  out = out.replace(/(?<![\w'’.-])u(?![\w'’.-])/g, 'you');
  out = out.replace(/(^|[.!?]\s+|\n\s*)U(?![\w'’.-])/g, (_m, lead: string) => `${lead}You`);
  out = out.replace(/(?<!\S)w\/o(?!\S)/gi, 'without').replace(/(?<!\S)w\/(?!\S)/gi, 'with');
  return replaceWords(out, BASIC_SHORTHAND);
}

function capitalizeI(text: string): string {
  return text.replace(/(?<![\w'’.])i(?=(?:['’](?:m|ve|ll|d))?(?![\w'’]|\.\w))/g, 'I');
}

function capitalizeSentences(text: string): string {
  return text.replace(
    /(^|[.!?]["')\]]*\s+|\n\s*)([a-z])/g,
    (match, lead: string, letter: string, offset: number, whole: string) => {
      const before = whole.slice(Math.max(0, offset - 10), offset + lead.length);
      // Abbreviations and initialisms ("e.g.", "U.S.", "a.m.") do not end a sentence.
      if (/(?:\b(?:e\.g|i\.e|vs|etc|approx|mr|mrs|ms|dr|st)|\b(?:[A-Za-z]\.)+[A-Za-z])\.\s+$/i.test(before)) {
        return match;
      }
      return `${lead}${letter.toUpperCase()}`;
    },
  );
}

function fixSpacing(text: string): string {
  return text
    .replace(/[ \t]+([,.!?;:])(?=\s|$)/g, '$1')
    .replace(/([,;])(?=[A-Za-z])/g, '$1 ')
    .replace(/([.!?])(?=[A-Z][a-z])/g, '$1 ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n');
}

function ensureTerminalPunctuation(text: string): string {
  const lines = text.split('\n');
  let index = lines.length - 1;
  while (index >= 0 && lines[index]!.trim() === '') index -= 1;
  if (index < 0) return text;
  const line = lines[index]!;
  const trimmed = line.trimStart();
  if (/^[-*•\d]+[.)]?\s/.test(trimmed)) return text; // list item
  if (!/[\p{L}\p{N}]$/u.test(line)) return text;
  const sentences = line.split(/(?<=[.!?])\s+/);
  const lastSentence = sentences[sentences.length - 1] ?? line;
  lines[index] = `${line}${QUESTION_START.test(lastSentence.trim()) ? '?' : '.'}`;
  return lines.join('\n');
}

function professionalize(text: string): string {
  let out = replaceWords(text, FORMAL_SHORTHAND);
  out = replaceWords(out, EXPANDED_CONTRACTIONS);
  out = out.replace(/^(\s*)(?:hey|hiya|yo|sup)\b[,!]*/gim, (_m, lead: string) => `${lead}Hello,`);
  out = out.replace(/(?<![\w'’])(?:lol|lmao|rofl|haha+|hehe+)(?![\w'’])[.!]*/gi, '');
  out = out.replace(/!{2,}/g, '!').replace(/\?{2,}/g, '?').replace(/\.{4,}/g, '...');
  out = out.replace(/\s+([,.!?])/g, '$1').replace(/,\s*,/g, ',');
  return out;
}

function casualize(text: string): string {
  const contracted = Object.entries(CASUAL_CONTRACTIONS).reduce((acc, [phrase, short]) => {
    const pattern = new RegExp(`(?<![\\w'’])${phrase.replace(/ /g, '\\s+')}(?=\\s+[A-Za-z])`, 'gi');
    return acc.replace(pattern, (match) => preserveCase(match, short));
  }, text);
  return contracted.replace(/^(\s*)hello\b/gim, (_m, lead: string) => `${lead}Hey`);
}

function protect(text: string): { masked: string; restore: (value: string) => string } {
  const saved: string[] = [];
  const masked = text.replace(PROTECTED, (match) => {
    saved.push(match);
    return `${saved.length - 1}`;
  });
  return {
    masked,
    restore: (value) => value.replace(/(\d+)/g, (_m, i: string) => saved[Number(i)] ?? ''),
  };
}

export function refineLocally(text: string, tone: RefineToneId): LocalRefinement {
  const original = text.trim();
  const { masked, restore } = protect(original.replace(/\r\n?/g, '\n'));

  let out = masked;
  out = replaceWords(out, MISSPELLINGS);
  out = replaceWords(out, MISSING_APOSTROPHES);
  out = expandBasicShorthand(out);
  if (tone === 'professional') out = professionalize(out);
  if (tone === 'casual') out = casualize(out);
  out = capitalizeI(out);
  out = fixSpacing(out).trim();
  out = capitalizeSentences(out);
  if (tone !== 'casual') out = ensureTerminalPunctuation(out);

  return {
    text: restore(out).trim(),
    instructionDetected: INSTRUCTION_TO_PRONOUN.test(original) || INSTRUCTION_TO_NAME.test(original),
  };
}
