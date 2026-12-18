import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '@/components/app/Toast/Toast';
import { Moves } from '../Moves';
import { selectedMovesPreferenceKey } from '@/lib/selectedMovesPreference';

vi.mock('@/hooks/usePlaybookMoves', () => ({
  usePlaybookMoves: () => [
    { id: 'always-move', name: 'Always Granted Move', startingMove: true, leftControl: 1 },
    { id: 'picked-move', name: 'Chosen Test Move', leftControl: 1, body: [{ kind: 'para', text: 'Find **lost** keys.' }] },
    { id: 'other-move', name: 'Unchosen Test Move', leftControl: 1 },
  ],
}));

const save = vi.fn().mockResolvedValue(undefined);
const renderMoves = (characterId = 'character-a') => render(
  <ToastProvider>
    <Moves
      playbook="heavy"
      data={{ typeMoves: { 'picked-move': true }, customMoves: [{ id: 'own', name: 'Open Sesame', text: 'Turn the **silver** key.' }] }}
      onSave={save}
      level={1}
      characterId={characterId}
    />
  </ToastProvider>,
);

beforeEach(() => {
  window.localStorage.clear();
  save.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe('Selected only move filter', () => {
  it('starts with all moves, then remembers the chosen filter after remount', async () => {
    const user = userEvent.setup();
    const first = renderMoves();
    const toggle = screen.getByRole('switch', { name: 'Selected only' });
    expect(toggle).not.toBeChecked();
    expect(screen.getByText('Unchosen Test Move')).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toBeChecked();
    expect(screen.queryByText('Unchosen Test Move')).not.toBeInTheDocument();
    expect(screen.getByText('Chosen Test Move')).toBeInTheDocument();
    expect(screen.getByText('Always Granted Move')).toBeInTheDocument();
    expect(window.localStorage.getItem(selectedMovesPreferenceKey('character-a'))).toBe('1');
    first.unmount();

    const again = renderMoves();
    expect(screen.getByRole('switch', { name: 'Selected only' })).toBeChecked();
    expect(screen.queryByText('Unchosen Test Move')).not.toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Selected only' }));
    expect(screen.getByText('Unchosen Test Move')).toBeInTheDocument();
    again.unmount();

    renderMoves();
    expect(screen.getByRole('switch', { name: 'Selected only' })).not.toBeChecked();
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps preferences separate for each character', async () => {
    const user = userEvent.setup();
    const first = renderMoves();
    await user.click(screen.getByRole('switch', { name: 'Selected only' }));
    first.unmount();

    const otherCharacter = renderMoves('character-b');
    expect(screen.getByRole('switch', { name: 'Selected only' })).not.toBeChecked();
    otherCharacter.unmount();

    renderMoves();
    expect(screen.getByRole('switch', { name: 'Selected only' })).toBeChecked();
  });

  it('remains usable if browser storage is unavailable', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const user = userEvent.setup();
    renderMoves();
    const toggle = screen.getByRole('switch', { name: 'Selected only' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(toggle).toBeChecked();
    get.mockRestore();
    set.mockRestore();
  });
});

describe('Player move lookup', () => {
  it('expands and collapses all seven groups without changing selection or a draft', async () => {
    const user = userEvent.setup();
    const { container } = renderMoves();
    const openGroups = () => container.querySelectorAll('button[aria-expanded="true"]');
    expect(openGroups()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(openGroups()).toHaveLength(7);
    await user.click(screen.getByRole('button', { name: 'Basic Moves' }));
    expect(openGroups()).toHaveLength(6);
    await user.click(screen.getByRole('button', { name: 'Expand all' }));
    fireEvent.change(screen.getByLabelText('Move name'), { target: { value: 'Unfinished' } });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'sesame' } });
    expect(screen.getByText('Open Sesame')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(openGroups()).toHaveLength(7);
    expect(screen.getByLabelText('Move name')).toHaveValue('Unfinished');
    await user.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(openGroups()).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
  });

  it('searches granted, chosen, shared and custom moves even when collapsed, excluding unchosen moves', () => {
    renderMoves();
    const input = screen.getByRole('searchbox', { name: 'Search known moves' });
    const search = (value: string) => fireEvent.change(input, { target: { value } });
    search('test move');
    expect(screen.getByText('Chosen Test Move')).toBeVisible();
    expect(screen.queryByText('Unchosen Test Move')).not.toBeInTheDocument();
    search('always granted');
    expect(screen.getByText('Always Granted Move')).toBeVisible();
    search('FIND   LOST keys');
    expect(screen.getByText('Chosen Test Move')).toBeVisible();
    search('help someone who has not yet rolled');
    expect(screen.getByText('Aid')).toBeVisible();
    search('turn the silver key');
    expect(screen.getByText('Open Sesame')).toBeVisible();
    search('unchosen test move');
    expect(screen.getByText('No known moves match your search.')).toBeVisible();
    search('');
    expect(screen.getByText('Unchosen Test Move')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Basic Moves' })).toHaveAttribute('aria-expanded', 'false');
    expect(save).not.toHaveBeenCalled();
  });

  it('respects Arcana unlock thresholds and choices', () => {
    render(
      <ToastProvider>
        <Moves playbook="heavy" characterId="heavy" level={1} onSave={save}
          data={{ arcanaMajor: [
            { id: 'staff-of-the-lidless-orb', marksValue: 0, mysteryMovesChecked: {}, consequencesMarked: {} },
            { id: 'twisted-spear', marksValue: 3, mysteryMovesChecked: { whispers: true }, consequencesMarked: {} },
          ] }} />
      </ToastProvider>,
    );
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'lidless orb' } });
    expect(screen.getByText('See Through the Lidless Orb')).toBeVisible();
    expect(screen.queryByText('Power of the Lidless Orb')).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'twisted spear' } });
    expect(screen.getByText('Whispers')).toBeVisible();
    expect(screen.queryByText('Promise of Doom')).not.toBeInTheDocument();
  });

  it('includes only learned invocations and attached inserts', () => {
    render(
      <ToastProvider>
        <Moves playbook="lightbearer" characterId="light" level={1} onSave={save}
          data={{ inserts: ['Ghost'], playbookFeatures: { lightbearerInvocations: { 'inv-bath-of-healing-light': true } } }} />
      </ToastProvider>,
    );
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'light' } });
    expect(screen.getByText('Bath of Healing Light')).toBeVisible();
    expect(screen.queryByText('Cleansing Light')).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'unliving' } });
    expect(screen.getAllByText('Unliving')).toHaveLength(1);
  });
});
