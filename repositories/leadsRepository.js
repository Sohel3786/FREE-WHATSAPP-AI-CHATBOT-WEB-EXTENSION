/**
 * leadsRepository.js — Enhanced Leads CRM Repository
 * Supports Kanban Stages, Tags, Agent Notes, Deal Value, and Webhook Sync.
 */

import { findDuplicateLeadIndex, mergeLeadRecord, normalizePhoneDigits } from '../phoneUtils.js';

const LEADS_KEY = 'leads';

export const LEAD_STAGES = [
  'New Lead',
  'Contacted',
  'Qualified',
  'Proposal Sent',
  'Closed Won',
  'Lost'
];

async function _load() {
  return new Promise(resolve => {
    chrome.storage.local.get([LEADS_KEY], result => {
      resolve(Array.isArray(result[LEADS_KEY]) ? result[LEADS_KEY] : []);
    });
  });
}

async function _save(leads) {
  return new Promise(resolve => {
    chrome.storage.local.set({ [LEADS_KEY]: leads }, resolve);
  });
}

export async function getAllLeads() {
  return await _load();
}

export async function updateLead(chatName, updates) {
  if (!chatName && !updates?.phoneNumber && !updates?.contactInfo) return null;
  const leads = await _load();
  const match = findDuplicateLeadIndex(leads, {
    chatName,
    phoneNumber: updates?.phoneNumber,
    contactInfo: updates?.contactInfo
  });
  const idx = match.index;
  
  if (idx === -1) {
    // Create new lead if not exists
    const phone = updates?.phoneNumber || '';
    const newLead = {
      chatName,
      date: new Date().toLocaleString('en-IN'),
      isoDate: new Date().toISOString().slice(0, 10),
      stage: updates.stage || 'New Lead',
      tags: updates.tags || [],
      dealValue: updates.dealValue || 0,
      currency: updates.currency || 'INR',
      manualNotes: updates.manualNotes || '',
      sentiment: updates.sentiment || 'Neutral',
      extractedInfo: updates.extractedInfo || 'N/A',
      crmStatus: updates.crmStatus || 'New',
      normalizedPhone: normalizePhoneDigits(phone || updates?.contactInfo, { requirePhoneShape: !phone }),
      ...updates
    };
    leads.push(newLead);
    await _save(leads);
    return newLead;
  }

  const existing = leads[idx];
  const merged = mergeLeadRecord(existing, {
    ...updates,
    chatName: existing.chatName || chatName,
    updatedAt: new Date().toISOString()
  });
  if (updates && updates.dealValue !== undefined) {
    merged.dealValue = Number(updates.dealValue) || 0;
  }
  leads[idx] = merged;
  await _save(leads);
  return merged;
}

export async function updateStage(chatName, newStage) {
  if (!LEAD_STAGES.includes(newStage)) newStage = 'New Lead';
  return await updateLead(chatName, { stage: newStage, kanbanStage: newStage });
}

export const updateLeadStage = updateStage;

export async function updateNotes(chatName, notes) {
  return await updateLead(chatName, { manualNotes: String(notes || '').trim() });
}

export const updateLeadNotes = updateNotes;

export async function updateTags(chatName, tags) {
  const cleanTags = Array.isArray(tags) ? tags.map(t => String(t).trim()).filter(Boolean) : [];
  return await updateLead(chatName, { tags: cleanTags });
}

export const updateLeadTags = updateTags;

export async function updateLeadValue(chatName, dealValue) {
  const val = parseFloat(dealValue) || 0;
  return await updateLead(chatName, { dealValue: val });
}

export const KANBAN_STAGES = LEAD_STAGES;

export function calculatePipelineMetrics(leads = []) {
  let totalPipelineValue = 0;
  let wonRevenue = 0;
  const stageCounts = {};
  LEAD_STAGES.forEach(s => { stageCounts[s] = 0; });

  leads.forEach(l => {
    const stage = l.kanbanStage || l.stage || l.status || 'New Lead';
    const val = parseFloat(l.dealValue) || 0;
    totalPipelineValue += val;
    if (stage === 'Closed Won') wonRevenue += val;
    stageCounts[stage] = (stageCounts[stage] || 0) + 1;
  });

  return {
    totalLeads: leads.length,
    totalPipelineValue,
    wonRevenue,
    stageCounts
  };
}

export async function updateDealValue(chatName, amount, currency = 'INR') {
  const parsed = parseFloat(amount);
  return await updateLead(chatName, { dealValue: isNaN(parsed) ? 0 : parsed, currency });
}
