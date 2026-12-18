import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RollAffordance } from '../RollAffordance';
import { CharacterRollContext } from '../CharacterRollContext';
import type { CharacterData, RollBand } from '@/types';

const BANDS: RollBand[] = [
  { label: '10+', min: 10, max: null },
  { label: '7-9', min: 7, max: 9 },
  { label: '6-', min: -Infinity, max: 6 },
];

// Force a fixed sequence of d6 values (Math.random returns [0,1); (v*6|0)+1 gives the face).
const seedDice = (faces: number[]) => {
  const values = faces.map((f) => (f - 1) / 6 + 0.001);
  let i = 0;
  vi.spyOn(Math, 'random').mockImplementation(() => values[i++ % values.length]!);
};

afterEach(() => vi.restoreAllMocks());

const renderRoll = (available: boolean, onRoll = vi.fn(), onBurn = vi.fn().mockResolvedValue(undefined), isPaid?: (id: string) => boolean) => {
  render(
    <CharacterRollContext.Provider value={{ data: {} as CharacterData, onRoll: vi.fn(), burn: { available, onBurn, isPaid } }}>
      <RollAffordance stat="WIS" bands={BANDS} mod={0} debilityDisadvantage={false} onRoll={onRoll} />
    </CharacterRollContext.Provider>,
  );
  return { onRoll, onBurn };
};

// Book 1, pp. 74-75, 231: after a roll, spend 2 XP to add +1 (max +1 per roll).
describe('RollAffordance — Burn Brightly', () => {
  it('offers nothing when the character cannot burn', async () => {
    seedDice([3, 3]);
    renderRoll(false);
    await userEvent.click(screen.getByRole('button', { name: 'Roll +WIS' }));
    expect(screen.queryByRole('button', { name: /Burn Brightly/ })).not.toBeInTheDocument();
  });

  it('adds +1, spends the XP and logs the roll as burned', async () => {
    seedDice([3, 3]); // 6, a miss
    const { onRoll, onBurn } = renderRoll(true);
    await userEvent.click(screen.getByRole('button', { name: 'Roll +WIS' }));
    await screen.findByRole('button', { name: /Burn Brightly/ });
    await userEvent.click(screen.getByRole('button', { name: /Burn Brightly/ }));

    expect(onBurn).toHaveBeenCalledTimes(1);
    expect(screen.getByText('= 7')).toBeInTheDocument();
    expect(onBurn).toHaveBeenCalledWith(onRoll.mock.calls[0]![0]!.rollId, 6, '7-9');
    expect(onRoll).toHaveBeenCalledTimes(1); // The payment itself updates the log atomically.
  });

  it('grants nothing when the XP payment fails, and can be tried again', async () => {
    seedDice([3, 3]);
    const onBurn = vi.fn().mockRejectedValueOnce(new Error('Not enough XP.')).mockResolvedValue(undefined);
    const { onRoll } = renderRoll(true, vi.fn(), onBurn);
    await userEvent.click(screen.getByRole('button', { name: 'Roll +WIS' }));
    await userEvent.click(await screen.findByRole('button', { name: /Burn Brightly/ }));
    expect(screen.getByText('= 6')).toBeInTheDocument();
    expect(onRoll).toHaveBeenCalledTimes(1); // only the original roll was logged

    await userEvent.click(screen.getByRole('button', { name: /Burn Brightly/ }));
    expect(screen.getByText('= 7')).toBeInTheDocument();
    expect(onBurn).toHaveBeenCalledTimes(2);
  });

  it('holds the roll triggers still while the XP is being paid, so the bonus cannot be lost', async () => {
    seedDice([3, 3]);
    let pay: () => void = () => {};
    const onBurn = vi.fn().mockReturnValue(new Promise<void>((resolve) => (pay = resolve)));
    renderRoll(true, vi.fn(), onBurn);
    await userEvent.click(screen.getByRole('button', { name: 'Roll +WIS' }));
    await userEvent.click(await screen.findByRole('button', { name: /Burn Brightly/ }));
    expect(screen.getByRole('button', { name: 'Re-roll' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Adv' })).toBeDisabled();

    await act(async () => pay());
    expect(screen.getByText('= 7')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Re-roll' })).toBeEnabled();
  });

  it('can be done only once per roll, and the next roll offers it again', async () => {
    seedDice([3, 3]);
    const { onBurn } = renderRoll(true);
    await userEvent.click(screen.getByRole('button', { name: 'Roll +WIS' }));
    await userEvent.click(await screen.findByRole('button', { name: /Burn Brightly/ }));
    expect(screen.queryByRole('button', { name: /Burn Brightly/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Re-roll' }));
    await userEvent.click(await screen.findByRole('button', { name: /Burn Brightly/ }));
    expect(onBurn).toHaveBeenCalledTimes(2);
  });

  it('does not mark the next roll as burned in the log, and a double click spends once', async () => {
    seedDice([3, 3, 4, 4]);
    const { onRoll, onBurn } = renderRoll(true);
    await userEvent.click(screen.getByRole('button', { name: 'Roll +WIS' }));
    const burnButton = await screen.findByRole('button', { name: /Burn Brightly/ });
    await userEvent.dblClick(burnButton);
    expect(onBurn).toHaveBeenCalledTimes(1);
    expect(onRoll).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Re-roll' }));
    const reroll = onRoll.mock.lastCall![0]!;
    expect(reroll).not.toHaveProperty('burned');
    expect(reroll.rollId).not.toBe(onRoll.mock.calls[0]![0]!.rollId);
  });

  it('recognizes a committed payment after a lost response and keeps it on mode changes', async () => {
    seedDice([3, 3, 6]);
    let paid = '';
    const onBurn = vi.fn(async (id: string) => { paid = id; throw new Error('Lost response'); });
    const { onRoll } = renderRoll(true, vi.fn(), onBurn, (id) => !!paid && paid === id);
    await userEvent.click(screen.getByRole('button', { name: 'Roll +WIS' }));
    await userEvent.click(await screen.findByRole('button', { name: /Burn Brightly/ }));
    expect(screen.queryByRole('button', { name: /Burn Brightly/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Adv' }));
    expect(onRoll.mock.lastCall![0]!).toMatchObject({ rollId: paid, mode: 'adv', total: 10, mod: 1, burned: true });
  });

  it('keeps the +1 when advantage is chosen afterwards', async () => {
    seedDice([3, 3, 6]);
    const { onRoll } = renderRoll(true);
    await userEvent.click(screen.getByRole('button', { name: 'Roll +WIS' }));
    await userEvent.click(await screen.findByRole('button', { name: /Burn Brightly/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Adv' }));
    expect(onRoll.mock.lastCall![0]!).toMatchObject({ mode: 'adv', total: 10, burned: true }); // 3+6, +1 burned
  });
});
