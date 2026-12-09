import { CHANGE_STATES, HANDOFF_SOURCES, REPORT_KINDS, REPORT_STATUSES, TRIAGE_OUTCOMES, type DeveloperStatus } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import {
  CHANGE_STATE_WORDS,
  DEVELOPER_STATE_WORDS,
  HANDOFF_SOURCE_NOTE,
  REPORT_KIND_WORDS,
  REPORT_STATUS_WORDS,
  TRIAGE_OUTCOME_WORDS,
  WORDS_TO_AVOID,
  changeStateWords,
  developerSentence,
  reportStatusTone,
  reportStatusWords,
} from './wording.js';

const DEVELOPER_STATES: Array<DeveloperStatus['state']> = ['idle', 'working', 'paused', 'held', 'unavailable'];

describe('plain words for every state', () => {
  it('has wording for every report status', () => {
    for (const status of REPORT_STATUSES) {
      expect(REPORT_STATUS_WORDS[status], status).toBeTruthy();
      expect(reportStatusTone({ status }), status).toBeTruthy();
      for (const triageOutcome of [null, ...TRIAGE_OUTCOMES]) {
        for (const mine of [true, false]) {
          expect(reportStatusWords({ status, triageOutcome, mine, waitingForAnswer: status === 'question' }), `${status}/${triageOutcome}`).toMatch(/\S/);
        }
      }
    }
    expect(Object.keys(REPORT_STATUS_WORDS).sort()).toEqual([...REPORT_STATUSES].sort());
  });

  it('has wording for every triage outcome, change state, report kind, developer state and handoff source', () => {
    for (const outcome of TRIAGE_OUTCOMES) expect(TRIAGE_OUTCOME_WORDS[outcome], outcome).toBeTruthy();
    expect(Object.keys(TRIAGE_OUTCOME_WORDS).sort()).toEqual([...TRIAGE_OUTCOMES].sort());
    for (const state of CHANGE_STATES) {
      expect(CHANGE_STATE_WORDS[state], state).toBeTruthy();
      expect(changeStateWords({ state, enabled: true })).toBe(CHANGE_STATE_WORDS[state]);
    }
    expect(Object.keys(CHANGE_STATE_WORDS).sort()).toEqual([...CHANGE_STATES].sort());
    for (const kind of REPORT_KINDS) expect(REPORT_KIND_WORDS[kind], kind).toBeTruthy();
    for (const state of DEVELOPER_STATES) expect(DEVELOPER_STATE_WORDS[state], state).toBeTruthy();
    for (const source of HANDOFF_SOURCES) expect(source in HANDOFF_SOURCE_NOTE, source).toBe(true);
  });

  it('uses the agreed words', () => {
    expect(REPORT_STATUS_WORDS.filed).toBe('Received');
    expect(REPORT_STATUS_WORDS.triage).toBe('Looking into it');
    expect(REPORT_STATUS_WORDS.question).toBe('We have a question for you');
    expect(REPORT_STATUS_WORDS.working).toBe('Being worked on');
    expect(REPORT_STATUS_WORDS.live).toBe('Ready to try on the improved version');
    expect(REPORT_STATUS_WORDS.checking).toBe('Being checked');
    expect(REPORT_STATUS_WORDS.ready).toBe('Waiting for the maintainer');
    expect(REPORT_STATUS_WORDS.released).toBe('Part of Halley now');
    expect(REPORT_STATUS_WORDS.withdrawn).toBe('Taken back off');
    expect(REPORT_STATUS_WORDS.closed).toBe('Closed');
    expect(CHANGE_STATE_WORDS.reworking).toBe('Being reworked');
  });

  it('never uses the words people should not have to read', () => {
    const all = [
      ...Object.values(REPORT_STATUS_WORDS),
      ...Object.values(TRIAGE_OUTCOME_WORDS),
      ...Object.values(CHANGE_STATE_WORDS),
      ...Object.values(REPORT_KIND_WORDS),
      ...Object.values(HANDOFF_SOURCE_NOTE).filter((v): v is string => v !== null),
      'Waiting for the editors to choose',
      'Joined to another report',
      'A matter for the website itself',
      'Turned off',
    ];
    for (const text of all) {
      for (const word of [...WORDS_TO_AVOID, ' pr ']) {
        expect(` ${text.toLowerCase()} `, text).not.toContain(word);
      }
    }
  });

  it('says more than the bare status where it helps', () => {
    expect(reportStatusWords({ status: 'question', triageOutcome: 'contradicts', mine: false, waitingForAnswer: true })).toBe(
      'Waiting for the editors to choose',
    );
    expect(reportStatusWords({ status: 'question', triageOutcome: 'cannot_reproduce', mine: true, waitingForAnswer: true })).toBe(
      'We have a question for you',
    );
    expect(reportStatusWords({ status: 'question', triageOutcome: null, mine: false, waitingForAnswer: true })).toBe('Waiting for an answer');
    expect(reportStatusWords({ status: 'closed', triageOutcome: 'duplicate', mine: true, waitingForAnswer: false })).toBe('Joined to another report');
    expect(reportStatusWords({ status: 'closed', triageOutcome: 'site_content', mine: true, waitingForAnswer: false })).toBe(
      'A matter for the website itself',
    );
    expect(changeStateWords({ state: 'live', enabled: false })).toBe('Turned off');
    expect(changeStateWords({ state: 'released', enabled: false })).toBe('Part of Halley now');
  });

  it('describes what the developer is doing', () => {
    expect(developerSentence({ state: 'working', currentReportNumber: 7, queued: 2, message: null })).toBe('Working on Report 7');
    expect(developerSentence({ state: 'held', currentReportNumber: null, queued: 1, message: 'We will pick this up tomorrow morning.' })).toBe(
      'We will pick this up tomorrow morning.',
    );
    expect(developerSentence({ state: 'paused', currentReportNumber: null, queued: 0, message: null })).toBe('Paused');
    expect(developerSentence({ state: 'idle', currentReportNumber: null, queued: 0, message: null })).toBe('Nothing to do right now');
  });
});
