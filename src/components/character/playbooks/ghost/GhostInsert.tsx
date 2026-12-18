import { useCallback } from 'react';
import { usePlaybookField } from '@/hooks/usePlaybookField';
import { useCrewSave } from '../shared/useCrewSave';
import { Move } from '../../Move';
import type { PlaybookSectionProps } from '@/types';
import { InsertLayout } from '../shared/InsertLayout';
import { resolvePlaybookFeatures } from '@/lib/resolvePlaybookFeatures';
import { GHOST_MOVES, GHOST_CONSEQUENCE_LABELS, POLTERGEIST_MOVE } from '@/lib/moves/inserts';
import styles from './GhostInsert.module.css';

const GHOST_KEYS = {
  instinct: 'ghostInstinct',
  purpose: 'ghostPurpose',
  purposeName: 'ghostPurposeName',
} as const;

const POLTERGEIST_ID = 'poltergeist';
const BREAKDOWN_ID = 'breakdown';
const UNSTABLE_ID = 'unstable';

const isConsequenceDisabled = (id: string, checked: Record<string, boolean>) =>
  id === UNSTABLE_ID && !checked[BREAKDOWN_ID];

type GhostInsertProps = PlaybookSectionProps;

export const GhostInsert = ({ data, onSave }: GhostInsertProps) => {
  const { saveImmediate } = useCrewSave(data, onSave);
  const { value: furyChecked, save: saveFury } = usePlaybookField(
    'ghostPoltergeistFury',
    resolvePlaybookFeatures(data).ghostPoltergeistFury ?? 0,
    saveImmediate,
    'Failed to save.',
  );

  const consequenceAddon = useCallback(({
    consequences,
  }: Parameters<NonNullable<React.ComponentProps<typeof InsertLayout>['consequenceAddon']>>[0]) => {
    if (!consequences[POLTERGEIST_ID]) return null;
    return (
      <div className={styles.furySection}>
        <Move
          title={POLTERGEIST_MOVE.name}
          move={POLTERGEIST_MOVE}
          defaultChecked
          rightControlState={[{ checked: furyChecked, onChange: saveFury }]}
        />
      </div>
    );
  }, [furyChecked, saveFury]);

  return (
    <InsertLayout
      playbookName="ghost"
      data={data}
      onSave={onSave}
      sectionKeys={GHOST_KEYS}
      moves={GHOST_MOVES}
      consequenceKey="ghostConsequences"
      consequenceLabels={GHOST_CONSEQUENCE_LABELS}
      isConsequenceDisabled={isConsequenceDisabled}
      consequenceAddon={consequenceAddon}
      checkboxGroupItemGap="md"
    />
  );
};
