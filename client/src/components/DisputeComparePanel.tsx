import { useEffect, useState } from 'react';
import { ExternalLink, MapPin, Calendar, Package, AlertCircle } from 'lucide-react';
import {
  getDisputeCompare,
  type DisputeCompareLostReport,
  type DisputeCompareResponse,
} from '../services/api';
import { getSafeExternalUrl } from '../utils/sanitizeUrl';

interface DisputeComparePanelProps {
  disputeId: string;
}

function formatShortDate(value: string | null | undefined): string {
  if (!value) return 'Not available';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not available';
  return date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function LostReportCard({ report }: { report: DisputeCompareLostReport | null }) {
  if (!report) {
    return (
      <div className="rounded-xl border border-dashed border-gray-300 bg-white/70 p-4 text-center text-xs text-gray-500">
        No lost report found
      </div>
    );
  }

  const safeImageUrl = report.image_url ? getSafeExternalUrl(report.image_url) : null;

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-2.5">
      {safeImageUrl && (
        <img
          src={safeImageUrl}
          alt={report.title || 'Lost item photo'}
          className="w-full h-40 object-cover rounded-lg border border-gray-100"
        />
      )}
      <div>
        <p className="text-sm font-bold text-gray-900 break-words">
          {report.title || 'Untitled report'}
        </p>
        {report.category && (
          <span className="inline-block mt-1 text-[11px] font-semibold text-gray-600 bg-gray-100 px-2 py-0.5 rounded-md">
            {report.category}
          </span>
        )}
      </div>
      {report.description && (
        <p className="text-xs text-gray-700 whitespace-pre-wrap break-words leading-relaxed">
          {report.description}
        </p>
      )}
      <div className="pt-2 border-t border-gray-100 space-y-1 text-xs text-gray-600">
        <div className="flex items-start gap-1.5 min-w-0">
          <MapPin className="w-3.5 h-3.5 text-gray-400 shrink-0 mt-0.5" />
          <span className="break-words">{report.location || 'Location not specified'}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-gray-400 shrink-0" />
          <span>Lost date: {formatShortDate(report.date_occurred)}</span>
        </div>
      </div>
    </div>
  );
}

