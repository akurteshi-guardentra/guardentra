import { describe, expect, it, vi } from 'vitest';

vi.mock('../firebase', () => ({ db: {}, auth: {} }));

import { workspaceSeatsFull } from '../lib/orgBootstrap';
import { INVITE_NO_SEAT_MESSAGE, HOSTED_PROFILE_LOAD_ERROR } from '../lib/AuthContext';

describe('an invited person and a team without a free seat', () => {
  it('knows a full team with the same numbers and defaults as the rules', () => {
    expect(workspaceSeatsFull({ seatCount: 3, seatCap: 3 })).toBe(true);
    expect(workspaceSeatsFull({ seatCount: 4, seatCap: 3 })).toBe(true);
    expect(workspaceSeatsFull({ seatCount: 2, seatCap: 3 })).toBe(false);
    expect(workspaceSeatsFull({ seatCount: 3 })).toBe(true); // cap defaults to 3
    expect(workspaceSeatsFull({})).toBe(false); // 1 of 3
    expect(workspaceSeatsFull(null)).toBe(false);
    expect(workspaceSeatsFull({ seatCount: 9, seatCap: 10 })).toBe(false);
  });

  it('is told about the seat, not about a connection problem', () => {
    expect(INVITE_NO_SEAT_MESSAGE).toContain('no free seat');
    expect(INVITE_NO_SEAT_MESSAGE).not.toBe(HOSTED_PROFILE_LOAD_ERROR);
    expect(INVITE_NO_SEAT_MESSAGE).not.toMatch(/connection/i);
  });
});
