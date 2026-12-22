// A coluna c3 e o primeiro set não participam da divergência de c2.
export const noisyMigration = () => ({
  format: 'counter/replay/1',
  kind: 'redacted',
  tables: [{ table: 't1', columns: ['c1'], rows: [[915743], [12]] }],
  migrations: [
    {
      up: [{ op: 'add', table: 't1', column: 'c3', value: 780589 }],
      down: [{ op: 'drop', table: 't1', column: 'c3' }],
    },
    {
      up: [
        { op: 'add', table: 't1', column: 'c2', value: 'clock' },
        { op: 'set', table: 't1', column: 'c2', value: 111555 },
        { op: 'set', table: 't1', column: 'c2', value: 987654 },
      ],
      down: [{ op: 'drop', table: 't1', column: 'c2' }],
    },
  ],
  probe: { table: 't1', column: 'c2', expected: ['clock', 'clock'] },
})
