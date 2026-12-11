// utils/csv.js

/**
 * Escapes a CSV field and protects against spreadsheet formula injection.
 * Formula triggers (=, +, -, @, \t, \r) are prefixed with a single quote (').
 */
export function escapeCSVField(val) {
  if (val === null || val === undefined) return '""';
  let str = String(val);

  // Protect against spreadsheet formula injection (Excel, Google Sheets, Calc)
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }

  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function exportLeadsToCSV(leads) {
  if (!leads || leads.length === 0) return;

  const headers = [
    'Date Captured (IST)',
    'Customer Name',
    'Contact Number',
    'Destination / Query',
    'Extracted Lead Details',
    'Last Message Received',
    'Agent Replies',
    'Lead Status',
    'Industry Mode'
  ];

  const rows = leads.map(lead => [
    escapeCSVField(lead.date),
    escapeCSVField(lead.customerName || lead.chatName),
    escapeCSVField(lead.contactInfo),
    escapeCSVField(lead.requirement || lead.destination || ''),
    escapeCSVField(lead.extractedInfo || 'N/A'),
    escapeCSVField(lead.lastMessage),
    escapeCSVField(lead.repliesCount || 0),
    escapeCSVField(lead.status || 'New'),
    escapeCSVField(lead.industry || 'travel')
  ].join(','));

  // Prepend UTF-8 BOM (\uFEFF) for native Indian language rendering in Excel (Hindi/Marathi/Gujarati)
  const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
  const filename = `UnrealTalkerPro_Leads_${new Date().toISOString().slice(0, 10)}.csv`;

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
