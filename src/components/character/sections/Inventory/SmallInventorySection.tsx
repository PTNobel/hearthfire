import { useCallback, memo } from 'react';
import { Button, UseDots, Checkbox, Divider, Stack, Text } from '@/components/ui';
import { RepeaterField } from '@/components/fields';
import { PlaybookSection } from '@/components/playbook/PlaybookSection';
import { SMALL_ITEMS, UNDEFINED_SMALL_COUNT, type SmallItem } from './inventoryData';
import { UndefinedProvisions } from './UndefinedProvisions';
import shared from './inventoryItem.module.css';
import styles from './SmallInventorySection.module.css';

interface SmallItemRowProps {
  item: SmallItem;
  checked: boolean;
  count: number;
  uses: number;
  onCheckedChange: (id: string, checked: boolean) => void;
  onCountChange: (id: string, n: number) => void;
  onUsesChange: (id: string, n: number) => void;
}

const SmallItemRow = memo(({ item, checked, count, uses, onCheckedChange, onCountChange, onUsesChange }: SmallItemRowProps) => {
  const handleChecked = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => onCheckedChange(item.id, e.target.checked),
    [item.id, onCheckedChange],
  );
  const handleUses = useCallback((n: number) => onUsesChange(item.id, n), [item.id, onUsesChange]);
  const name = item.label.replace(/\*/g, '').split(/[,(]/)[0]!.trim();
  return (
    <div className={styles.smallItemRow}>
      <Checkbox
        checked={checked}
        onChange={handleChecked}
        label={
          <Text as="span" className={shared.itemLabel}>
            {item.label}
          </Text>
        }
      />
      {item.uses !== undefined && checked && (
        <div className={styles.controls}>
          <UseDots total={item.uses} checked={uses} onChange={handleUses} ariaLabel={name} />
        </div>
      )}
      {item.uses === undefined && checked && (
        <div className={styles.controls}>
          <Button
            variant="ghost"
            icon="minus"
            size="sm"
            aria-label={`Fewer ${name}`}
            // stays enabled at 1 so a keyboard user's focus is not dropped when the button would disable under them
            onClick={() => count > 1 && onCountChange(item.id, count - 1)}
          />
          <Text as="span" font="serif" size="sm" aria-live="polite">
            ×{count}
            <span className={styles.srOnly}> {name}</span>
          </Text>
          <Button variant="ghost" icon="plus" size="sm" aria-label={`More ${name}`} onClick={() => onCountChange(item.id, count + 1)} />
        </div>
      )}
    </div>
  );
});

interface SmallInventorySectionProps {
  smallChecked: Record<string, boolean>;
  smallCounts: Record<string, number>;
  smallUses: Record<string, number>;
  undefinedSmall: number;
  smallCustom: { checked: boolean; text: string }[];
  onSmallChecked: (id: string, checked: boolean) => void;
  onSmallCount: (id: string, n: number) => void;
  onSmallUses: (id: string, n: number) => void;
  onUndefinedChange: (n: number) => void;
  onSaveSmallCustom: (items: { checked: boolean; text: string }[]) => Promise<void>;
}

export const SmallInventorySection = ({
  smallChecked,
  smallCounts,
  smallUses,
  undefinedSmall,
  smallCustom,
  onSmallChecked,
  onSmallCount,
  onSmallUses,
  onUndefinedChange,
  onSaveSmallCustom,
}: SmallInventorySectionProps) => (
  <PlaybookSection title="Small items">
    <Text font="serif" color="muted" leading="normal">Fit in a pocket, pouch, or boot.</Text>
    <Text font="serif" color="muted" leading="normal">
      When you **Outfit**, mark □ below equal to 4+Prosperity.
    </Text>

    <Divider />

    <Stack gap={2}>
      <Stack direction="row" gap={3} align="center">
        <Text as="span" font="serif" size="sm" weight="semibold">Undefined</Text>
        <UndefinedProvisions total={UNDEFINED_SMALL_COUNT} checked={undefinedSmall} onChange={onUndefinedChange} />
      </Stack>
      <Text font="serif" color="muted" leading="normal">
        When you **Have What You Need**, move ◈ from here to items below, or expend supplies to mark an additional □.
      </Text>
    </Stack>

    <Divider />

    <Stack gap={1}>
      {SMALL_ITEMS.map((item) => (
        <SmallItemRow
          key={item.id}
          item={item}
          checked={smallChecked[item.id] ?? false}
          count={smallCounts[item.id] ?? 1}
          uses={smallUses[item.id] ?? 0}
          onCountChange={onSmallCount}
          onUsesChange={onSmallUses}
          onCheckedChange={onSmallChecked}
        />
      ))}
      <RepeaterField
        variant="checked"
        items={smallCustom}
        onSave={onSaveSmallCustom}
        addLabel="Add small item"
        itemLabel="Small item"
      />
    </Stack>
  </PlaybookSection>
);
