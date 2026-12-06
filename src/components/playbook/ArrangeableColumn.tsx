import { useContext, type MouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { ArrangeContext } from '@/hooks/useSectionLayout';
import styles from './ArrangeableColumn.module.css';
import { Button } from '@/components/ui/Button/Button';
import { Text } from '@/components/ui/Text/Text';

interface ArrangeableColumnProps {
  /** Unique within the page: names this column in the saved layout. */
  id: string;
  items: { key: string; label: string; node: ReactNode }[];
}

export const ArrangeableColumn = ({ id, items }: ArrangeableColumnProps) => {
  const arrange = useContext(ArrangeContext);
  const defaults = items.map((i) => i.key);
  const keys = arrange ? arrange.order(id, defaults) : defaults;
  const byKey = new Map(items.map((i) => [i.key, i]));
  const showControls = !!arrange?.arranging && items.length > 1;

  const move = (event: MouseEvent<HTMLButtonElement>, key: string, label: string, delta: -1 | 1) => {
    const [up, down] = event.currentTarget.parentElement!.querySelectorAll('button');
    flushSync(() => arrange!.move(id, defaults, key, delta));
    arrange!.announce(`${label} moved to position ${keys.indexOf(key) + delta + 1} of ${keys.length}.`);
    // The pressed button is disabled once the section reaches an end, and reordering can drop focus: keep it in this section.
    const pressed = delta < 0 ? up : down;
    (pressed?.disabled ? (delta < 0 ? down : up) : pressed)?.focus();
  };

  return keys.map((key, i) => {
    const { label, node } = byKey.get(key)!;
    // Always the same wrapper, so toggling arranging never remounts a section and loses its state.
    return (
      <div key={key} className={showControls ? styles.item : undefined}>
        {showControls && (
          <div className={styles.controls}>
            <Text size="sm" color="muted">
              {label}
            </Text>
            <Button
              variant="ghost"
              icon="chevron-up"
              size="sm"
              aria-label={`Move ${label} up`}
              disabled={i === 0}
              onClick={(e: MouseEvent<HTMLButtonElement>) => move(e, key, label, -1)}
            />
            <Button
              variant="ghost"
              icon="chevron-down"
              size="sm"
              aria-label={`Move ${label} down`}
              disabled={i === keys.length - 1}
              onClick={(e: MouseEvent<HTMLButtonElement>) => move(e, key, label, 1)}
            />
          </div>
        )}
        {node}
      </div>
    );
  });
};
