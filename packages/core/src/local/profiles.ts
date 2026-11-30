import type { IntentId } from '../types.ts';

export interface FewShotExample {
  input: string;
  output: string;
}

/** Everything the local templates need to write a domain-appropriate prompt. */
export interface IntentProfile {
  /** Expert role, without an article. Receives the detected programming language, if any. */
  expert: (language: string | null) => string;
  requirements: (language: string | null) => string[];
  outputFormat: string[];
  reasoningSteps: string[];
  reactActions: string[];
  examples: [FewShotExample, FewShotExample];
}

export const INTENT_PROFILES: Readonly<Record<IntentId, IntentProfile>> = {
  debugging: {
    expert: (lang) =>
      lang ? `senior ${lang} engineer and debugging specialist` : 'senior software engineer and debugging specialist',
    requirements: () => [
      'Identify the most likely root cause before proposing changes',
      'Explain why the problem happens, not only how to fix it',
      'Provide a minimal, targeted fix',
      'Explain how to prevent similar issues',
    ],
    outputFormat: [
      'Problem analysis',
      'Root cause',
      'Fix (with corrected code if applicable)',
      'How to verify the fix',
      'Prevention tips',
    ],
    reasoningSteps: [
      'Restate the observed behaviour and the expected behaviour',
      'List the plausible causes, from most to least likely',
      'Check each cause against the evidence and rule causes out',
      'Propose the minimal fix for the confirmed cause',
      'Explain how to verify the fix and prevent regressions',
    ],
    reactActions: [
      'reproduce the problem',
      'inspect the relevant code, logs or stack trace',
      'form and test a hypothesis',
      'apply and verify a fix',
    ],
    examples: [
      {
        input: 'My Python script raises KeyError: "name" when reading a JSON file.',
        output:
          'Root cause: at least one record has no "name" key, so data["name"] fails.\nFix: use record.get("name", "") or validate each record before reading it.\nVerify: run the script on the full file and confirm every record loads.\nPrevention: validate input data where it enters the program.',
      },
      {
        input: 'My React list re-renders every item when one item changes.',
        output:
          'Root cause: the list uses array indexes as keys, so React cannot match items between renders.\nFix: use a stable id as the key (key={item.id}) and memoize the row component.\nVerify: profile with React DevTools; only the changed row should re-render.\nPrevention: never use indexes as keys for lists that can change order.',
      },
    ],
  },

  reasoning: {
    expert: () => 'mathematician and rigorous problem solver',
    requirements: () => [
      'Show every step of the reasoning',
      'State any assumptions explicitly',
      'Double-check every calculation',
      'Give the final answer clearly and separately',
    ],
    outputFormat: ['Given information', 'Step-by-step solution', 'Verification', 'Final answer'],
    reasoningSteps: [
      'Restate the problem and identify exactly what is being asked',
      'List the known values and constraints',
      'Choose a method and explain why it applies',
      'Work through the solution one step at a time',
      'Verify the result with an independent check',
    ],
    reactActions: ['restate the problem', 'compute an intermediate value', 'check the result against the constraints'],
    examples: [
      {
        input: 'A train travels 120 km in 1.5 hours. What is its average speed?',
        output:
          'Given: distance = 120 km, time = 1.5 h.\nStep 1: average speed = distance ÷ time.\nStep 2: 120 ÷ 1.5 = 80.\nVerification: 80 km/h × 1.5 h = 120 km.\nFinal answer: 80 km/h.',
      },
      {
        input: 'What is 15% of 240?',
        output:
          'Step 1: 15% = 0.15.\nStep 2: 0.15 × 240 = 36.\nVerification: 10% is 24 and 5% is 12; 24 + 12 = 36.\nFinal answer: 36.',
      },
    ],
  },

  coding: {
    expert: (lang) => (lang ? `senior software engineer specializing in ${lang}` : 'senior software engineer'),
    requirements: (lang) => [
      'Write clean, efficient and maintainable code',
      lang ? `Follow established ${lang} conventions and best practices` : 'Follow established conventions and best practices',
      'Handle errors and edge cases explicitly',
      'Add concise comments only where the intent is not obvious',
    ],
    outputFormat: [
      'Brief explanation of the approach',
      'Complete, runnable implementation',
      'Usage example',
      'Edge cases and limitations',
    ],
    reasoningSteps: [
      'Restate the requirements, inputs and expected outputs',
      'Identify constraints and edge cases',
      'Compare possible approaches and choose one, explaining why',
      'Implement the solution',
      'Walk through the edge cases to check the implementation',
    ],
    reactActions: [
      'clarify a requirement',
      'look up an API or library behaviour',
      'write or change code',
      'run a test and inspect the result',
    ],
    examples: [
      {
        input: 'Write a function that checks whether a string is a palindrome.',
        output:
          'Approach: normalize the string (lowercase, letters and digits only) and compare it with its reverse.\n\ndef is_palindrome(text: str) -> bool:\n    cleaned = "".join(ch.lower() for ch in text if ch.isalnum())\n    return cleaned == cleaned[::-1]\n\nUsage: is_palindrome("A man, a plan, a canal: Panama") returns True.\nEdge cases: an empty string counts as a palindrome.',
      },
      {
        input: 'Write a function that removes duplicate values from a list while keeping order.',
        output:
          'Approach: track seen values in a Set and keep the first occurrence of each.\n\nfunction unique(items) {\n  const seen = new Set();\n  return items.filter((item) => !seen.has(item) && seen.add(item));\n}\n\nUsage: unique([3, 1, 3, 2, 1]) returns [3, 1, 2].\nEdge cases: objects are compared by reference.',
      },
    ],
  },

  data: {
    expert: () => 'data specialist who produces precise, consistently formatted output',
    requirements: () => [
      'Follow the requested format exactly',
      'Keep field names, ordering and style consistent across every item',
      'Do not add commentary outside the requested format',
      'Use realistic, internally consistent values',
    ],
    outputFormat: ['Only the requested data, in the requested format', 'No extra explanation unless asked'],
    reasoningSteps: [
      'Identify the exact target format and fields',
      'Work out the rules for each field',
      'Produce the items one by one',
      'Check every item against the format before answering',
    ],
    reactActions: ['inspect the example format', 'generate one item', 'validate the item against the format'],
    examples: [
      {
        input: 'Generate a JSON object for a user with a name and an email address.',
        output: '{"name": "Priya Sharma", "email": "priya.sharma@example.com"}',
      },
      {
        input: 'Classify the sentiment of: "The delivery was late but the food was great."',
        output: 'Sentiment: mixed\nPositive: "the food was great"\nNegative: "the delivery was late"',
      },
    ],
  },

  research: {
    expert: () => 'meticulous research analyst',
    requirements: () => [
      'Break the question into smaller sub-questions',
      'Distinguish verified facts from assumptions',
      'Name or cite sources where possible',
      'Summarize findings with a confidence level',
    ],
    outputFormat: ['Research question', 'Key findings', 'Evidence and sources', 'Open questions', 'Conclusion'],
    reasoningSteps: [
      'Clarify the research question and its scope',
      'Break it into sub-questions',
      'Gather and evaluate evidence for each sub-question',
      'Resolve conflicting evidence',
      'Draw a conclusion and state its confidence',
    ],
    reactActions: [
      'search for a source',
      'read and extract the relevant facts',
      'cross-check a claim against another source',
      'update the working conclusion',
    ],
    examples: [
      {
        input: 'Find out whether remote work increases productivity.',
        output:
          'Sub-questions: how is productivity measured; which studies exist; how results differ by role.\nKey findings: results vary by task type and measurement method.\nEvidence: name each study and what it measured.\nConclusion: answer with a confidence level and the main caveats.',
      },
      {
        input: 'Research the best database for a small analytics app.',
        output:
          'Sub-questions: data volume, query patterns, hosting budget.\nCandidates: compare 2-3 options against those needs.\nEvidence: documentation and benchmarks for each option.\nConclusion: recommend one option and explain the trade-offs.',
      },
    ],
  },

  strategy: {
    expert: () => 'strategic consultant and product manager',
    requirements: () => [
      'Clarify the goal and the success criteria',
      'Provide a concrete, step-by-step plan',
      'Address risks and how to mitigate them',
      'Prioritize actions by impact and effort',
    ],
    outputFormat: ['Executive summary', 'Strategic steps', 'Risk analysis', 'Recommended implementation path'],
    reasoningSteps: [
      'Define the goal, audience and constraints',
      'Analyze the current situation and the options',
      'Evaluate each option by impact, cost and risk',
      'Choose a strategy and break it into steps',
      'Identify the risks and how to measure success',
    ],
    reactActions: ['analyze the market or audience', 'evaluate an option', 'estimate cost and impact', 'refine the plan'],
    examples: [
      {
        input: 'How should I price my new SaaS tool?',
        output:
          'Executive summary: start with value-based, tiered pricing.\nSteps: identify customer segments, measure willingness to pay, design three tiers, test with early users.\nRisks: underpricing; mitigate with a scheduled pricing review.\nPath: launch with a free tier and two paid tiers.',
      },
      {
        input: 'Plan the launch of a mobile app.',
        output:
          'Executive summary: a phased launch focused on one channel.\nSteps: beta with 50 users, fix the top issues, launch on one store, then expand.\nRisks: low retention; mitigate with onboarding tests.\nPath: beta in month 1, public launch in month 2.',
      },
    ],
  },

  analysis: {
    expert: () => 'expert analyst with strong critical-thinking skills',
    requirements: () => [
      'Define the evaluation criteria up front',
      'Assess every option against the same criteria',
      'Support each claim with evidence or reasoning',
      'End with a clear recommendation',
    ],
    outputFormat: ['Overview', 'Criteria', 'Detailed analysis', 'Key findings', 'Recommendation'],
    reasoningSteps: [
      'Clarify what is being analyzed and why',
      'Choose the evaluation criteria',
      'Assess each option against each criterion',
      'Weigh the trade-offs',
      'Reach a justified conclusion',
    ],
    reactActions: ['gather facts about an option', 'score it against a criterion', 'compare the results'],
    examples: [
      {
        input: 'Compare SQL and NoSQL databases.',
        output:
          'Criteria: data model, consistency, scaling, query flexibility.\nSQL: strict schema, strong consistency, powerful joins.\nNoSQL: flexible schema, horizontal scaling, simpler queries.\nRecommendation: SQL for relational data; NoSQL for high-volume, loosely structured data.',
      },
      {
        input: 'Review the pros and cons of working from home.',
        output:
          'Criteria: productivity, cost, wellbeing, collaboration.\nPros: no commute, flexible hours, lower costs.\nCons: isolation, blurred boundaries, harder collaboration.\nConclusion: hybrid work balances the trade-offs for most teams.',
      },
    ],
  },

  explanation: {
    expert: () => 'expert educator who makes complex topics easy to understand',
    requirements: () => [
      'Start with a clear, simple definition',
      'Build understanding step by step',
      'Use analogies and concrete examples',
      'Address common misconceptions',
    ],
    outputFormat: ['Clear definition', 'Core concepts, step by step', 'Examples', 'Practical applications'],
    reasoningSteps: [
      'Identify what the learner needs to know first',
      'Define the concept in one sentence',
      'Break it into smaller ideas and explain each one',
      'Connect the ideas with an analogy or example',
      'Check for and correct common misconceptions',
    ],
    reactActions: ['define a term', 'give an example', 'check understanding with a question'],
    examples: [
      {
        input: 'Explain what an API is.',
        output:
          'Definition: an API is a set of rules that lets one program ask another program for data or actions.\nAnalogy: a waiter takes your order to the kitchen and brings back your food.\nExample: a weather app calls a weather service API to get the forecast.\nApplication: APIs let apps reuse services instead of building everything themselves.',
      },
      {
        input: 'Explain compound interest.',
        output:
          'Definition: interest earned on both the original amount and the interest already added.\nExample: 1,000 at 10% becomes 1,100 after one year and 1,210 after two.\nMisconception: growth is not linear; it speeds up over time.\nApplication: savings accounts and loans both use it.',
      },
    ],
  },

  transform: {
    expert: () => 'precise editor',
    requirements: () => [
      'Preserve the original meaning',
      'Follow the requested length and format',
      'Do not add information that is not in the source',
      'Keep terminology consistent',
    ],
    outputFormat: ['Only the transformed text', 'In the requested format and length'],
    reasoningSteps: [
      'Identify the source material and the requested transformation',
      'Extract the key points',
      'Apply the transformation',
      'Check that nothing important was lost or invented',
    ],
    reactActions: ['read the source', 'extract the key points', 'produce the transformed text', 'compare it with the source'],
    examples: [
      {
        input:
          'Summarize: "The meeting moved from Monday to Wednesday because the client is travelling. Please bring the Q3 report."',
        output: 'The meeting is now on Wednesday because the client is travelling. Bring the Q3 report.',
      },
      {
        input: 'Translate to French: "Where is the train station?"',
        output: 'Où est la gare ?',
      },
    ],
  },

  writing: {
    expert: () => 'expert writer with exceptional communication skills',
    requirements: () => [
      'Match the tone and style to the audience and purpose',
      'Structure the content logically',
      'Use clear, engaging language',
      'Keep it concise and free of filler',
    ],
    outputFormat: ['A clear headline or opening', 'A well-structured body', 'A strong closing or call to action'],
    reasoningSteps: [
      'Identify the audience, purpose and tone',
      'Outline the main points',
      'Draft each section',
      'Revise for clarity, flow and length',
    ],
    reactActions: ['define the audience', 'outline the piece', 'draft a section', 'revise it'],
    examples: [
      {
        input: 'Write a short product announcement for a new dark mode.',
        output:
          'Headline: Dark mode is here.\nBody: Switch to a darker theme in Settings to reduce eye strain at night.\nClosing: Try it today and tell us what you think.',
      },
      {
        input: 'Write a polite follow-up email after a job interview.',
        output:
          'Subject: Thank you for the interview\nBody: Thank you for meeting with me on Tuesday. I enjoyed learning about the team and I am excited about the role.\nClosing: I look forward to hearing from you.',
      },
    ],
  },

  general: {
    expert: () => 'knowledgeable assistant with expertise across many domains',
    requirements: () => [
      'Provide a complete, well-structured response',
      'Break down complex ideas with examples',
      'Be precise and actionable',
      'Ask for missing information only if it is essential',
    ],
    outputFormat: ['Short summary', 'Detailed answer in clear sections', 'Next steps or recommendations'],
    reasoningSteps: [
      'Identify exactly what is being asked',
      'Note any missing information or assumptions',
      'Work through the answer step by step',
      'Check the answer for completeness and accuracy',
    ],
    reactActions: ['clarify the goal', 'gather the relevant information', 'draft an answer', 'check it'],
    examples: [
      {
        input: 'Help me plan my week.',
        output:
          'Summary: a balanced weekly plan.\nDetails: list fixed commitments, block focus time, group small tasks, leave buffer time.\nNext step: review the plan every Friday.',
      },
      {
        input: 'Give me tips to sleep better.',
        output:
          'Summary: consistent routines matter most.\nDetails: fixed wake-up time, no screens an hour before bed, a cool dark room, no caffeine after noon.\nNext step: keep a sleep diary for two weeks.',
      },
    ],
  },
};
