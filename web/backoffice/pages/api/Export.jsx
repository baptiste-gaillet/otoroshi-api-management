// An API as a file, to start from: the declarative document of the API-version — a file of a remote
// catalog, or `otoroshi-apim apply` —, or the same as a resource Api of the Kubernetes controller.
// What is exported is the draft as saved.
import React, { useState } from 'react';
import YAML from 'yaml';
import { Field, Icon, Input, Loader, Modal, Seg, useLoad } from '../../../shared/ui.jsx';
import { CodeView } from '../../../shared/code-editor.jsx';
import { useWs } from '../../context.jsx';
import { tr, Tr } from '../../../shared/i18n.jsx';

export function ExportModal({ api, dirty, onClose }) {
  const { wapi, ws } = useWs();
  const [format, setFormat] = useState('document');
  const [namespace, setNamespace] = useState('');
  const state = useLoad(() => wapi.get(`/apis/${api.id}/document${format === 'kubernetes' ? '?format=kubernetes' : ''}`), [api.id, format]);
  const kubernetes = format === 'kubernetes';
  // the namespace chosen here, without asking again
  const resource = state.data && kubernetes && namespace.trim() ? { ...state.data, metadata: { ...state.data.metadata, namespace: namespace.trim() } } : state.data;
  const yaml = resource ? YAML.stringify(resource) : '';
  const file = `${api.slug}-${api.version}${kubernetes ? '.kubernetes' : ''}.yaml`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([yaml], { type: 'application/yaml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = file;
    a.click();
    URL.revokeObjectURL(url);
  };
  const code = (text) => <code key={text}>{text}</code>;
  return (
    <Modal
      title={tr('Export {0} {1}', [api.name, api.version])}
      size="wide"
      onClose={onClose}
      footer={
        <>
          <span className="grow faint small mono">{file}</span>
          <button className="btn" onClick={onClose}>
            {tr('Close')}
          </button>
          <button className="btn primary" disabled={!yaml} onClick={download}>
            <Icon name="download" /> {tr('Download')}
          </button>
        </>
      }
    >
      <div className="col gap-12">
        <Seg
          value={format}
          onChange={setFormat}
          options={[
            { value: 'document', label: tr('Remote catalog, command line') },
            { value: 'kubernetes', label: tr('Kubernetes') },
          ]}
        />
        {kubernetes ? (
          <p className="muted small" style={{ margin: 0 }}>
            <Tr
              text={'The same API as a resource Api of the Kubernetes controller: {0}. Its workspace is in its annotation; its namespace, the name of the workspace unless another is given.'}
              args={[code(`kubectl apply -f ${file}`)]}
            />
          </p>
        ) : (
          <p className="muted small" style={{ margin: 0 }}>
            <Tr
              text={'The declarative document of this API-version: a file of the repository of a remote catalog (Workspace settings › Catalogs), or {0}.'}
              args={[code(`otoroshi-apim apply ${ws.slug} -f ${file}`)]}
            />
          </p>
        )}
        {kubernetes && (
          <Field label={tr('Namespace')}>
            <Input value={namespace} onChange={setNamespace} placeholder={state.data?.metadata?.namespace || ws.slug} mono />
          </Field>
        )}
        {dirty && <p className="small" style={{ margin: 0, color: 'var(--warning-text)' }}>{tr('The draft has changes not saved: the export is the draft as saved.')}</p>}
        <Loader state={state}>{() => <CodeView value={yaml} language="yaml" maxHeight={440} ariaLabel={file} />}</Loader>
      </div>
    </Modal>
  );
}
