import type { ReactNode } from 'react';
import { Drawer } from 'vaul';

export function Sheet({
  open,
  onOpenChange,
  title,
  children,
  dismissible = true,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  children: ReactNode;
  dismissible?: boolean;
}) {
  return (
    // handleOnly: a sheet is swiped down only by its grab bar. Before, a press anywhere on the sheet could start a swipe,
    // so a tap that moved a few pixels (a gloved finger) only nudged the sheet, the button never fired, and a longer
    // nudge closed the sheet: the "Which tank?" taps that did nothing on the iPads.
    <Drawer.Root open={open} onOpenChange={onOpenChange} dismissible={dismissible} handleOnly>
      <Drawer.Portal>
        <Drawer.Overlay className="sheet-overlay" />
        <Drawer.Content className="sheet" aria-describedby={undefined}>
          <Drawer.Handle className="sheet-handle" preventCycle aria-hidden />
          <Drawer.Title className="sheet-title">{title}</Drawer.Title>
          {children}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
