/**
 * leadsExporter.js — Exportable Leads & Inquiries Exporter
 * Dual RFC 4180 CSV (UTF-8 BOM), formatted JSON, and HTML Executive Summary export.
 */

const CSV_HEADERS = [
  'id',
  'contactName',
  'stage',
  'dealValue',
  'currency',
  'tags',
  'sentiment',
  'extractedInfo',
  'manualNotes',
  'date'
];

function escapeCSVCell(value) {
  const str = value === null || value === undefined ? '' : Array.isArray(value) ? value.join('; ') : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Export leads array to RFC 4180 CSV string with UTF-8 BOM.
 * @param {Object[]} leads
 * @returns {string}
 */
export function exportToCSV(leads) {
  const BOM = '\uFEFF';
  const headerRow = CSV_HEADERS.map(escapeCSVCell).join(',');
  const rows = (leads || []).map(lead => {
    return [
      lead.id || lead.chatName || '',
      lead.customerName || lead.chatName || '',
      lead.stage || lead.kanbanStage || lead.crmStatus || 'New Lead',
      lead.dealValue !== undefined ? lead.dealValue : 0,
      lead.currency || 'INR',
      lead.tags || [],
      lead.sentiment || 'Neutral',
      lead.extractedInfo || lead.requirement || '',
      lead.manualNotes || '',
      lead.date || ''
    ].map(escapeCSVCell).join(',');
  });
  return BOM + [headerRow, ...rows].join('\r\n');
}

/**
 * Export leads array to formatted JSON string.
 * @param {Object[]} leads
 * @returns {string}
 */
export function exportToJSON(leads) {
  return JSON.stringify({ leads: leads || [], exportedAt: new Date().toISOString() }, null, 2);
}

function escapeHTMLCell(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Export leads array to Print/Share-Ready HTML Report.
 * @param {Object[]} leads
 * @returns {string}
 */
export function exportToHTML(leads) {
  const items = leads || [];
  const totalValue = items.reduce((sum, l) => sum + (parseFloat(l.dealValue) || 0), 0);
  
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Unreal Talker Pro - Leads Pipeline Report</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 30px; color: #1e293b; }
    h1 { color: #00a884; margin-bottom: 4px; }
    .subtitle { color: #64748b; font-size: 14px; margin-bottom: 24px; }
    .stats-bar { display: flex; gap: 20px; margin-bottom: 24px; background: #f8fafc; padding: 16px; border-radius: 8px; }
    .stat-box { font-size: 14px; }
    .stat-val { font-size: 20px; font-weight: bold; color: #0f172a; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    th, td { border: 1px solid #e2e8f0; padding: 10px 12px; text-align: left; font-size: 13px; }
    th { background: #f1f5f9; font-weight: 600; color: #334155; }
    tr:nth-child(even) { background: #fafafa; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 12px; font-size: 11px; font-weight: bold; }
    .badge-won { background: #dcfce7; color: #15803d; }
    .badge-new { background: #e0f2fe; color: #0369a1; }
    .badge-qual { background: #fef3c7; color: #b45309; }
  </style>
</head>
<body>
  <h1>Unreal Talker Pro — CRM Executive Summary Report</h1>
  <div class="subtitle">Generated on ${escapeHTMLCell(new Date().toLocaleString())} &bull; Total Records: ${items.length}</div>
  <div class="stats-bar">
    <div class="stat-box"><div>Total Leads</div><div class="stat-val">${items.length}</div></div>
    <div class="stat-box"><div>Estimated Pipeline Value</div><div class="stat-val">₹${totalValue.toLocaleString('en-IN')}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Customer Name / Contact</th>
        <th>Stage</th>
        <th>Deal Value</th>
        <th>Sentiment</th>
        <th>Extracted Intel</th>
        <th>Agent Notes</th>
        <th>Captured At</th>
      </tr>
    </thead>
    <tbody>
      ${items.map(l => {
        const stage = l.kanbanStage || l.stage || l.status || 'New Lead';
        const badgeCls = stage === 'Closed Won' ? 'badge-won' : stage === 'Qualified' ? 'badge-qual' : 'badge-new';
        return `
        <tr>
          <td><b>${escapeHTMLCell(l.customerName || l.contactName || l.chatName || 'Unknown')}</b></td>
          <td><span class="badge ${badgeCls}">${escapeHTMLCell(stage)}</span></td>
          <td>${escapeHTMLCell(l.currency || '₹')} ${(parseFloat(l.dealValue) || 0).toLocaleString('en-IN')}</td>
          <td>${escapeHTMLCell(l.sentiment || 'Neutral')}</td>
          <td>${escapeHTMLCell(l.extractedInfo || 'N/A')}</td>
          <td>${escapeHTMLCell(l.manualNotes || 'None')}</td>
          <td>${escapeHTMLCell(l.date || 'N/A')}</td>
        </tr>
      `;
      }).join('')}
    </tbody>
  </table>
</body>
</html>`;
}

export const generateExecutiveHTMLReport = exportToHTML;

/**
 * Build a LeadRecord from an interaction log entry.
 * @param {Object} entry — InteractionLogEntry
 * @returns {Object}
 */
export function buildLeadFromInteraction(entry) {
  if (!entry) return null;
  return {
    id: entry.id || '',
    contactName: entry.contactName || '',
    stage: 'New Lead',
    dealValue: 0,
    currency: 'INR',
    tags: [],
    sentiment: 'Neutral',
    extractedInfo: entry.replyText || '',
    manualNotes: '',
    date: entry.timestamp || new Date().toLocaleString()
  };
}
