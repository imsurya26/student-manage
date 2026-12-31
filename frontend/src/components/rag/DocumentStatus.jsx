import { AlertCircle, Ban, CheckCircle2, Clock } from 'lucide-react';

const STATUS_META = {
  uploading: {
    label: 'Uploading',
    variant: 'processing',
    spin: true,
  },
  extracting: {
    label: 'Extracting',
    variant: 'processing',
    spin: true,
  },
  chunking: {
    label: 'Chunking',
    variant: 'processing',
    spin: true,
  },
  indexing: {
    label: 'Indexing',
    variant: 'processing',
    spin: true,
  },
  ready: {
    label: 'Ready',
    variant: 'ready',
    Icon: CheckCircle2,
  },
  failed: {
    label: 'Failed',
    variant: 'failed',
    Icon: AlertCircle,
  },
  unsupported: {
    label: 'Unsupported',
    variant: 'unsupported',
    Icon: Ban,
  },
};

export default function DocumentStatus({ status }) {
  const key = typeof status === 'string' ? status.toLowerCase() : '';
  const meta = STATUS_META[key] || {
    label: key ? key.charAt(0).toUpperCase() + key.slice(1) : 'Pending',
    variant: 'pending',
    Icon: Clock,
  };

  const StatusIcon = meta.Icon;

  return (
    <span className={`smd-rag-status smd-rag-status--${meta.variant}`}>
      {meta.spin ? (
        <span className="smd-spinner smd-rag-spinner" aria-hidden="true" />
      ) : (
        <StatusIcon size={13} strokeWidth={2} aria-hidden="true" />
      )}
      <span>{meta.label}</span>
    </span>
  );
}
