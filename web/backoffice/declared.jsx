// A global setting the installation declares (APIM_SETTINGS_FILE, the globalSettings of the Helm chart):
// the installation's — shown read only, with where it changes —, or a first value it gave, the console's
// since (server/domain/declared.js).
import React from 'react';
import { Callout } from '../shared/ui.jsx';
import { tr } from '../shared/i18n.jsx';

export function DeclaredNotice({ state }) {
  if (state === 'managed') {
    return (
      <Callout kind="info" title={tr('Set by the installation')}>
        {tr('These settings are declared by the installation — the globalSettings of the Helm chart, or the file APIM_SETTINGS_FILE: they change there, and apply at the next start. The console shows them, and cannot change them.')}
      </Callout>
    );
  }
  if (state === 'initial') {
    return <p className="faint small" style={{ margin: 0 }}>{tr('Their first values came from the installation (the globalSettings of the Helm chart): they are the console’s since.')}</p>;
  }
  return null;
}

// what the installation owns, shown and not changed
export function ManagedFieldset({ managed, className = 'col gap-16', children }) {
  return (
    <fieldset disabled={!!managed} className={`ro-fieldset ${className}`}>
      {children}
    </fieldset>
  );
}
