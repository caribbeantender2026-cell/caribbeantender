/** shadcn/ui table and its parts. */
import type { ComponentProps } from 'react';
import { useNavigate } from 'react-router';
import { classNames } from '../../lib/classNames.ts';

function Table({ className, ...properties }: ComponentProps<'table'>) {
  return (
    <div data-slot="table-container" className="relative w-full overflow-x-auto">
      <table data-slot="table" className={classNames('w-full caption-bottom text-sm', className)} {...properties} />
    </div>
  );
}

function TableHeader({ className, ...properties }: ComponentProps<'thead'>) {
  return <thead data-slot="table-header" className={classNames('[&_tr]:border-b', className)} {...properties} />;
}

function TableBody({ className, ...properties }: ComponentProps<'tbody'>) {
  return <tbody data-slot="table-body" className={classNames('[&_tr:last-child]:border-0', className)} {...properties} />;
}

function TableRow({ className, ...properties }: ComponentProps<'tr'>) {
  return <tr data-slot="table-row" className={classNames('border-b transition-colors hover:bg-muted/50', className)} {...properties} />;
}

/**
 * A row that opens `to` when clicked anywhere, for tables whose rows each hold a link to `to`. That link stays
 * the way in for keyboards, screen readers and middle- or right-click. A link stretched over the row with CSS
 * isn't used: Safari doesn't position inside a table row, so every row would open the last one.
 */
function LinkedTableRow({ to, className, ...properties }: ComponentProps<'tr'> & { to: string }) {
  const navigate = useNavigate();
  return (
    <TableRow
      className={classNames('cursor-pointer', className)}
      onClick={(event) => {
        const isOnLink = event.target instanceof Element && event.target.closest('a') !== null;
        const opensElsewhere = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
        const isSelectingText = (window.getSelection()?.toString() ?? '') !== '';
        if (isOnLink || opensElsewhere || isSelectingText) return;
        void navigate(to);
      }}
      {...properties}
    />
  );
}

function TableHead({ className, ...properties }: ComponentProps<'th'>) {
  return <th data-slot="table-head" className={classNames('h-10 px-3 text-left align-middle font-medium whitespace-nowrap text-muted-foreground', className)} {...properties} />;
}

function TableCell({ className, ...properties }: ComponentProps<'td'>) {
  return <td data-slot="table-cell" className={classNames('p-3 align-middle', className)} {...properties} />;
}

export { LinkedTableRow, Table, TableBody, TableCell, TableHead, TableHeader, TableRow };
