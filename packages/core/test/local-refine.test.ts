import { describe, expect, it } from 'vitest';
import { REFINE_TONES, refineLocally, runLocal } from '../src/index.ts';

describe('local refinement: all three tones work offline', () => {
  it('exposes grammar, professional and casual', () => {
    expect(REFINE_TONES.map((t) => t.id)).toEqual(['grammar', 'professional', 'casual']);
  });

  describe('grammar', () => {
    it.each([
      ['hey ur rly pretty i luv ur eyes', "Hey you're really pretty I love your eyes."],
      ['i wanted to disucss the project tmrw', 'I wanted to discuss the project tomorrow.'],
      ['can u send teh file', 'Can you send the file?'],
      ['i dont think its ready , pls check', "I don't think its ready, please check."],
      ['how r u', 'How are you?'],
      ['hello.How are you', 'Hello. How are you?'],
    ])('%s → %s', (input, expected) => {
      expect(refineLocally(input, 'grammar').text).toBe(expected);
    });

    it('keeps casual vocabulary such as gonna and btw', () => {
      expect(refineLocally("i'm gonna call btw", 'grammar').text).toBe("I'm gonna call btw.");
    });
  });

  describe('professional', () => {
    it.each([
      ['hey i want to meeting tomorrow at 5 lol!!!', 'Hello, I want to meeting tomorrow at 5.'],
      ["i can't make it, idk why", 'I cannot make it, I do not know why.'],
      ['gonna send it asap', 'Going to send it ASAP.'],
      ['thanks!!! see u tmrw', 'Thanks! See you tomorrow.'],
    ])('%s → %s', (input, expected) => {
      expect(refineLocally(input, 'professional').text).toBe(expected);
    });
  });

  describe('casual', () => {
    it.each([
      ['I am going to the store. Do not worry, it is fine.', "I'm going to the store. Don't worry, it's fine."],
      ['Hello there', 'Hey there'],
      ['that is what it is', "that's what it is"],
    ])('%s → %s', (input, expected) => {
      expect(refineLocally(input, 'casual').text).toBe(expected.charAt(0).toUpperCase() + expected.slice(1));
    });

    it('does not add a full stop', () => {
      expect(refineLocally('see u soon', 'casual').text).toBe('See you soon');
    });
  });

  it('never alters URLs, emails, mentions, hashtags or code', () => {
    const input = 'check https://example.com/u/r?teh=1 and mail u.r@x.com, ping @ur_team #tmrw `teh u` ok';
    const out = refineLocally(input, 'professional').text;
    for (const kept of ['https://example.com/u/r?teh=1', 'u.r@x.com', '@ur_team', '#tmrw', '`teh u`']) {
      expect(out).toContain(kept);
    }
    expect(out.startsWith('Check')).toBe(true);
  });

  it('leaves the R language, U.S. and i.e. alone', () => {
    expect(refineLocally('I use R for stats in the U.S. office', 'grammar').text).toBe(
      'I use R for stats in the U.S. office.',
    );
    expect(refineLocally('use a tool, i.e. a hammer', 'grammar').text).toBe('Use a tool, i.e. a hammer.');
  });

  it('does not end list items with punctuation', () => {
    expect(refineLocally('todo:\n- buy milk\n- call mom', 'grammar').text).toBe('Todo:\n- buy milk\n- call mom');
  });

  it('detects instructions it cannot ghostwrite locally', () => {
    expect(refineLocally('tell her she is beautiful', 'casual').instructionDetected).toBe(true);
    expect(refineLocally('Tell Sarah thanks for today', 'casual').instructionDetected).toBe(true);
    expect(refineLocally('the meeting is at 5', 'casual').instructionDetected).toBe(false);
    expect(refineLocally('Write the report by friday', 'grammar').instructionDetected).toBe(true);
    expect(refineLocally('writing is hard', 'grammar').instructionDetected).toBe(false);
  });

  it('returns honest notes through runLocal', () => {
    const result = runLocal({ operation: 'refine', text: 'tell him the deck is ready', tone: 'professional' });
    const codes = result.notes.map((n) => n.code);
    expect(codes).toContain('local-refine-limited');
    expect(codes).toContain('instruction-detected-local');
    expect(result.operation).toBe('refine');
    expect(result.tone).toBe('professional');
    expect(result.technique).toBeUndefined();
  });

  it('flags text that needed no changes', () => {
    const result = runLocal({ operation: 'refine', text: 'All good here.', tone: 'grammar' });
    expect(result.text).toBe('All good here.');
    expect(result.notes.map((n) => n.code)).toContain('unchanged');
  });
});
