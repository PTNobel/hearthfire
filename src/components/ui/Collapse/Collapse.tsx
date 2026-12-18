import { useState, useId, type ReactNode } from 'react';
import clsx from 'clsx';
import { Icon } from '../Icon/Icon';
import styles from './Collapse.module.css';

interface CollapseProps {
  label: string;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}

export const Collapse = ({ label, defaultOpen = false, open: controlledOpen, onOpenChange, children, className, action }: CollapseProps) => {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? localOpen;
  const id = useId();
  const cx = clsx(styles.root, open && styles.open, className);
  const handleToggle = () => {
    if (controlledOpen === undefined) setLocalOpen(!open);
    onOpenChange?.(!open);
  };

  return (
    <div className={cx}>
      <div className={styles.header}>
        <button
          type="button"
          className={styles.trigger}
          onClick={handleToggle}
          aria-expanded={open}
          aria-controls={id}
        >
          <span className={styles.label}>{label}</span>
          <Icon name="chevron-down" size="small" className={styles.chevron} aria-hidden="true" />
        </button>
        {action && <div className={styles.action}>{action}</div>}
      </div>
      <div id={id} className={styles.body} hidden={!open}>
        {children}
      </div>
    </div>
  );
};
