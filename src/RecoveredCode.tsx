import React from 'react';
import { functions, type DemoFunction } from './data';
import { RecoveredEditor } from './recovered_editor';

export * from './recovered_editor';

const demoFunctions = functions.map(fn => ({ id: fn.name, name: fn.name, address: fn.address }));

export default function RecoveredCode({ processName, fn, codeLink, graphLink }: {
  processName: string;
  fn?: DemoFunction;
  codeLink: (name?: string) => string;
  graphLink: string;
}) {
  return <RecoveredEditor processName={processName} targetId={processName} entries={demoFunctions} selectedId={fn?.name}
    selected={demoFunctions.find(item => item.id === fn?.name)}
    codeLink={codeLink} graphLink={graphLink} source={fn?.text} total={functions.length}/>;
}