export default function DisputeComparePanel({ disputeId }: DisputeComparePanelProps) {
  const [data, setData] = useState<DisputeCompareResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setData(null);

    getDisputeCompare(disputeId)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
        setError(msg || 'Could not load comparison details.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [disputeId]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-10 gap-2 text-xs text-gray-500">
        <div className="w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        <span>Loading report comparison…</span>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-4 flex items-start gap-2.5 text-xs text-red-700">
        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
        <span>{error || 'Comparison data unavailable.'}</span>
      </div>
    );
  }

  const safeProofUrl = data.disputer.proofUrl ? getSafeExternalUrl(data.disputer.proofUrl) : null;

  return (
    <div className="space-y-4">
      {/* Found Item Summary */}
      <div className="rounded-2xl border border-gray-200 bg-gray-50 p-4">
        <div className="flex items-center gap-2 mb-2">
          <Package className="w-4 h-4 text-gray-600 shrink-0" />
          <span className="text-[11px] font-black uppercase tracking-wider text-gray-600">
            Found Item Summary
          </span>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 min-w-0">
          <h4 className="text-sm sm:text-base font-bold text-gray-900 break-words">
            {data.foundItem.title || 'Unknown item'}
          </h4>
          <div className="flex flex-wrap gap-1.5">
            <span className="text-[11px] font-semibold text-gray-700 bg-white px-2.5 py-0.5 rounded-md border border-gray-200">
              {data.foundItem.category || 'Uncategorized'}
            </span>
            <span className="text-[11px] font-semibold text-gray-700 bg-white px-2.5 py-0.5 rounded-md border border-gray-200 break-words">
              Custody: {data.foundItem.custodyLocation || 'Not specified'}
            </span>
            <span className="text-[11px] font-semibold text-gray-700 bg-white px-2.5 py-0.5 rounded-md border border-gray-200">
              Handed over: {formatShortDate(data.foundItem.handoverDate)}
            </span>
          </div>
        </div>
      </div>

      {/* Side-by-side comparison (stacked on phones) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* LEFT - Current owner */}
        <section className="rounded-2xl border border-blue-200 bg-blue-50/50 p-4 space-y-3 min-w-0">
          <div>
            <span className="text-[10px] font-black uppercase tracking-wider text-blue-800 block">
              Current owner
            </span>
            <p className="text-sm font-bold text-blue-950 break-words mt-0.5">
              {data.currentOwner.name}
            </p>
          </div>

          <LostReportCard report={data.currentOwner.lostReport} />

          <div className="rounded-xl border border-blue-200/80 bg-white/80 p-3 space-y-1.5 text-xs text-gray-700">
            <p className="text-[10px] font-bold uppercase tracking-wider text-blue-800">
              Claim details
            </p>
            {data.currentOwner.claim ? (
              <>
                {data.currentOwner.claim.claimType && (
                  <p>
                    <span className="font-semibold text-gray-900">Type:</span>{' '}
                    {data.currentOwner.claim.claimType === 'manual_review'
                      ? 'Manual review'
                      : 'Automatic match'}
                  </p>
                )}
                {data.currentOwner.claim.manualReasonType && (
                  <p className="break-words">
                    <span className="font-semibold text-gray-900">Reason type:</span>{' '}
                    {data.currentOwner.claim.manualReasonType}
                  </p>
                )}
                {data.currentOwner.claim.manualReasonText && (
                  <p className="whitespace-pre-wrap break-words">
                    <span className="font-semibold text-gray-900">Submitted proof / notes:</span>{' '}
                    {data.currentOwner.claim.manualReasonText}
                  </p>
                )}
                {data.currentOwner.claim.verificationMethod && (
                  <p className="break-words">
                    <span className="font-semibold text-gray-900">Verification method:</span>{' '}
                    {data.currentOwner.claim.verificationMethod}
                  </p>
                )}
                {data.currentOwner.claim.verificationNotes && (
                  <p className="whitespace-pre-wrap break-words">
                    <span className="font-semibold text-gray-900">Verification notes:</span>{' '}
                    {data.currentOwner.claim.verificationNotes}
                  </p>
                )}
                <p>
                  <span className="font-semibold text-gray-900">Date claimed:</span>{' '}
                  {formatShortDate(data.currentOwner.claim.claimedAt)}
                </p>
              </>
            ) : (
              <p className="text-gray-500">No approved claim record found.</p>
            )}
            <p className="pt-1 border-t border-blue-100">
              <span className="font-semibold text-gray-900">Handed over:</span>{' '}
              {formatShortDate(data.currentOwner.handedOverAt)}
            </p>
          </div>
        </section>

        {/* RIGHT - Disputer */}
        <section className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4 space-y-3 min-w-0">
          <div>
            <span className="text-[10px] font-black uppercase tracking-wider text-amber-800 block">
              Disputer
            </span>
            <p className="text-sm font-bold text-amber-950 break-words mt-0.5">
              {data.disputer.name}
            </p>
          </div>

          <LostReportCard report={data.disputer.lostReport} />

          <div className="rounded-xl border border-amber-200/80 bg-white/80 p-3 space-y-2 text-xs text-gray-700">
            <p className="text-[10px] font-bold uppercase tracking-wider text-amber-800">
              Dispute details
            </p>
            <p className="whitespace-pre-wrap break-words leading-relaxed">
              <span className="font-semibold text-gray-900">Reason:</span>{' '}
              {data.disputer.reason || 'Not provided'}
            </p>
            <div>
              <span className="font-semibold text-gray-900 block mb-1">Proof link:</span>
              {safeProofUrl ? (
                <a
                  href={safeProofUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-between w-full gap-2 px-3 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 font-medium text-xs rounded-lg border border-amber-200 transition-colors break-all"
                >
                  <span className="break-all">{safeProofUrl}</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0 text-amber-700" />
                </a>
              ) : (
                <span className="text-gray-500">No valid proof link provided</span>
              )}
            </div>
            <p className="pt-1 border-t border-amber-100">
              <span className="font-semibold text-gray-900">Date raised:</span>{' '}
              {formatShortDate(data.disputer.raisedAt)}
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
